import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkAcl } from '../src/core/acl.js';
import { init } from '../src/core/init.js';
import {
  markdownRequestState,
  validateMarkdownGlobs,
  validateMarkdownWritePaths,
} from '../src/core/markdown-allow.js';
import { Workflow } from '../src/core/workflow.js';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-md-'));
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
  fs.writeFileSync(path.join(repo, 'README.md'), '# repo-a\n');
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
  init({ root, program: 'md-test', repos: ['repo-a'], adopt: true });
  return { root, repo, wf: new Workflow(root) };
}

test('main Markdown whitelist is empty by default and can be approved (main already has full ACL)', () => {
  const { root, repo, wf } = fixture();
  assert.deepEqual(wf.mainMarkdownAllow(), []);
  const before = checkAcl('main', path.join(repo, 'README.md'), root, 'repo-a', repo);
  assert.equal(before.allowed, true);

  const req = wf.requestMarkdown({
    kind: 'whitelist',
    paths: ['README.md'],
    whitelistAction: 'add',
    reason: 'main maintains the repo README',
    role: 'main',
  });
  assert.equal(markdownRequestState(req), 'pending');
  const approved = wf.approveMarkdown(req.id);
  assert.ok(approved.approved_at);
  assert.deepEqual(wf.mainMarkdownAllow(), ['README.md']);
  assert.deepEqual(new Workflow(root).mainMarkdownAllow(), ['README.md']);

  const after = checkAcl(
    'main',
    path.join(repo, 'README.md'),
    root,
    'repo-a',
    repo,
    [{ id: 'repo-a', abs: repo }],
    wf.mainMarkdownAllow(),
  );
  assert.equal(after.allowed, true);
  assert.equal(
    checkAcl('main', path.join(root, '.workflow/program.yaml'), root, '', root, [
      { id: 'repo-a', abs: repo },
    ]).allowed,
    true,
    'main may edit program.yaml directly; a root commit approval still applies',
  );
});

test('a write grant is path-level, temporary and can be canceled', () => {
  const { wf } = fixture();
  assert.equal(wf.markdownWriteAllowed('repo-a', 'README.md').allowed, false);
  const req = wf.requestMarkdown({
    kind: 'write',
    repoId: 'repo-a',
    paths: ['README.md'],
    reason: 'one-off README edit',
    role: 'main',
  });
  wf.approveMarkdown(req.id);
  assert.equal(wf.markdownWriteAllowed('repo-a', 'README.md').allowed, true);
  assert.equal(wf.markdownWriteAllowed('repo-a', 'CHANGELOG.md').allowed, false);
  const c = wf.cancelMarkdown(req.id, 'user', 'done');
  assert.ok(c.canceled_at);
  assert.equal(wf.markdownWriteAllowed('repo-a', 'README.md').allowed, false);
});

test('main has full ACL access including enforcement-plane and source paths', () => {
  const { root, repo } = fixture();
  const allow = ['**/*.md'];
  assert.equal(
    checkAcl('main', path.join(repo, '.claude/settings.md'), root, 'repo-a', repo, [], allow)
      .allowed,
    true,
  );
  assert.equal(
    checkAcl('main', path.join(repo, 'docs/evidence/M1.md'), root, 'repo-a', repo, [], allow)
      .allowed,
    true,
  );
  assert.equal(
    checkAcl('main', path.join(repo, 'src/README.md'), root, 'repo-a', repo, [], allow).allowed,
    true,
  );
  assert.equal(checkAcl('main', path.join(repo, 'src/lib.rs'), root, 'repo-a', repo).allowed, true);
});

test('only main/user can request Markdown permissions', () => {
  const { wf } = fixture();
  assert.throws(
    () =>
      wf.requestMarkdown({
        kind: 'write',
        repoId: 'repo-a',
        paths: ['README.md'],
        reason: 'nope',
        role: 'todo',
      }),
    /只有 main\/user/,
  );
  assert.throws(() => validateMarkdownWritePaths(['README.txt']), /只允许 Markdown/);
  assert.throws(() => validateMarkdownWritePaths(['.claude/settings.md']), /受保护/);
  assert.throws(() => validateMarkdownWritePaths(['docs/agent-questions.md']), /受保护/);
  assert.deepEqual(validateMarkdownWritePaths(['./README.md']), ['README.md']);
  assert.throws(() => validateMarkdownGlobs(['../outside.md']), /相对/);
  assert.throws(() => validateMarkdownGlobs(['/abs.md']), /相对/);
});

test('concurrent whitelist approvals do not overwrite each other', () => {
  const { wf } = fixture();
  const a = wf.requestMarkdown({
    kind: 'whitelist',
    paths: ['README.md'],
    whitelistAction: 'add',
    reason: 'readme',
    role: 'main',
  });
  const b = wf.requestMarkdown({
    kind: 'whitelist',
    paths: ['CHANGELOG.md'],
    whitelistAction: 'add',
    reason: 'changelog',
    role: 'main',
  });
  wf.approveMarkdown(a.id);
  wf.approveMarkdown(b.id);
  assert.deepEqual(wf.mainMarkdownAllow().sort(), ['CHANGELOG.md', 'README.md']);
});
