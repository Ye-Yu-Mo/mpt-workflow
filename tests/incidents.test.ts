import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { incidentsDir, validateIncidentDoc } from '../src/core/incidents.js';
import { init } from '../src/core/init.js';
import { Workflow } from '../src/core/workflow.js';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-inc-'));
  const repo = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n',
  );
  fs.writeFileSync(
    path.join(repo, 'TODO-M1.md'),
    '# TODO-M1: first\n\n> 状态：待实现\n\n- **影响文件**：\n  - `src/lib.rs`\n\n## 验收标准\n\n- [ ] test\n',
  );
  fs.writeFileSync(path.join(repo, 'src/lib.rs'), 'fn f() {}\n');
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 't@example.com'],
    ['config', 'user.name', 't'],
    ['add', '-A'],
    ['commit', '-qm', 'init'],
  ]) {
    git(repo, args);
  }
  init({ root, program: 'inc-test', repos: ['repo-a'], adopt: true });
  return { root, repo, wf: new Workflow(root) };
}

function fillDoc(root: string, docPath: string) {
  const abs = path.join(root, docPath);
  const body = [
    '# incident',
    '',
    '## 时间线',
    '- 10:00 发现故障',
    '## 根因',
    '- 配置错误',
    '## 操作',
    '- 重启服务',
    '## 证据',
    '- OPS.jsonl',
    '## 回滚',
    '- 恢复旧配置',
    '## 后续',
    '- 增加检查',
  ].join('\n');
  fs.writeFileSync(abs, `${body}\n`);
}

test('incident mode auto-approves main ops and requires a complete postmortem', async () => {
  const { root, repo, wf } = fixture();
  const inc = wf.openIncident({ kind: 'ops', summary: 'service down', role: 'main' });
  assert.ok(fs.existsSync(path.join(root, inc.doc_path)));
  assert.match(
    validateIncidentDoc(fs.readFileSync(path.join(root, inc.doc_path), 'utf8')).join('\n'),
    /没有内容/,
  );

  const a = wf.requestOps({
    repoId: 'repo-a',
    target: 'staging',
    command: 'echo incident-ok',
    reason: 'restore service during incident',
    role: 'main',
  });
  assert.equal(a.incident_id, inc.id);
  assert.ok(a.approved_at);
  assert.match(String(a.approved_by), /incident/);
  const r = await wf.applyOps({ id: a.id, role: 'main', repo: 'repo-a' });
  assert.match(r.output, /incident-ok/);
  const evidence = fs.readFileSync(path.join(repo, 'docs/evidence/OPS.jsonl'), 'utf8');
  assert.match(evidence, new RegExp(inc.id));

  assert.throws(() => wf.closeIncident(inc.id, 'main'), /事故文档未完成/);
  fillDoc(root, inc.doc_path);
  const closed = wf.closeIncident(inc.id, 'main', 'service restored');
  assert.ok(closed.closed_at);
  assert.equal(wf.incidents().find((i) => i.id === inc.id)?.closed_at !== undefined, true);
});

test('aborting an incident revokes its unused auto-approved ops', async () => {
  const { wf } = fixture();
  const inc = wf.openIncident({ kind: 'ops', summary: 'revoke me', role: 'main' });
  const a = wf.requestOps({
    repoId: 'repo-a',
    target: 'staging',
    command: 'echo should-not-run',
    reason: 'incident action',
    role: 'main',
  });
  assert.ok(a.approved_at);
  wf.abortIncident(inc.id, 'user', 'stop');
  await assert.rejects(
    wf.applyOps({ id: a.id, role: 'main', repo: 'repo-a' }),
    /事故.*已结束|已取消/,
  );
});

test('aborting or expiring an incident stops auto-approval', () => {
  const { root, wf } = fixture();
  const inc = wf.openIncident({ kind: 'dev', summary: 'bad deploy', role: 'main' });
  wf.abortIncident(inc.id, 'user', 'false alarm');
  const a = wf.requestOps({
    repoId: 'repo-a',
    target: 'staging',
    command: 'echo no-auto',
    reason: 'not an incident now',
    role: 'main',
  });
  assert.equal(a.approved_at, undefined);
  assert.equal(a.incident_id, undefined);

  const second = wf.openIncident({ kind: 'dev', summary: 'expire me', role: 'main' });
  const p = path.join(incidentsDir(root), `${second.id}.json`);
  const rec = JSON.parse(fs.readFileSync(p, 'utf8')) as { expires_at: string };
  rec.expires_at = new Date(0).toISOString();
  fs.writeFileSync(p, JSON.stringify(rec, null, 2));
  const third = wf.requestOps({
    repoId: 'repo-a',
    target: 'staging',
    command: 'echo expired',
    reason: 'expired incident',
    role: 'main',
  });
  assert.equal(third.approved_at, undefined);
});

test('only main/user can open or close incidents', () => {
  const { wf } = fixture();
  assert.throws(
    () => wf.openIncident({ kind: 'ops', summary: 'no', role: 'todo' }),
    /只有 main\/user/,
  );
  const inc = wf.openIncident({ kind: 'ops', summary: 'yes', role: 'main' });
  assert.throws(() => wf.closeIncident(inc.id, 'todo'), /只有 main\/user/);
  assert.throws(() => wf.abortIncident(inc.id, 'todo'), /只有 main\/user/);
});
