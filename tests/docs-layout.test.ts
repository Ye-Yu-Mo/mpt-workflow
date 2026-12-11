import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig, saveConfig, writeRootPointer } from '../src/core/config.js';
import { excludeFromGit, init } from '../src/core/init.js';
import { parseRepoQuestions } from '../src/core/questions.js';
import { Workflow } from '../src/core/workflow.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function plan(): string {
  return ['# PLAN: repo-a', '', '| M | 名称 |', '|---|---|', '| M1 | first |', ''].join('\n');
}

function todo(): string {
  return [
    '# TODO-M1: first',
    '',
    '> 状态：待实现　受验 SHA：实现完成后回填',
    '',
    '## 0. 边界',
    '',
    '- **影响文件**：',
    '  - `src/m1.txt`',
    '',
    '## 3. 验收标准（可执行）',
    '',
    '- [ ] echo 通过',
    '',
    '- **回归命令**：`true`',
    '',
  ].join('\n');
}

function fixture(layout: 'flat' | 'docs', opts: { liveLayout?: 'flat' | 'docs' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-docsl-'));
  const repoAbs = path.join(root, 'repo-a');
  const fileLayout = opts.liveLayout ?? layout;
  const dir = fileLayout === 'docs' ? path.join(repoAbs, 'docs') : repoAbs;
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(repoAbs, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'PLAN.md'), plan());
  fs.writeFileSync(path.join(dir, 'TODO-M1.md'), todo());
  fs.writeFileSync(path.join(repoAbs, 'src', 'm1.txt'), 'm1\n');
  git(repoAbs, ['init', '-q']);
  git(repoAbs, ['config', 'user.email', 't@example.com']);
  git(repoAbs, ['config', 'user.name', 't']);
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'init']);
  init({ root, program: 'p', repos: ['repo-a'], adopt: true });
  const cfg = loadConfig(root);
  if (!cfg) throw new Error('missing config');
  cfg.doc_layout = layout;
  cfg.orca = { ...(cfg.orca || {}), tdd: false };
  saveConfig(root, cfg);
  return { root, repoAbs };
}

test('docs layout drives state, claim, evidence, accept and commit', async () => {
  const { root, repoAbs } = fixture('docs');
  const wf = new Workflow(root);
  assert.equal(wf.docLayout('repo-a'), 'docs');
  assert.equal(wf.todoPath('repo-a', 'M1'), path.join(repoAbs, 'docs', 'TODO-M1.md'));

  const state = wf.repoState('repo-a');
  assert.equal(state.plan?.file.endsWith('docs/PLAN.md'), true);
  assert.equal(state.milestones.length, 1);
  assert.equal(state.milestones[0].todoFile, 'repo-a/docs/TODO-M1.md');

  wf.claim('repo-a', 'M1', 'todo');
  fs.writeFileSync(path.join(repoAbs, 'src', 'm1.txt'), 'done\n');
  const ev = await wf.runEvidence({
    repoId: 'repo-a',
    milestone: 'M1',
    command: 'true',
    role: 'todo',
  });
  assert.equal(ev.exitCode, 0);
  assert.ok(fs.existsSync(path.join(repoAbs, 'docs', 'evidence', 'M1.jsonl')));
  wf.complete('repo-a', 'M1', 'todo');
  assert.equal(wf.repoState('repo-a').milestones[0].status, 'review');
  wf.accept('repo-a', 'M1', 'plan');
  const req = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat(M1): docs layout',
    role: 'todo',
    milestone: 'M1',
  });
  wf.approve(req.approval.id, 'user');
  wf.commitApproved({ repoId: 'repo-a', approvalId: req.approval.id, role: 'user' });
  assert.equal(wf.repoState('repo-a').milestones[0].status, 'committed');
  assert.match(git(repoAbs, ['log', '-1', '--format=%B']), /M1/);
});

test('a per-repo flat override keeps reading root PLAN/TODO', () => {
  const { root } = fixture('docs');
  const repoB = path.join(root, 'repo-b');
  fs.mkdirSync(repoB, { recursive: true });
  fs.writeFileSync(path.join(repoB, 'PLAN.md'), plan());
  fs.writeFileSync(path.join(repoB, 'TODO-M1.md'), todo());
  git(repoB, ['init', '-q']);
  git(repoB, ['config', 'user.email', 't@example.com']);
  git(repoB, ['config', 'user.name', 't']);
  git(repoB, ['add', '-A']);
  git(repoB, ['commit', '-qm', 'init']);
  const cfg = loadConfig(root);
  if (!cfg) throw new Error('missing config');
  cfg.repos.push({ id: 'repo-b', path: 'repo-b', doc_layout: 'flat' });
  saveConfig(root, cfg);
  const wf = new Workflow(root);
  assert.equal(wf.docLayout('repo-b'), 'flat');
  assert.equal(wf.todoPath('repo-b', 'M1'), path.join(repoB, 'TODO-M1.md'));
  assert.equal(wf.repoState('repo-b').milestones.length, 1);
});

test('docs config falls back to a flat file and doctor warns', () => {
  const { root } = fixture('docs', { liveLayout: 'flat' });
  const wf = new Workflow(root);
  const state = wf.repoState('repo-a');
  assert.equal(state.milestones.length, 1);
  const findings = wf.doctor();
  assert.ok(findings.some((f) => f.code === 'doc-layout-mixed'));
});

test('a lane worktree uses the same docs-relative TODO path', () => {
  const { root, repoAbs } = fixture('docs');
  const wf = new Workflow(root);
  const laneAbs = path.join(root, 'lane-m1');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'mpt/lane-m1', laneAbs, 'HEAD']);
  writeRootPointer(laneAbs, root);
  excludeFromGit(laneAbs, ['.mpt-root', '.mpt-lane.json', '.mcp.json', '.claude/settings.json']);
  const lane = wf.lanes.create({
    lane_id: 'repo-a-M1-docs',
    repo: 'repo-a',
    milestone: 'M1',
    actor: 'todo@repo-a/M1',
    worktree_abs: laneAbs,
    branch: 'mpt/lane-m1',
    base_head: git(repoAbs, ['rev-parse', 'HEAD']).trim(),
    state: 'active',
  });
  assert.equal(wf.todoPath('repo-a', 'M1'), path.join(laneAbs, 'docs', 'TODO-M1.md'));
  assert.equal(wf.repoState('repo-a').milestones[0].lane?.lane_id, lane.lane_id);
});

test('questions are written per file under docs/ and the index is regenerated', () => {
  const { root, repoAbs } = fixture('docs');
  const wf = new Workflow(root);
  const asked = wf.askQuestion({
    to: 'PLAN',
    from: 'todo',
    repoId: 'repo-a',
    blocking: true,
    context: '选 A 还是 B',
    options: [
      { id: 'A', text: 'A' },
      { id: 'B', text: 'B' },
    ],
  });
  assert.equal(asked.id, 'Q-repo-a-001');
  assert.equal(asked.file, path.join(repoAbs, 'docs', 'questions', 'Q-repo-a-001.md'));
  assert.ok(fs.existsSync(asked.file));
  const index = fs.readFileSync(path.join(repoAbs, 'docs', 'agent-questions.md'), 'utf8');
  assert.match(index, /generated by mpt-workflow/);
  assert.match(index, /Q-repo-a-001/);
  assert.equal(wf.allQuestions().length, 1);
  assert.equal(wf.updateQuestionById(asked.id, { status: 'closed', resolution: 'A' }), true);
  assert.equal(parseRepoQuestions(repoAbs, 'docs', 'repo-a')[0].status, 'closed');
});

test('main→user questions follow the program layout under the umbrella', () => {
  const { root } = fixture('docs');
  const wf = new Workflow(root);
  const asked = wf.askQuestion({
    to: 'user',
    from: 'main',
    blocking: false,
    context: 'root question',
  });
  assert.equal(asked.id, 'Q-root-001');
  assert.equal(asked.file, path.join(root, 'docs', 'questions', 'Q-root-001.md'));
  assert.ok(fs.existsSync(asked.file));
  assert.ok(fs.existsSync(path.join(root, 'docs', 'agent-questions.md')));
});

test('init scaffolds a generated questions index in docs layout', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-docsl-init-'));
  const repoAbs = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(repoAbs, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, '.workflow'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.workflow', 'program.yaml'),
    'program: p\ndoc_layout: docs\nrepos:\n  - id: repo-a\n    path: repo-a\n',
  );
  fs.writeFileSync(path.join(repoAbs, 'docs', 'PLAN.md'), plan());
  init({ root, adopt: true });
  const index = fs.readFileSync(path.join(repoAbs, 'docs', 'agent-questions.md'), 'utf8');
  assert.match(index, /generated by mpt-workflow/);
});

test('invalid doc_layout is reported by doctor', () => {
  const { root } = fixture('docs');
  const p = path.join(root, '.workflow', 'program.yaml');
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('doc_layout: docs', 'doc_layout: doc'));
  const wf = new Workflow(root);
  const findings = wf.doctor();
  assert.ok(findings.some((f) => f.code === 'doc-layout'));
  assert.match(findings.find((f) => f.code === 'doc-layout')?.message ?? '', /doc_layout=doc/);
});

test('a leftover root TODO in docs layout is reported as mixed', () => {
  const { root, repoAbs } = fixture('docs');
  fs.renameSync(path.join(repoAbs, 'docs', 'TODO-M1.md'), path.join(repoAbs, 'TODO-M1.md'));
  const wf = new Workflow(root);
  assert.equal(wf.repoState('repo-a').milestones.length, 1);
  const findings = wf.doctor();
  assert.ok(findings.some((f) => f.code === 'doc-layout-mixed'));
});

test('a partially moved TODO stays readable in flat layout', () => {
  const { root, repoAbs } = fixture('flat');
  fs.mkdirSync(path.join(repoAbs, 'docs'), { recursive: true });
  fs.renameSync(path.join(repoAbs, 'TODO-M1.md'), path.join(repoAbs, 'docs', 'TODO-M1.md'));
  const wf = new Workflow(root);
  const st = wf.repoState('repo-a');
  assert.equal(st.milestones.length, 1);
  assert.equal(st.milestones[0].status, 'todo_ready');
  assert.equal(st.milestones[0].todoFile, 'repo-a/docs/TODO-M1.md');
  assert.equal(wf.todoPath('repo-a', 'M1'), path.join(repoAbs, 'docs', 'TODO-M1.md'));
  const actions = wf.programStatus().next.map((n) => n.action);
  assert.ok(!actions.some((a) => /写 TODO-M1/.test(a)));
  assert.ok(wf.doctor().some((f) => f.code === 'doc-layout-mixed'));
  wf.claim('repo-a', 'M1', 'todo');
  assert.equal(wf.milestone('repo-a', 'M1').status, 'implementing');
});

test('doctor reports question index drift in docs layout', () => {
  const { root, repoAbs } = fixture('docs');
  const wf = new Workflow(root);
  wf.askQuestion({
    to: 'PLAN',
    from: 'todo',
    repoId: 'repo-a',
    blocking: false,
    context: 'index drift',
  });
  const index = path.join(repoAbs, 'docs', 'agent-questions.md');
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('index drift', 'tampered'));
  const findings = wf.doctor();
  assert.ok(findings.some((f) => f.code === 'questions-index-drift'));
});
