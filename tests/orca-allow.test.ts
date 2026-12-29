import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { init } from '../src/core/init.js';
import {
  listOrcaRequests,
  orcaCommandKey,
  orcaGrantFor,
  orcaRequestState,
  readOrcaRequest,
  writeOrcaRequest,
} from '../src/core/orca-allow.js';
import { Workflow } from '../src/core/workflow.js';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-orca-allow-'));
  const repo = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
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
  init({ root, program: 'orca-allow-test', repos: ['repo-a'], adopt: true });
  return { root, repo, wf: new Workflow(root) };
}

test('orcaCommandKey ignores quoting and whitespace differences', () => {
  assert.equal(
    orcaCommandKey('orca terminal send --terminal term_x "hello world"'),
    orcaCommandKey("'orca' terminal send --terminal term_x 'hello world'"),
  );
  assert.notEqual(
    orcaCommandKey('orca terminal send --terminal term_x hello'),
    orcaCommandKey('orca terminal send --terminal term_y hello'),
  );
});

test('Orca exception request requires a blocked command and a reason', () => {
  const { wf } = fixture();
  assert.throws(
    () => wf.requestOrca({ command: 'orca status --json', reason: 'x', role: 'todo' }),
    /不需要 Orca 例外/,
  );
  assert.throws(
    () =>
      wf.requestOrca({
        command: 'orca terminal send --terminal t hi',
        reason: '   ',
        role: 'todo',
      }),
    /reason/,
  );
});

test('approved Orca exception matches only the approved command within the window', () => {
  const { root, wf } = fixture();
  const command = 'orca terminal send --terminal term_x "hello world"';
  const rec = wf.requestOrca({
    command,
    reason: 'notify an unbound terminal',
    role: 'todo',
    repo: 'repo-a',
  });
  assert.match(rec.id, /^orc-/);
  assert.equal(orcaRequestState(rec), 'pending');
  assert.equal(wf.orcaExceptionAllowed(command).allowed, false);
  // Pending requests surface as a next action for main.
  assert.ok(
    wf.programStatus().next.some((n) => n.actor === 'main' && /Orca CLI 例外/.test(n.action)),
  );

  const approved = wf.approveOrca(rec.id, 'main');
  assert.equal(approved.approved_by, 'main');
  assert.equal(orcaRequestState(approved), 'approved');
  assert.ok(approved.grant_expires_at);

  assert.equal(
    wf.orcaExceptionAllowed("orca terminal send --terminal term_x 'hello world'").allowed,
    true,
  );
  assert.equal(
    wf.orcaExceptionAllowed('orca terminal send --terminal term_y "hello world"').allowed,
    false,
  );
  const used = readOrcaRequest(root, rec.id);
  assert.ok(used?.used_at);

  // Expire the grant.
  const expired = used;
  assert.ok(expired);
  expired!.grant_expires_at = new Date(Date.now() - 1000).toISOString();
  writeOrcaRequest(root, expired!);
  assert.equal(orcaRequestState(expired!), 'expired');
  assert.equal(orcaGrantFor(root, command), null);
  assert.equal(wf.orcaExceptionAllowed(command).allowed, false);
});

test('canceled Orca exception no longer grants the command', () => {
  const { wf } = fixture();
  const command = 'orca orchestration send --type question --subject x';
  const rec = wf.requestOrca({ command, reason: 'reason', role: 'plan' });
  assert.equal(wf.orcaExceptionAllowed(command).allowed, false);
  const canceled = wf.cancelOrca(rec.id, 'user', 'not needed');
  assert.equal(orcaRequestState(canceled), 'canceled');
  assert.equal(wf.orcaExceptionAllowed(command).allowed, false);
  assert.throws(() => wf.approveOrca(rec.id, 'main'), /已取消/);
});

test('expired pending requests cannot be approved', () => {
  const { root, wf } = fixture();
  const rec = wf.requestOrca({
    command: 'orca terminal send --terminal t hi',
    reason: 'r',
    role: 'todo',
  });
  const stored = readOrcaRequest(root, rec.id);
  assert.ok(stored);
  stored!.expires_at = new Date(Date.now() - 1000).toISOString();
  writeOrcaRequest(root, stored!);
  assert.equal(orcaRequestState(stored!), 'expired');
  assert.throws(() => wf.approveOrca(rec.id, 'main'), /已过期/);
  assert.equal(listOrcaRequests(root).length, 1);
});
