import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkAcl } from '../src/core/acl.js';
import { init } from '../src/core/init.js';
import { Workflow } from '../src/core/workflow.js';
import { buildTools } from '../src/mcp/server.js';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-ops-role-'));
  const ops = path.join(root, 'ops');
  fs.mkdirSync(path.join(ops, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ops, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(ops, 'PLAN.md'),
    '# PLAN: ops\n\n| M | 名称 |\n|---|---|\n| M1 | run |\n',
  );
  fs.writeFileSync(
    path.join(ops, 'TODO-M1.md'),
    '# TODO-M1: run\n\n> 状态：待实现\n\n- **影响文件**：\n  - `src/run.sh`\n\n## 验收标准\n\n- [ ] test\n',
  );
  fs.writeFileSync(path.join(ops, 'src/run.sh'), '#!/bin/sh\n');
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 't@example.com'],
    ['config', 'user.name', 't'],
    ['add', '-A'],
    ['commit', '-qm', 'init'],
  ]) {
    git(ops, args);
  }
  init({ root, program: 'ops-role', repos: ['ops'], adopt: true });
  return { root, ops, wf: new Workflow(root) };
}

test('ops is a bound role that plans and executes its repo', async () => {
  const { root, ops, wf } = fixture();
  const repos = [{ id: 'ops', abs: ops }];
  assert.equal(checkAcl('ops', path.join(ops, 'PLAN.md'), root, 'ops', ops, repos).allowed, true);
  assert.equal(
    checkAcl('ops', path.join(ops, 'TODO-M1.md'), root, 'ops', ops, repos).allowed,
    true,
  );
  assert.equal(
    checkAcl('ops', path.join(ops, 'src/run.sh'), root, 'ops', ops, repos).allowed,
    true,
  );
  assert.equal(
    checkAcl('ops', path.join(root, 'CLAUDE.md'), root, 'ops', ops, repos).allowed,
    false,
  );
  assert.equal(
    checkAcl('ops', path.join(ops, '.claude/settings.json'), root, 'ops', ops, repos).allowed,
    false,
  );

  assert.equal(wf.claim('ops', 'M1', 'ops').status, 'implementing');
  await wf.runEvidence({ repoId: 'ops', milestone: 'M1', command: 'exit 0', role: 'ops' });
  assert.equal(wf.complete('ops', 'M1', 'ops').status, 'review');
  assert.throws(() => wf.accept('ops', 'M1', 'ops'), /只有 PLAN/);
  assert.equal(wf.accept('ops', 'M1', 'main').status, 'accepted');
});

test('main has full access and can request a commit outside the TODO impact list', () => {
  const { ops, wf } = fixture();
  fs.writeFileSync(path.join(ops, 'extra.txt'), 'extra\n');
  const req = wf.requestCommit({
    repoId: 'ops',
    message: 'feat: extra',
    role: 'main',
  });
  assert.ok(req.approval.id);
  assert.ok(req.files.includes('extra.txt'));
});

test('ops tools are exposed to the ops role, accept stays plan/main', () => {
  const { root } = fixture();
  const tools = buildTools({ root });
  const roles = (name: string) => tools.find((t) => t.name === name)?.roles.join(',');
  assert.equal(roles('milestone_claim'), 'todo,ops,main');
  assert.equal(roles('milestone_complete'), 'todo,ops,main');
  assert.equal(roles('evidence_run'), 'todo,plan,ops,main,test');
  assert.equal(roles('ops_request'), 'todo,ops,main');
  assert.equal(roles('ops_apply'), 'todo,ops,main,user');
  assert.equal(roles('milestone_accept'), 'plan,main');
});

test('ops messages are alert-only and go to main, not plan or user', () => {
  const { wf } = fixture();
  const sent = wf.msgs.send({
    from: { role: 'ops', repo: 'ops' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'ops update',
  });
  assert.ok(sent.message.id);
  assert.throws(
    () =>
      wf.msgs.send({
        from: { role: 'ops', repo: 'ops' },
        to: { role: 'plan', repo: 'ops' },
        kind: 'alert',
        subject: 'no plan',
      }),
    /只能发给 main/,
  );
  assert.throws(
    () =>
      wf.msgs.send({
        from: { role: 'ops', repo: 'ops' },
        to: { role: 'user' },
        kind: 'alert',
        subject: 'no user',
      }),
    /用户不接收消息/,
  );
});
