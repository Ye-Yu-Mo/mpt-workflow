import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { init } from '../src/core/init.js';
import {
  opsApprovalsDir,
  opsCommandAdvisory,
  opsReadOnlyViolation,
  opsRequestAdvisory,
  opsResourceAdvisory,
  readOpsApproval,
  readOpsJob,
  writeOpsJob,
} from '../src/core/ops.js';
import { readRoleLease } from '../src/core/session.js';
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

function request(
  wf: Workflow,
  command = 'echo ops-ok',
  opts: { target?: string; resources?: string[] } = {},
) {
  return wf.requestOps({
    repoId: 'ops',
    target: opts.target ?? 'staging',
    command,
    summary: 'restart the test service with the staged artifact',
    reason: 'verify the ops approval flow',
    role: 'todo',
    artifact: 'sha256:abc123',
    rollback: 'echo rollback',
    resources: opts.resources,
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

test('ops resources detect overlap and require explicit main confirmation', () => {
  const { root, wf } = fixture();
  const a = request(wf, 'echo a', {
    target: 'staging',
    resources: ['host:staging-1', 'service:api'],
  });
  assert.deepEqual(a.resources, ['staging', 'host:staging-1', 'service:api']);
  wf.approveOps(a.id);

  // Different target still conflicts on the shared host resource.
  const b = request(wf, 'echo b', { target: 'prod', resources: ['host:staging-1'] });
  assert.throws(() => wf.approveOps(b.id), /资源冲突/);
  assert.throws(
    () => wf.approveOps(b.id, 'main', undefined, { confirmParallel: true }),
    /parallel_reason/,
  );
  const approved = wf.approveOps(b.id, 'main', undefined, {
    confirmParallel: true,
    parallelReason: 'different service; no shared port',
  });
  assert.equal(approved.parallel_confirmed_by, 'main');
  assert.equal(approved.parallel_confirm_reason, 'different service; no shared port');
  assert.deepEqual(approved.parallel_confirmed_with, [a.id]);
  assert.ok(readOpsApproval(root, b.id)?.parallel_confirmed_at);
});

test('disjoint ops resources approve and run in parallel', async () => {
  const { ops, wf } = fixture();
  const a = request(wf, 'sleep 0.2; echo a', { target: 'staging', resources: ['host:a'] });
  const b = request(wf, 'sleep 0.2; echo b', { target: 'prod', resources: ['host:b'] });
  const results = wf.approveOpsMany([{ id: a.id }, { id: b.id }]);
  assert.deepEqual(
    results.map((r) => [r.id, r.ok]),
    [
      [a.id, true],
      [b.id, true],
    ],
  );
  const both = await Promise.all([
    wf.applyOps({ id: a.id, role: 'ops', repo: 'ops' }),
    wf.applyOps({ id: b.id, role: 'ops', repo: 'ops' }),
  ]);
  assert.deepEqual(
    both.map((r) => r.exitCode),
    [0, 0],
  );
  const lines = fs
    .readFileSync(path.join(ops, 'docs/evidence/OPS.jsonl'), 'utf8')
    .trim()
    .split('\n');
  assert.equal(lines.length, 2);
});

test('approveOpsMany flags overlapping resources and accepts confirmed override', () => {
  const { root, wf } = fixture();
  const a = request(wf, 'echo a');
  const b = request(wf, 'echo b');
  const results = wf.approveOpsMany([{ id: a.id }, { id: b.id }]);
  assert.deepEqual(
    results.map((r) => [r.id, r.ok]),
    [
      [a.id, true],
      [b.id, false],
    ],
  );
  assert.match(results[1].error || '', /资源冲突/);
  assert.ok(readOpsApproval(root, a.id)?.approved_at);
  const retry = wf.approveOpsMany([{ id: b.id }], 'user', {
    confirmParallel: true,
    parallelReason: 'staging 的两个不相关步骤，按顺序使用不同端口',
  });
  assert.equal(retry[0].ok, true);
  assert.ok(readOpsApproval(root, b.id)?.approved_at);
  assert.deepEqual(readOpsApproval(root, b.id)?.parallel_confirmed_with, [a.id]);
});

test('apply refuses an overlapping active approval unless parallel was confirmed', async () => {
  const { root, ops, wf } = fixture();
  const a = request(wf, 'echo a');
  wf.approveOps(a.id);
  const b = request(wf, 'echo b');
  // Simulate a legacy approval approved before resource conflict checks existed.
  const p = path.join(opsApprovalsDir(root), `${b.id}.json`);
  const rec = JSON.parse(fs.readFileSync(p, 'utf8')) as {
    approved_at?: string;
    approved_by?: string;
    parallel_confirmed_with?: string[];
  };
  rec.approved_at = new Date().toISOString();
  rec.approved_by = 'main';
  fs.writeFileSync(p, JSON.stringify(rec, null, 2));
  await assert.rejects(wf.applyOps({ id: b.id, role: 'ops', repo: 'ops' }), /资源冲突/);

  // A pair confirmation recorded on either side allows the overlap.
  rec.parallel_confirmed_with = [a.id];
  fs.writeFileSync(p, JSON.stringify(rec, null, 2));
  const r = await wf.applyOps({ id: b.id, role: 'ops', repo: 'ops' });
  assert.equal(r.exitCode, 0);
  assert.match(
    fs.readFileSync(path.join(ops, 'docs/evidence/OPS.jsonl'), 'utf8'),
    new RegExp(b.id),
  );
});

test('ops workers use milestone as parallel actor identity', async () => {
  const { root, wf } = fixture();
  const tools = buildTools({ root });
  const boot = async (session: string, milestone: string) => {
    const prev = process.env.WF_SESSION;
    process.env.WF_SESSION = session;
    try {
      const ctx = { wf, role: 'user' as const, repo: null };
      const out = await invokeTool(
        tools,
        'bootstrap',
        { role: 'ops', repo: 'ops', milestone },
        ctx,
      );
      const text = typeof out === 'string' ? out : out.content.map((c) => c.text).join('\n');
      assert.doesNotMatch(text, /失败|不匹配|错误/);
    } finally {
      if (prev === undefined) delete process.env.WF_SESSION;
      else process.env.WF_SESSION = prev;
    }
  };
  await boot('sess-ops-M1', 'M1');
  await boot('sess-ops-M2', 'M2');
  assert.equal(readRoleLease(root, 'sess-ops-M1')?.lane, 'M1');
  assert.equal(readRoleLease(root, 'sess-ops-M2')?.lane, 'M2');
  const actors = wf.orcaAgents.list().map((b) => b.actor);
  assert.ok(actors.includes('ops@ops/M1'));
  assert.ok(actors.includes('ops@ops/M2'));
});

test('ops resources are bound into the approval content hash', async () => {
  const { root, wf } = fixture();
  const a = request(wf, 'echo safe', { resources: ['host:one'] });
  wf.approveOps(a.id);
  const p = path.join(opsApprovalsDir(root), `${a.id}.json`);
  const rec = JSON.parse(fs.readFileSync(p, 'utf8')) as { resources: string[] };
  rec.resources = ['host:two'];
  fs.writeFileSync(p, JSON.stringify(rec, null, 2));
  await assert.rejects(wf.applyOps({ id: a.id, role: 'todo', repo: 'ops' }), /内容在请求后被修改/);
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

test('ops-approve CLI requires --confirm-parallel for overlapping resources', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, wf } = fixture();
  const a = request(wf, 'echo a');
  const b = request(wf, 'echo b');
  execFileSync(process.execPath, [CLI, 'ops-approve', a.id, '--root', root], {
    encoding: 'utf8',
  });
  let failed = false;
  try {
    execFileSync(process.execPath, [CLI, 'ops-approve', b.id, '--root', root], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch {
    failed = true;
  }
  assert.equal(failed, true);
  execFileSync(
    process.execPath,
    [
      CLI,
      'ops-approve',
      b.id,
      '--confirm-parallel',
      '--parallel-reason',
      'independent staging steps',
      '--root',
      root,
    ],
    { encoding: 'utf8' },
  );
  assert.ok(readOpsApproval(root, b.id)?.parallel_confirmed_at);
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

test('long ops run in the background with a live log and ops_status', async () => {
  const { root, ops, wf } = fixture();
  const a = request(wf, 'echo start-line; sleep 0.7; echo done-line');
  wf.approveOps(a.id);
  const started = Date.now();
  const r = await wf.applyOps({ id: a.id, role: 'ops', repo: 'ops', waitMs: 120 });
  assert.equal(r.running, true);
  assert.equal(r.exitCode, null);
  assert.ok(Date.now() - started < 600, 'returns before the command finishes');
  assert.ok(r.logFile);
  const logAbs = path.join(root, r.logFile);
  assert.ok(fs.existsSync(logAbs), 'log file exists while running');
  assert.equal(readOpsJob(root, a.id)?.state, 'running');
  const mid = wf.opsStatus(a.id);
  assert.equal(mid.state, 'running');
  assert.ok(mid.outputTail.includes('--- output ---'));

  let final = wf.opsStatus(a.id);
  for (let i = 0; i < 40 && final.state === 'running'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    final = wf.opsStatus(a.id);
  }
  assert.equal(final.state, 'succeeded');
  assert.equal(final.job?.exit_code, 0);
  assert.match(final.outputTail, /done-line/);
  assert.ok(readOpsApproval(root, a.id)?.used_at);
  assert.match(
    fs.readFileSync(path.join(ops, 'docs/evidence/OPS.jsonl'), 'utf8'),
    new RegExp(a.id),
  );
  await assert.rejects(wf.applyOps({ id: a.id, role: 'ops', repo: 'ops' }), /已执行/);
});

test('ops_status finalizes a detached run when its parent did not', async () => {
  const { root, ops, wf } = fixture();
  const a = request(wf, 'echo orphan-output');
  wf.approveOps(a.id);
  // Simulate a parent that started the child and exited before finalizing:
  // approval has started_at, log + exit file exist, job is still "running".
  const logRel = '.workflow/runtime/ops/op-orphan-test.log';
  fs.mkdirSync(path.dirname(path.join(root, logRel)), { recursive: true });
  fs.writeFileSync(path.join(root, logRel), `$ ${a.command}\n--- output ---\norphan-output\n`);
  fs.writeFileSync(path.join(root, `${logRel}.exit`), '0\n');
  const p = path.join(opsApprovalsDir(root), `${a.id}.json`);
  const rec = JSON.parse(fs.readFileSync(p, 'utf8')) as {
    started_at?: string;
    used_at?: string;
    exit_code?: number;
  };
  rec.started_at = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(p, JSON.stringify(rec, null, 2));
  const { writeOpsJob } = await import('../src/core/ops.js');
  writeOpsJob(root, {
    approval_id: a.id,
    state: 'running',
    started_at: rec.started_at,
    timeout_ms: 600_000,
    log_file: logRel,
  });
  const st = wf.opsStatus(a.id);
  assert.equal(st.state, 'succeeded');
  assert.equal(st.job?.exit_code, 0);
  assert.match(st.outputTail, /orphan-output/);
  assert.ok(readOpsApproval(root, a.id)?.used_at);
  const lines = fs
    .readFileSync(path.join(ops, 'docs/evidence/OPS.jsonl'), 'utf8')
    .trim()
    .split('\n');
  assert.equal(lines.filter((l) => l.includes(a.id)).length, 1, 'evidence written once');
});

test('ops command advisory flags long/inline, pkill and relative scripts', () => {
  assert.deepEqual(opsCommandAdvisory('echo ok'), []);
  const warnings = opsCommandAdvisory(
    'ssh leaf "cd /app && ./start.sh && pkill -f worker" && cat <<EOF > /tmp/x\nhi\nEOF',
  );
  assert.ok(warnings.some((w) => /多行|heredoc/.test(w)));
  assert.ok(warnings.some((w) => /pkill/.test(w)));
  assert.ok(warnings.some((w) => /相对路径/.test(w)));
  const long = opsCommandAdvisory(`echo ${'x'.repeat(900)}`);
  assert.ok(long.some((w) => /命令长度/.test(w)));
});

test('ops advisory flags unbounded backups, cleanup and temp paths; request needs retention/cleanup plan', () => {
  const backup = opsCommandAdvisory(
    'cp -a /home/jas/apps/market_data /home/jas/apps/market_data.bak-$(date +%s)',
  );
  assert.ok(backup.some((w) => /轮转|保留当前/.test(w)));
  const cleanup = opsCommandAdvisory('rm -rf /home/jas/apps/market_data.bak-*');
  assert.ok(cleanup.some((w) => /dry-run|通配/.test(w)));
  const tmp = opsCommandAdvisory('/bin/sh /tmp/mytask/run.sh');
  assert.ok(tmp.some((w) => /\/tmp/.test(w)));

  const missingCleanupPlan = opsRequestAdvisory({
    command: 'bash /home/jas/apps/infra/scripts/apply_market_data_cleanup.sh',
    summary: '清理 leaf 旧备份',
    reason: '腾空间',
  });
  assert.ok(missingCleanupPlan.some((w) => /dry-run|保留清单/.test(w)));
  const missingRetention = opsRequestAdvisory({
    command: 'bash /home/jas/apps/infra/scripts/apply_deploy.sh',
    summary: '部署并 backup 旧目录',
  });
  assert.ok(missingRetention.some((w) => /保留\/轮转/.test(w)));
  const goodCleanup = opsRequestAdvisory({
    command: 'bash /home/jas/apps/infra/scripts/apply_cleanup.sh --dry-run',
    summary: '清理旧备份（dry-run 精确清单；保留当前+最近3份）',
    reason: 'retention cleanup',
  });
  assert.ok(!goodCleanup.some((w) => /dry-run|保留\/轮转/.test(w)));
});

test('MCP ops_request shows command advisory and ops_status reports completion', async () => {
  const { root, wf } = fixture();
  const tools = buildTools({ root });
  const ctx = { wf, role: 'todo' as const, repo: 'ops', declared: true };
  const req = await invokeTool(
    tools,
    'ops_request',
    {
      target: 'staging',
      command: 'echo "pkill -f old-worker"; echo maybe',
      summary: 'check advisory output',
      reason: 'test advisory',
      repo: 'ops',
    },
    ctx,
  );
  const reqText = typeof req === 'string' ? req : req.content.map((c) => c.text).join('\n');
  assert.match(reqText, /命令规范提示/);
  assert.match(reqText, /pkill/);
  const id = /op-[A-Za-z0-9-]+/.exec(reqText)?.[0];
  assert.ok(id, reqText);
  wf.approveOps(id);
  await invokeTool(tools, 'ops_apply', { approval: id, repo: 'ops' }, ctx);
  const st = await invokeTool(tools, 'ops_status', { approval: id }, ctx);
  const stText = typeof st === 'string' ? st : st.content.map((c) => c.text).join('\n');
  assert.match(stText, /succeeded/);
  assert.match(stText, /exit=0/);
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

test('ops_request(read_only=true) auto-approves safe reads and rejects writes', async () => {
  const { wf } = fixture();
  const tools = buildTools({ root: wf.root });
  const ctx = { wf, role: 'ops' as const, repo: 'ops', declared: true };
  const out = await invokeTool(
    tools,
    'ops_request',
    {
      target: 'leaf',
      command: 'echo read-only-ok',
      summary: 'read-only smoke',
      reason: 'verify read-only auto approval',
      repo: 'ops',
      read_only: true,
    },
    ctx,
  );
  const text = typeof out === 'string' ? out : out.content.map((c) => c.text).join('\n');
  assert.match(text, /read_only/);
  const id = /op-[A-Za-z0-9-]+/.exec(text)?.[0];
  assert.ok(id, text);
  const a = readOpsApproval(wf.root, id)!;
  assert.equal(a.read_only, true);
  assert.equal(a.approved_by, 'auto:read-only');
  assert.ok(a.approved_at);
  // No separate main approval is needed.
  const applied = await wf.applyOps({ id, role: 'ops', repo: 'ops' });
  assert.equal(applied.exitCode, 0);
  assert.match(applied.output, /read-only-ok/);

  for (const command of [
    'systemctl restart foo',
    'rm -rf /tmp/x',
    'echo hi > /tmp/x',
    'python3 /tmp/x.py',
    'cp a b',
    'bash -c "echo x" --apply',
  ]) {
    assert.ok(opsReadOnlyViolation(command), command);
    assert.throws(
      () =>
        wf.requestOps({
          repoId: 'ops',
          target: 'staging',
          command,
          reason: 'x',
          role: 'ops',
          readOnly: true,
        }),
      /read_only/,
      command,
    );
  }
  assert.equal(opsReadOnlyViolation('python3 /tmp/x.py --check'), null);
  assert.equal(opsReadOnlyViolation('ssh leaf "shasum -a 256 /tmp/x"'), null);
});

test('opsResourceAdvisory flags prose keys and ignores the target', () => {
  assert.deepEqual(opsResourceAdvisory('leaf 192.168.0.109', ['leaf', 'host:leaf']), []);
  const warnings = opsResourceAdvisory('leaf', [
    'leaf',
    'M48 12-29 switch to 1000/ratio=1: build/deploy new bin + configs',
  ]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /短资源键|短 key/);
});

test('reconcileOpsJobs marks dead-pid running jobs failed or timeout', () => {
  const { root, wf } = fixture();
  const a = request(wf, 'echo stale');
  wf.approveOps(a.id);
  const logRel = path.join('.workflow', 'runtime', 'ops', `${a.id}-1.log`);
  fs.mkdirSync(path.dirname(path.join(root, logRel)), { recursive: true });
  fs.writeFileSync(path.join(root, logRel), '$ echo stale\n');
  writeOpsJob(root, {
    approval_id: a.id,
    state: 'running',
    started_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
    pid: 999999,
    timeout_ms: 60_000,
    log_file: logRel,
  });
  const marked = wf.reconcileOpsJobs();
  assert.deepEqual(marked, [a.id]);
  assert.equal(readOpsJob(root, a.id)?.state, 'timeout');
  assert.ok(readOpsApproval(root, a.id)?.used_at);
});
