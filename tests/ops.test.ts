import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { init } from '../src/core/init.js';
import { opsApprovalsDir, readOpsApproval } from '../src/core/ops.js';
import { Workflow } from '../src/core/workflow.js';
import { buildTools, invokeTool } from '../src/mcp/server.js';
import { startWebServer } from '../src/web/server.js';

const CLI = path.resolve(process.cwd(), 'dist/cli.js');

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-ops-'));
  const ops = path.join(root, 'ops');
  fs.mkdirSync(path.join(ops, 'docs', 'evidence'), { recursive: true });
  fs.writeFileSync(
    path.join(ops, 'PLAN.md'),
    '# PLAN: ops\n\n| M | 名称 |\n|---|---|\n| M1 | run |\n',
  );
  fs.writeFileSync(
    path.join(ops, 'TODO-M1.md'),
    '# TODO-M1: run\n\n> 状态：待实现\n\n- **影响文件**：\n  - `docs/evidence/OPS.jsonl`\n',
  );
  fs.writeFileSync(path.join(ops, 'docs/evidence/.gitkeep'), '');
  git(ops, ['init', '-q']);
  git(ops, ['config', 'user.email', 't@example.com']);
  git(ops, ['config', 'user.name', 't']);
  git(ops, ['add', '-A']);
  git(ops, ['commit', '-qm', 'init']);
  init({ root, program: 'ops-test', repos: ['ops'], adopt: true });
  return { root, ops, wf: new Workflow(root) };
}

function request(wf: Workflow, command = 'echo ops-ok') {
  return wf.requestOps({
    repoId: 'ops',
    target: 'staging',
    command,
    summary: 'restart the test service with the staged artifact',
    reason: 'verify the ops approval flow',
    role: 'todo',
    artifact: 'sha256:abc123',
    rollback: 'echo rollback',
  });
}

test('ops approval is one-shot and records evidence', async () => {
  const { root, ops, wf } = fixture();
  const a = request(wf);
  assert.ok(a.id.startsWith('op-'));
  assert.equal(a.summary, 'restart the test service with the staged artifact');
  assert.equal(wf.opsApprovals()[0]?.approved_at, undefined);
  assert.equal(wf.msgs.forActor({ role: 'user' }).length, 0, 'user is not notified by message');
  await assert.rejects(wf.applyOps({ id: a.id, role: 'todo', repo: 'ops' }), /尚未由用户批准/);

  wf.approveOps(a.id);
  assert.ok(readOpsApproval(root, a.id)?.approved_at);
  const r = await wf.applyOps({ id: a.id, role: 'todo', repo: 'ops' });
  assert.equal(r.exitCode, 0);
  assert.match(r.output, /ops-ok/);
  const evidence = fs.readFileSync(path.join(ops, 'docs/evidence/OPS.jsonl'), 'utf8');
  assert.match(evidence, new RegExp(a.id));
  assert.match(evidence, /sha256:abc123/);
  assert.ok(fs.existsSync(path.join(root, '.workflow/runtime/ops')), 'full log kept');

  assert.equal(wf.opsApprovals().find((x) => x.id === a.id)?.used_at !== undefined, true);
  await assert.rejects(wf.applyOps({ id: a.id, role: 'todo', repo: 'ops' }), /已执行/);
});

test('approveOpsMany approves several pending requests', () => {
  const { root, wf } = fixture();
  const a = request(wf, 'echo a');
  const b = request(wf, 'echo b');
  const results = wf.approveOpsMany([{ id: a.id }, { id: b.id }]);
  assert.deepEqual(
    results.map((r) => [r.id, r.ok]),
    [
      [a.id, true],
      [b.id, true],
    ],
  );
  assert.ok(readOpsApproval(root, a.id)?.approved_at);
  assert.ok(readOpsApproval(root, b.id)?.approved_at);
});

test('two concurrent ops_apply calls execute at most once', async () => {
  const { ops, wf } = fixture();
  const a = request(wf, 'sleep 0.2; echo once');
  wf.approveOps(a.id);
  const results = await Promise.allSettled([
    wf.applyOps({ id: a.id, role: 'todo', repo: 'ops' }),
    wf.applyOps({ id: a.id, role: 'todo', repo: 'ops' }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const lines = fs
    .readFileSync(path.join(ops, 'docs/evidence/OPS.jsonl'), 'utf8')
    .trim()
    .split('\n');
  assert.equal(lines.length, 1);
});

test('canceled or expired ops approvals cannot run', async () => {
  const { root, wf } = fixture();
  const canceled = request(wf, 'echo canceled');
  wf.cancelOps(canceled.id, 'user', 'not now');
  assert.throws(() => wf.approveOps(canceled.id), /已取消/);

  const expired = request(wf, 'echo expired');
  const p = path.join(opsApprovalsDir(root), `${expired.id}.json`);
  const rec = JSON.parse(fs.readFileSync(p, 'utf8')) as { expires_at: string };
  rec.expires_at = new Date(0).toISOString();
  fs.writeFileSync(p, JSON.stringify(rec, null, 2));
  assert.throws(() => wf.approveOps(expired.id), /已过期/);
});

test('approval content is bound to what the user reviewed', async () => {
  const { root, wf } = fixture();
  const a = request(wf, 'echo safe');
  assert.throws(() => wf.approveOps(a.id, 'user', 'wrong-hash'), /页面显示不一致/);
  wf.approveOps(a.id);
  const p = path.join(opsApprovalsDir(root), `${a.id}.json`);
  const rec = JSON.parse(fs.readFileSync(p, 'utf8')) as { command: string };
  rec.command = 'echo tampered';
  fs.writeFileSync(p, JSON.stringify(rec, null, 2));
  await assert.rejects(wf.applyOps({ id: a.id, role: 'todo', repo: 'ops' }), /内容在请求后被修改/);
});

test('cannot cancel an ops approval while its command is running', async () => {
  const { root, wf } = fixture();
  const a = request(wf, 'sleep 1; echo ran-anyway');
  wf.approveOps(a.id);
  const running = wf.applyOps({ id: a.id, role: 'todo', repo: 'ops' });
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !readOpsApproval(root, a.id)?.started_at) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.throws(() => wf.cancelOps(a.id, 'user'), /已开始执行|另一个进程/);
  const r = await running;
  assert.match(r.output, /ran-anyway/);
  assert.equal(readOpsApproval(root, a.id)?.canceled_at, undefined);
});

test('only todo/main can request; plan cannot', () => {
  const { wf } = fixture();
  assert.throws(
    () =>
      wf.requestOps({
        repoId: 'ops',
        target: 'staging',
        command: 'echo no',
        reason: 'nope',
        role: 'plan',
      }),
    /只有 ops agent/,
  );
});

test('ops-list prints the full command and review fields', { skip: !fs.existsSync(CLI) }, () => {
  const { root, wf } = fixture();
  const a = request(wf, 'echo first line\nssh host "echo second-line-check"');
  const out = execFileSync(process.execPath, [CLI, 'ops-list', '--root', root], {
    encoding: 'utf8',
  });
  assert.match(out, new RegExp(a.id));
  assert.match(out, /echo first line\n\s+ssh host "echo second-line-check"/);
  assert.match(out, /为什么: verify the ops approval flow/);
  assert.match(out, /artifact: sha256:abc123/);
  assert.match(out, /回滚: echo rollback/);
  assert.match(out, /超时: 10 分钟/);
});

test('ops-list escapes terminal control characters', { skip: !fs.existsSync(CLI) }, () => {
  const { root, wf } = fixture();
  request(wf, 'echo safe\rOVERWRITE\u001b[2K');
  const out = execFileSync(process.execPath, [CLI, 'ops-list', '--root', root], {
    encoding: 'utf8',
  });
  assert.ok(!out.includes('\r') && !out.includes('\u001b'), 'raw control characters escaped');
  assert.match(out, /\\u000dOVERWRITE\\u001b\[2K/);
});

test('MCP ops_request/ops_apply and the dashboard approval API', async () => {
  const { wf } = fixture();
  const tools = buildTools({ root: wf.root });
  const ctx = { wf, role: 'todo' as const, repo: 'ops', declared: true };
  const requested = await invokeTool(
    tools,
    'ops_request',
    {
      target: 'staging',
      command: 'echo mcp-ops',
      summary: 'run the MCP smoke command',
      reason: 'mcp flow',
      repo: 'ops',
    },
    ctx,
  );
  const text =
    typeof requested === 'string' ? requested : requested.content.map((c) => c.text).join('\n');
  const id = /op-[A-Za-z0-9-]+/.exec(text)?.[0];
  assert.ok(id, text);

  const server = await startWebServer(wf, 0);
  try {
    let list = (await (await fetch(`${server.url}/api/ops-approvals`)).json()) as {
      id: string;
      state: string;
    }[];
    assert.equal(list.find((x) => x.id === id)?.state, 'pending');
    const approved = await fetch(`${server.url}/api/ops/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id,
        hash: wf.opsApprovals().find((x) => x.id === id)?.content_hash,
      }),
    });
    assert.equal(approved.status, 200);
    list = (await (await fetch(`${server.url}/api/ops-approvals`)).json()) as {
      id: string;
      state: string;
    }[];
    assert.equal(list.find((x) => x.id === id)?.state, 'approved');
  } finally {
    await server.close();
  }

  const applied = await invokeTool(tools, 'ops_apply', { approval: id, repo: 'ops' }, ctx);
  const out = typeof applied === 'string' ? applied : applied.content.map((c) => c.text).join('\n');
  assert.match(out, /exit=0/);
  assert.match(out, /mcp-ops/);
});
