import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig, saveConfig } from '../src/core/config.js';
import { setRoleLease } from '../src/core/session.js';
import { Workflow } from '../src/core/workflow.js';

const CLI = path.resolve(process.cwd(), 'dist/cli.js');

function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-hook-'));
  const abs = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(abs, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(abs, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(abs, 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n',
  );
  fs.writeFileSync(
    path.join(abs, 'TODO-M1.md'),
    '# TODO-M1: first\n\n> 状态：实现中\n\n- **影响文件**：\n  - `src/lib.rs`\n',
  );
  fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() {}\n');
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 't@example.com'],
    ['config', 'user.name', 't'],
    ['add', '-A'],
    ['commit', '-qm', 'init'],
  ]) {
    git(abs, args);
  }
  execFileSync(
    process.execPath,
    [CLI, 'init', '--root', root, '--repo', 'repo-a', '--install-hooks'],
    { encoding: 'utf8' },
  );
  return { root, abs };
}

test('installed pre-commit hook lets a todo session commit its own milestone', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { abs } = fixture();
  // Simulate what the workflow tools write: the TODO status and source change.
  fs.appendFileSync(path.join(abs, 'TODO-M1.md'), '\n> 证据时间：now\n');
  fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() { 1 }\n');
  git(abs, ['add', '-A']);
  git(abs, ['commit', '-qm', 'feat(M1): work'], { WF_ROLE: 'todo', WF_REPO: 'repo-a' });
  assert.match(git(abs, ['log', '-1', '--format=%s']), /feat\(M1\): work/);
});

test('installed pre-commit hook accepts a disjoint approval after HEAD moved', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, abs } = fixture();
  const wf = new Workflow(root);
  fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() { 2 }\n');
  const code = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat: code',
    role: 'todo',
    files: ['src/lib.rs'],
  });
  fs.appendFileSync(path.join(abs, 'PLAN.md'), '\n> plan note\n');
  const plan = wf.requestCommit({
    repoId: 'repo-a',
    message: 'docs: plan',
    role: 'plan',
    files: ['PLAN.md'],
  });
  const results = wf.approveMany([code.approval.id, plan.approval.id]);
  assert.ok(
    results.every((r) => r.ok),
    JSON.stringify(results),
  );
  wf.commitApproved({ repoId: 'repo-a', approvalId: code.approval.id, role: 'todo' });
  const second = wf.commitApproved({
    repoId: 'repo-a',
    approvalId: plan.approval.id,
    role: 'plan',
  });
  assert.ok('head' in second && second.head);
  assert.match(git(abs, ['show', 'HEAD:src/lib.rs']), /fn f\(\) \{ 2 \}/);
  assert.match(git(abs, ['show', 'HEAD:PLAN.md']), /plan note/);
});

test('pre-commit uses the milestone whose impact list covers the staged files', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { abs } = twoMilestoneFixture();
  // M1 is implementing (would be current), but this change belongs to M2.
  fs.writeFileSync(path.join(abs, 'src/b.rs'), 'b changed\n');
  git(abs, ['add', '-A']);
  git(abs, ['commit', '-qm', 'feat(M2): b'], { WF_ROLE: 'todo', WF_REPO: 'repo-a' });
  assert.match(git(abs, ['log', '-1', '--format=%s']), /feat\(M2\): b/);
});

test('installed pre-commit hook blocks files outside the TODO list', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { abs } = fixture();
  fs.writeFileSync(path.join(abs, 'src/extra.rs'), 'fn g() {}\n');
  git(abs, ['add', '-A']);
  try {
    git(abs, ['commit', '-qm', 'feat: extra'], { WF_ROLE: 'todo', WF_REPO: 'repo-a' });
    assert.fail('pre-commit should have blocked the out-of-scope file');
  } catch (e) {
    const err = e as { status?: number; stderr?: string };
    assert.equal(err.status, 1);
    assert.match(String(err.stderr), /影响文件/);
  }
});

test('pre-commit rejects an approval whose staged tree changed', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, abs } = fixture();
  fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() { 1 }\n');
  git(abs, ['add', '-A']);
  const wf = new Workflow(root);
  const { approval: a } = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat: approved',
    role: 'plan',
  });
  wf.approve(a.id);
  // Replace the staged content after approval; the approval binds the old tree.
  fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() { 2 }\n');
  git(abs, ['add', '-A']);
  try {
    execFileSync(path.join(abs, '.git/hooks/pre-commit'), [], {
      cwd: abs,
      encoding: 'utf8',
      env: { ...process.env, WF_APPROVAL_ID: a.id, WF_ROLE: 'todo', WF_REPO: 'repo-a' },
    });
    assert.fail('pre-commit should reject the changed snapshot');
  } catch (e) {
    const err = e as { status?: number; stderr?: string };
    assert.equal(err.status, 1);
    assert.match(String(err.stderr), /暂存快照已变化/);
  }
});

function hookStatus(
  role: string | null,
  repo: string | null,
  cwd: string,
  tool: string,
  input: Record<string, unknown>,
  sessionId?: string,
): { status: number; stderr: string } {
  const env = { ...process.env } as Record<string, string>;
  delete env.WF_SESSION;
  delete env.CLAUDE_CODE_SESSION_ID;
  if (role) env.WF_ROLE = role;
  else delete env.WF_ROLE;
  if (repo) env.WF_REPO = repo;
  else delete env.WF_REPO;
  try {
    execFileSync(process.execPath, [CLI, 'hook', 'pretool'], {
      input: JSON.stringify({ cwd, tool_name: tool, tool_input: input, session_id: sessionId }),
      cwd,
      env,
      encoding: 'utf8',
    });
    return { status: 0, stderr: '' };
  } catch (e) {
    const err = e as { status?: number; stderr?: string };
    return { status: err.status ?? -1, stderr: String(err.stderr ?? '') };
  }
}

function twoMilestoneFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-hook-multi-'));
  const abs = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(abs, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(abs, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(abs, 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n| M2 | second |\n',
  );
  fs.writeFileSync(
    path.join(abs, 'TODO-M1.md'),
    '# TODO-M1: first\n\n> 状态：实现中\n\n- **影响文件**：\n  - `src/a.rs`\n\n## 验收标准\n\n- [ ] ok\n',
  );
  fs.writeFileSync(
    path.join(abs, 'TODO-M2.md'),
    '# TODO-M2: second\n\n> 状态：待验收\n\n- **影响文件**：\n  - `src/b.rs`\n\n## 验收标准\n\n- [ ] ok\n',
  );
  fs.writeFileSync(path.join(abs, 'src/a.rs'), 'a\n');
  fs.writeFileSync(path.join(abs, 'src/b.rs'), 'b\n');
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 't@example.com'],
    ['config', 'user.name', 't'],
    ['add', '-A'],
    ['commit', '-qm', 'init'],
  ]) {
    git(abs, args);
  }
  execFileSync(
    process.execPath,
    [CLI, 'init', '--root', root, '--repo', 'repo-a', '--install-hooks'],
    { encoding: 'utf8' },
  );
  return { root, abs };
}

function twoRepoFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-hook2-'));
  for (const id of ['repo-a', 'repo-b']) {
    const abs = path.join(root, id);
    fs.mkdirSync(path.join(abs, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(abs, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(abs, 'PLAN.md'),
      `# PLAN: ${id}\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n`,
    );
    fs.writeFileSync(
      path.join(abs, 'TODO-M1.md'),
      `# TODO-M1: first\n\n> 状态：实现中\n\n- **影响文件**：\n  - \`src/lib.rs\`\n`,
    );
    fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() {}\n');
    for (const args of [
      ['init', '-q'],
      ['config', 'user.email', 't@example.com'],
      ['config', 'user.name', 't'],
      ['add', '-A'],
      ['commit', '-qm', 'init'],
    ]) {
      git(abs, args);
    }
  }
  execFileSync(
    process.execPath,
    [CLI, 'init', '--root', root, '--repo', 'repo-a', '--repo', 'repo-b', '--install-hooks'],
    { encoding: 'utf8' },
  );
  return { root, a: path.join(root, 'repo-a'), b: path.join(root, 'repo-b') };
}

test('pretool blocks cross-repo writes and enforcement-plane files', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, a, b } = twoRepoFixture();

  assert.equal(
    hookStatus('plan', 'repo-a', a, 'Write', { file_path: path.join(b, 'PLAN.md') }).status,
    2,
  );
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Edit', { file_path: path.join(b, 'src/lib.rs') }).status,
    2,
  );
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Write', { file_path: path.join(a, '.claude/settings.json') })
      .status,
    2,
  );
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Write', { file_path: path.join(a, '.mcp.json') }).status,
    2,
  );
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Write', { file_path: path.join(a, 'docs/agent-questions.md') })
      .status,
    2,
  );
  assert.equal(
    hookStatus('main', null, root, 'Write', {
      file_path: path.join(root, '.workflow/runtime/approvals/ap-x.json'),
    }).status,
    2,
  );
});

test('pretool blocks git global options and self-approval', { skip: !fs.existsSync(CLI) }, () => {
  const { root, a, b } = twoRepoFixture();
  for (const command of [
    `git -C ${b} push`,
    'git -c user.name=x commit -m x',
    'git --git-dir=.git push',
    "bash -c 'git commit -m x'",
    "sh -c 'git push origin main'",
    'git -c alias.c=commit c -m x',
    'mpt-workflow approve ap-x',
    'mpt-workflow commit ap-x',
    'mpt-workflow ops-approve op-x',
    'mpt-workflow ops-run op-x',
    'mpt-workflow ops-cancel op-x',
    'mpt-workflow incident-open --kind ops --summary x',
    'mpt-workflow incident-close inc-x',
    'mpt-workflow incident-abort inc-x',
    'npx mpt-workflow@1.6.1 ops-run op-x',
    'node /tmp/mpt/dist/cli.js ops-approve op-x',
    'node --import tsx src/cli.ts approve ap-x',
  ]) {
    const r = hookStatus('todo', 'repo-a', a, 'Bash', { command });
    assert.equal(r.status, 2, command);
  }
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Bash', { command: 'git status --short' }).status,
    0,
  );
  // Root/umbrella commits go through the MCP approval tool too; the hook still
  // refuses a main session's Bash git commit at the umbrella root.
  const rootCommit = hookStatus('main', null, root, 'Bash', {
    command: 'git commit -m "docs: umbrella"',
  });
  assert.equal(rootCommit.status, 2);
  assert.match(rootCommit.stderr, /MCP/);
});

test('pretool blocks direct Orca mutations but allows worker_done/read', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, a } = twoRepoFixture();
  for (const command of [
    'orca orchestration send --to dispatch:ctx_x --type question --subject x',
    'orca orchestration send --to dispatch:ctx_x --type status --subject x',
    'orca orchestration send --to dispatch:ctx_x --subject x',
    '/opt/homebrew/bin/orca orchestration send --type handoff --subject x',
    'orca orchestration worker-start --spec-file /tmp/x --worktree current --agent claude',
    'orca orchestration worker-stop --dispatch ctx_x',
    'orca orchestration worker-release --dispatch ctx_x',
    'orca orchestration worker-keep-open --dispatch ctx_x',
    'orca orchestration task-create --spec x',
    'orca worktree create --repo id:r --name n',
    'orca worktree rm --worktree path:/tmp/wt',
    'orca worktree set --worktree active --workspace-status completed',
    'orca repo add --path /tmp/repo',
    'orca agent send abc hello',
    'orca terminal send --terminal term_x hello',
  ]) {
    const r = hookStatus('todo', 'repo-a', a, 'Bash', { command });
    assert.equal(r.status, 2, command);
    assert.match(r.stderr, /direct Orca|Orca 变更/, command);
  }
  // main is bound by the same mutation boundary; the mpt tools are the path.
  assert.equal(
    hookStatus('main', null, root, 'Bash', {
      command:
        'orca orchestration worker-start --spec-file /tmp/x --worktree current --agent claude',
    }).status,
    2,
  );

  for (const command of [
    'orca orchestration send --type worker_done --outcome succeeded --subject "done"',
    'orca orchestration send --subject done --type=worker_done --outcome succeeded',
    'orca orchestration check --peek --json',
    'orca orchestration reply --id msg-1 --body "ok"',
    'orca orchestration worker-list --json',
    'orca orchestration worker-show --dispatch ctx_x --json',
    'orca orchestration worker-read --dispatch ctx_x --json',
    'orca worktree list --json',
    'orca repo list --json',
    'orca agent list --json',
    'orca terminal list --json',
    'orca status --json',
    'orca skills get orca-cli',
  ]) {
    assert.equal(hookStatus('todo', 'repo-a', a, 'Bash', { command }).status, 0, command);
  }
});

test('pretool checks real redirects but ignores heredoc code', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { a } = twoRepoFixture();
  const heredoc = `cat > tests/generated.rs <<'EOF'
fn f() -> Runtime {}
fn g() => Result<BrokerAdapter, ThsMirrorOrder> {}
let ok = filled > 0 && n >= 2;
systemctl restart x
git commit -m x
orca orchestration send --type question
EOF`;
  assert.equal(hookStatus('test', 'repo-a', a, 'Bash', { command: heredoc }).status, 0, heredoc);
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Bash', {
      command: "bash <<'EOF'\ngit commit -m x\nEOF",
    }).status,
    2,
  );
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Bash', { command: 'echo x 2> src/lib.rs' }).status,
    0,
  );
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Bash', { command: 'echo x > ../outside.txt' }).status,
    2,
  );
});

test('main may push and merge normally but not force-push', { skip: !fs.existsSync(CLI) }, () => {
  const { root, a } = twoRepoFixture();
  assert.equal(
    hookStatus('main', null, root, 'Bash', { command: 'git push origin main' }).status,
    0,
  );
  assert.equal(hookStatus('main', null, root, 'Bash', { command: 'git merge feature' }).status, 0);
  const forced = hookStatus('main', null, root, 'Bash', {
    command: 'git push --force-with-lease origin main',
  });
  assert.equal(forced.status, 2);
  assert.match(forced.stderr, /只能普通 git push/);
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Bash', { command: 'git push origin main' }).status,
    2,
  );
});

test('blocking questions block mutating tools only in their repo', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { a, b } = twoRepoFixture();
  fs.writeFileSync(
    path.join(a, 'docs/agent-questions.md'),
    '# Agent questions\n\n## Q-repo-a-001 [open] to: PLAN\n- from: TODO\n- date: 2026-12-01\n- blocking: yes\n- context: stop\n- answer:\n- resolution:\n',
  );
  assert.equal(hookStatus('todo', 'repo-a', a, 'Bash', { command: 'ls' }).status, 2);
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Edit', { file_path: path.join(a, 'src/lib.rs') }).status,
    2,
  );
  assert.equal(
    hookStatus('todo', 'repo-a', a, 'Read', { file_path: path.join(a, 'src/lib.rs') }).status,
    0,
  );
  assert.equal(hookStatus('todo', 'repo-b', b, 'Bash', { command: 'ls' }).status, 0);
});

test('ops cannot mark a TODO accepted by hand', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { a } = twoRepoFixture();
  const content = `# TODO-M1: first

> 状态：已验收

- **影响文件**：
  - \`src/lib.rs\`

## 验收标准

- [ ] test
`;
  const r = hookStatus('ops', 'repo-a', a, 'Write', {
    file_path: path.join(a, 'TODO-M1.md'),
    content,
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /不能自行.*已验收/);
});

test('main Bash deploy commands and new milestones require the right gates', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, a } = twoRepoFixture();
  const deploy = hookStatus('main', 'repo-a', a, 'Bash', {
    command: "ssh leaf 'systemctl restart console'",
  });
  assert.equal(deploy.status, 2);
  assert.match(deploy.stderr, /运维变更命令/);

  const cfg = path.join(root, '.workflow/program.yaml');
  fs.appendFileSync(cfg, '\ngovernance:\n  require_intake: true\n');
  const plan = `# PLAN: repo-a

| M | 名称 |
|---|---|
| M1 | first |
| M2 | second |
`;
  const gated = hookStatus('main', 'repo-a', a, 'Write', {
    file_path: path.join(a, 'PLAN.md'),
    content: plan,
  });
  assert.equal(gated.status, 2);
  assert.match(gated.stderr, /require_intake/);

  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'docs/agent-questions.md'),
    '# Agent questions\n\n## Q-USER-001 [answered] to: USER\n- from: MAIN\n- date: 2026-12-04\n- blocking: yes\n- context: choose M2\n- answer: yes\n- resolution: agreed\n',
  );
  assert.equal(
    hookStatus('main', 'repo-a', a, 'Write', {
      file_path: path.join(a, 'PLAN.md'),
      content: plan,
    }).status,
    0,
  );
});

test('main cannot write while a blocking user question is open', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root } = twoRepoFixture();
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'docs/agent-questions.md'),
    '# Agent questions\n\n## Q-USER-001 [open] to: USER\n- from: MAIN\n- date: 2026-12-03\n- blocking: yes\n- context: choose a direction\n- answer:\n- resolution:\n',
  );
  const blocked = hookStatus('main', null, root, 'Write', {
    file_path: path.join(root, 'CLAUDE.md'),
    content: '# umbrella\n',
  });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /阻塞问题/);
  assert.equal(
    hookStatus('main', null, root, 'Read', { file_path: path.join(root, 'CLAUDE.md') }).status,
    0,
  );
});

test('main can write Markdown after whitelist or a write grant', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, a } = twoRepoFixture();
  const wf = new Workflow(root);
  const readme = path.join(a, 'README.md');
  assert.equal(
    hookStatus('main', 'repo-a', a, 'Write', { file_path: readme, content: '# r\n' }).status,
    2,
  );

  const wl = wf.requestMarkdown({
    kind: 'whitelist',
    paths: ['README.md'],
    whitelistAction: 'add',
    reason: 'main owns README',
    role: 'main',
  });
  wf.approveMarkdown(wl.id);
  assert.equal(
    hookStatus('main', 'repo-a', a, 'Write', { file_path: readme, content: '# r\n' }).status,
    0,
  );

  const changelog = path.join(a, 'CHANGELOG.md');
  assert.equal(
    hookStatus('main', 'repo-a', a, 'Write', { file_path: changelog, content: '# c\n' }).status,
    2,
  );
  const grant = wf.requestMarkdown({
    kind: 'write',
    repoId: 'repo-a',
    paths: ['CHANGELOG.md'],
    reason: 'one-off changelog edit',
    role: 'main',
  });
  wf.approveMarkdown(grant.id);
  assert.equal(
    hookStatus('main', 'repo-a', a, 'Write', { file_path: changelog, content: '# c\n' }).status,
    0,
  );
});

test('Markdown grants cannot be redirected through links', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, a } = twoRepoFixture();
  const wf = new Workflow(root);
  const symlink = path.join(a, 'notes.md');
  fs.symlinkSync(path.join(root, '.mcp.json'), symlink);
  const grant = wf.requestMarkdown({
    kind: 'write',
    repoId: 'repo-a',
    paths: ['notes.md'],
    reason: 'notes',
    role: 'main',
  });
  wf.approveMarkdown(grant.id);
  assert.equal(
    hookStatus('main', 'repo-a', a, 'Write', { file_path: symlink, content: '# hijack\n' }).status,
    2,
    'symlink target outside the repo is not covered by the grant',
  );

  const target = path.join(a, 'docs/agent-questions.md');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '# questions\n');
  const hard = path.join(a, 'notes2.md');
  fs.linkSync(target, hard);
  const grant2 = wf.requestMarkdown({
    kind: 'write',
    repoId: 'repo-a',
    paths: ['notes2.md'],
    reason: 'hardlink',
    role: 'main',
  });
  wf.approveMarkdown(grant2.id);
  assert.equal(
    hookStatus('main', 'repo-a', a, 'Write', { file_path: hard, content: '# hijack\n' }).status,
    2,
    'hardlinked protected file is refused',
  );
});

test('pretool validates PLAN/TODO format before writing', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { a } = twoRepoFixture();
  const validTodo = `# TODO-M1: first

> 状态：待实现

- **影响文件**：
  - \`src/lib.rs\`

## 验收标准

- [ ] 测试通过
`;
  assert.equal(
    hookStatus('plan', 'repo-a', a, 'Write', {
      file_path: path.join(a, 'TODO-M1.md'),
      content: validTodo,
    }).status,
    0,
  );
  const noAcceptance = validTodo.replace(/## 验收标准[\s\S]*$/, '');
  const badTodo = hookStatus('plan', 'repo-a', a, 'Write', {
    file_path: path.join(a, 'TODO-M1.md'),
    content: noAcceptance,
  });
  assert.equal(badTodo.status, 2);
  assert.match(badTodo.stderr, /验收标准/);

  assert.equal(
    hookStatus('plan', 'repo-a', a, 'Write', {
      file_path: path.join(a, 'PLAN.md'),
      content: '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n',
    }).status,
    0,
  );
  const badPlan = hookStatus('plan', 'repo-a', a, 'Write', {
    file_path: path.join(a, 'PLAN.md'),
    content: '# PLAN: repo-a\n\n### M-1 — bad\n',
  });
  assert.equal(badPlan.status, 2);
  assert.match(badPlan.stderr, /里程碑 id/);

  const redirect = hookStatus('plan', 'repo-a', a, 'Bash', {
    command: 'echo x > TODO-M1.md',
  });
  assert.equal(redirect.status, 2);
  assert.match(redirect.stderr, /Write\/Edit/);
});

test('pretool fails closed on invalid role, malformed config and malformed input', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { a } = twoRepoFixture();
  const invalidRole = hookStatus('PLAN', 'repo-a', a, 'Write', {
    file_path: path.join(a, 'src/lib.rs'),
  });
  assert.equal(invalidRole.status, 2);
  assert.match(invalidRole.stderr, /无效角色/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-badcfg-'));
  fs.mkdirSync(path.join(root, '.workflow'), { recursive: true });
  fs.writeFileSync(path.join(root, '.workflow/program.yaml'), 'program: [unclosed\n');
  assert.equal(
    hookStatus('todo', 'repo-a', root, 'Write', { file_path: path.join(root, 'x.ts') }).status,
    2,
  );

  try {
    execFileSync(process.execPath, [CLI, 'hook', 'pretool'], {
      input: 'not json',
      env: { ...process.env, WF_ROLE: 'todo', WF_REPO: 'repo-a' },
      encoding: 'utf8',
    });
    assert.fail('malformed hook input should fail closed');
  } catch (e) {
    assert.equal((e as { status?: number }).status, 2);
  }
});

test('pre-commit refuses to commit in a repo the role is not bound to', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { b } = twoRepoFixture();
  fs.writeFileSync(path.join(b, 'src/lib.rs'), 'fn f() { 1 }\n');
  git(b, ['add', '-A']);
  try {
    git(b, ['commit', '-qm', 'pwn'], { WF_ROLE: 'plan', WF_REPO: 'repo-a' });
    assert.fail('cross-repo pre-commit should have blocked');
  } catch (e) {
    const err = e as { status?: number; stderr?: string };
    assert.equal(err.status, 1);
    assert.match(String(err.stderr), /不能在 repo-b 提交/);
  }
});

test('init repairs stale MCP and hook CLI paths', { skip: !fs.existsSync(CLI) }, () => {
  const { root, a } = twoRepoFixture();
  const mcpFile = path.join(root, '.mcp.json');
  const settingsFile = path.join(a, '.claude/settings.json');
  const preCommit = path.join(a, '.git/hooks/pre-commit');
  const missing = '/definitely/missing/dist/cli.js';

  const mcp = JSON.parse(fs.readFileSync(mcpFile, 'utf8')) as {
    mcpServers: { workflow: { command: string; args: string[] } };
  };
  mcp.mcpServers.workflow.args = [missing, 'mcp', '--root', root];
  fs.writeFileSync(mcpFile, JSON.stringify(mcp, null, 2) + '\n');
  fs.writeFileSync(settingsFile, fs.readFileSync(settingsFile, 'utf8').replaceAll(CLI, missing));
  fs.writeFileSync(preCommit, fs.readFileSync(preCommit, 'utf8').replaceAll(CLI, missing));

  execFileSync(
    process.execPath,
    [CLI, 'init', '--root', root, '--repo', 'repo-a', '--repo', 'repo-b', '--install-hooks'],
    { encoding: 'utf8' },
  );

  assert.ok(!fs.readFileSync(mcpFile, 'utf8').includes(missing));
  assert.ok(!fs.readFileSync(settingsFile, 'utf8').includes(missing));
  assert.ok(!fs.readFileSync(preCommit, 'utf8').includes(missing));
  const repaired = JSON.parse(fs.readFileSync(mcpFile, 'utf8')) as {
    mcpServers: { workflow: { args: string[] } };
  };
  assert.ok(repaired.mcpServers.workflow.args[0].endsWith('cli.js'));
  assert.ok(fs.existsSync(repaired.mcpServers.workflow.args[0]));
});

test('pretool reads the per-session lease instead of a global role file', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, a, b } = twoRepoFixture();
  const env = { ...process.env } as Record<string, string>;
  delete env.WF_ROLE;
  delete env.WF_REPO;
  delete env.WF_SESSION;
  delete env.CLAUDE_CODE_SESSION_ID;
  execFileSync(
    process.execPath,
    [CLI, 'role', 'plan', '--repo', 'repo-a', '--root', root, '--session', 'sess-hook'],
    { cwd: a, env, encoding: 'utf8' },
  );

  assert.equal(
    hookStatus(null, null, a, 'Write', { file_path: path.join(a, 'PLAN.md') }, 'sess-hook').status,
    0,
  );
  assert.equal(
    hookStatus(null, null, a, 'Write', { file_path: path.join(b, 'PLAN.md') }, 'sess-hook').status,
    2,
  );
  // A different session has no lease: no role is declared.
  assert.equal(
    hookStatus(null, null, a, 'Write', { file_path: path.join(b, 'PLAN.md') }, 'sess-other').status,
    0,
  );
  assert.equal(fs.existsSync(path.join(root, '.workflow/runtime/role.json')), false);
});

test('WF_ALLOW_PATHS exempts only the named paths', { skip: !fs.existsSync(CLI) }, () => {
  const { a } = twoRepoFixture();
  fs.writeFileSync(path.join(a, 'src/extra.rs'), 'fn g() {}\n');
  git(a, ['add', 'src/extra.rs']);
  git(a, ['commit', '-qm', 'feat: allowed'], {
    WF_ROLE: 'todo',
    WF_REPO: 'repo-a',
    WF_ALLOW_PATHS: 'src/extra.rs',
    WF_ALLOW_REASON: 'reviewed manually',
  });

  fs.writeFileSync(path.join(a, 'src/extra2.rs'), 'fn h() {}\n');
  git(a, ['add', 'src/extra2.rs']);
  try {
    git(a, ['commit', '-qm', 'feat: blocked'], { WF_ROLE: 'todo', WF_REPO: 'repo-a' });
    assert.fail('a different out-of-scope file should still be blocked');
  } catch (e) {
    const err = e as { status?: number; stderr?: string };
    assert.equal(err.status, 1);
    assert.match(String(err.stderr), /影响文件/);
    assert.match(String(err.stderr), /mpt-workflow commit/);
  }
});

test('docs layout: hooks validate docs/PLAN.md and docs/TODO-Mn.md', {
  skip: !fs.existsSync(CLI),
}, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-hook-docs-'));
  const abs = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(abs, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(abs, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(abs, 'docs', 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n',
  );
  fs.writeFileSync(
    path.join(abs, 'docs', 'TODO-M1.md'),
    '# TODO-M1: first\n\n> 状态：待实现\n\n- **影响文件**：\n  - `src/lib.rs`\n\n## 验收标准\n\n- [ ] 测试通过\n',
  );
  fs.writeFileSync(path.join(abs, 'src', 'lib.rs'), 'fn f() {}\n');
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 't@example.com'],
    ['config', 'user.name', 't'],
    ['add', '-A'],
    ['commit', '-qm', 'init'],
  ]) {
    git(abs, args);
  }
  execFileSync(
    process.execPath,
    [CLI, 'init', '--root', root, '--repo', 'repo-a', '--install-hooks'],
    {
      encoding: 'utf8',
    },
  );
  const cfg = loadConfig(root);
  assert.ok(cfg);
  cfg.doc_layout = 'docs';
  saveConfig(root, cfg);

  const validTodo = fs.readFileSync(path.join(abs, 'docs', 'TODO-M1.md'), 'utf8');
  assert.equal(
    hookStatus('plan', 'repo-a', abs, 'Write', {
      file_path: path.join(abs, 'docs', 'TODO-M1.md'),
      content: validTodo,
    }).status,
    0,
  );
  assert.equal(
    hookStatus('todo', 'repo-a', abs, 'Write', {
      file_path: path.join(abs, 'docs', 'PLAN.md'),
      content: '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n',
    }).status,
    2,
  );
  assert.equal(
    hookStatus('plan', 'repo-a', abs, 'Write', {
      file_path: path.join(abs, 'docs', 'questions', 'Q-repo-a-1.md'),
      content: '## Q-repo-a-1 [open] to: PLAN\n',
    }).status,
    2,
  );
  const redirect = hookStatus('plan', 'repo-a', abs, 'Bash', {
    command: 'echo x > docs/TODO-M1.md',
  });
  assert.equal(redirect.status, 2);
  assert.match(redirect.stderr, /Write\/Edit/);
});

test('agent Bash cannot run init or migrate', { skip: !fs.existsSync(CLI) }, () => {
  const { abs } = fixture();
  for (const command of [
    'mpt-workflow migrate --docs --apply',
    'mpt-workflow --root . migrate --docs --apply',
    'mpt-workflow --root . approve ap-x',
    'mpt-workflow init --root . --install-hooks',
    'mpt-workflow \\\n migrate --docs --apply',
    'mpt-workflow --root . \\\n migrate --docs --apply',
  ]) {
    const r = hookStatus('todo', 'repo-a', abs, 'Bash', { command });
    assert.equal(r.status, 2, command);
    assert.match(r.stderr, /用户操作/);
  }
  const gitContinuation = hookStatus('todo', 'repo-a', abs, 'Bash', {
    command: 'git \\\n commit -m x',
  });
  assert.equal(gitContinuation.status, 2);
});

test('plan can edit an accepted TODO whose checkboxes are ticked', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { abs } = fixture();
  const content = `# TODO-M1: first

> 状态：已验收

- **影响文件**：
  - \`src/lib.rs\`

- **回归命令**：\`true\`

## 验收标准

- [x] build passes
- [x] tests pass
`;
  const r = hookStatus('plan', 'repo-a', abs, 'Write', {
    file_path: path.join(abs, 'TODO-M1.md'),
    content,
  });
  assert.equal(r.status, 0, r.stderr);
});

test('pre-commit resolves the role lease from Orca terminal env (no Claude session id)', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, abs } = fixture();
  const previous: Record<string, string | undefined> = {};
  const setEnv = (vars: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vars)) {
      previous[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    setEnv({
      WF_ROLE: undefined,
      WF_REPO: undefined,
      WF_SESSION: undefined,
      CLAUDE_CODE_SESSION_ID: undefined,
      MPT_NO_ORCA: '',
      ORCA_TERMINAL_HANDLE: 'term_codex_main',
      ORCA_AGENT_PANE: undefined,
      ORCA_PANE_KEY: undefined,
    });
    setRoleLease(root, { role: 'todo', repo: 'repo-a' });
    fs.writeFileSync(path.join(abs, 'src/extra.rs'), 'fn g() {}\n');
    git(abs, ['add', '-A']);
    const env = { ...process.env } as Record<string, string>;
    try {
      execFileSync('git', ['commit', '-qm', 'feat: extra'], {
        cwd: abs,
        encoding: 'utf8',
        env,
      });
      assert.fail(
        'pre-commit should have blocked the out-of-scope file via the Orca session lease',
      );
    } catch (e) {
      const err = e as { status?: number; stderr?: string };
      assert.equal(err.status, 1);
      assert.match(String(err.stderr), /影响文件/);
    }
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('ops run identity with milestone and no lane worktree is valid in hooks', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, abs } = fixture();
  setRoleLease(root, { role: 'ops', repo: 'repo-a', lane: 'M1' }, 'sess-ops-run');
  const res = hookStatus(
    null,
    null,
    abs,
    'Write',
    { file_path: path.join(abs, 'src/lib.rs'), content: 'fn f() {}\n' },
    'sess-ops-run',
  );
  assert.equal(res.status, 0, res.stderr);
});
