import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { init } from '../src/core/init.js';
import { Workflow } from '../src/core/workflow.js';
import { buildTools, invokeTool } from '../src/mcp/server.js';

const CLI = path.resolve(process.cwd(), 'dist/cli.js');

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-mcp-'));
  const abs = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(abs, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(abs, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(abs, 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n',
  );
  fs.writeFileSync(
    path.join(abs, 'TODO-M1.md'),
    `# TODO-M1: first

> 状态：待实现　受验 SHA：实现完成后回填

## 0. 边界

- **影响文件**：
  - \`src/lib.rs\`

## 3. 验收标准（可执行）

- [ ] echo 通过
`,
  );
  fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() {}\n');
  git(abs, ['init', '-q']);
  git(abs, ['config', 'user.email', 't@example.com']);
  git(abs, ['config', 'user.name', 't']);
  git(abs, ['add', '-A']);
  git(abs, ['commit', '-qm', 'init']);
  init({ root, program: 'mcp-test', repos: ['repo-a'], adopt: true });
  const wf = new Workflow(root);
  return { root, abs, wf };
}

type Caller = (
  name: string,
  args?: Record<string, unknown>,
) => Promise<{
  text: string;
  isError: boolean;
}>;

function caller(wf: Workflow, role: 'main' | 'plan' | 'todo' | 'user'): Caller {
  const tools = buildTools({ root: wf.root });
  const ctx = { wf, role, repo: 'repo-a' };
  return async (name, args = {}) => {
    const out = await invokeTool(tools, name, args, ctx);
    if (typeof out === 'string') return { text: out, isError: false };
    return { text: out.content.map((c) => c.text).join('\n'), isError: out.isError };
  };
}

test('message tools through the MCP layer', async () => {
  const { wf } = fixture();
  const todo = caller(wf, 'todo');
  const plan = caller(wf, 'plan');
  const main = caller(wf, 'main');

  // only alert is a valid message kind
  const denied = await todo('send_message', { to: 'main', kind: 'question', subject: 'x' });
  assert.equal(denied.isError, true);

  // todo -> plan alert works
  const sent = await todo('send_message', {
    to: 'plan',
    kind: 'alert',
    subject: 'please review',
  });
  assert.ok(!sent.isError, sent.text);

  const inbox = await plan('inbox', {});
  assert.match(inbox.text, /please review/);
  const id = /(msg-\d{8}-\d{6}-[a-z0-9]{4})/.exec(inbox.text)?.[1];
  assert.ok(id, 'message id parsed');

  const ack = await plan('ack_message', { id, note: 'done' });
  assert.ok(!ack.isError, ack.text);
  assert.match(ack.text, /已 ack/);

  // wait_message returns immediately when something is unread
  await todo('send_message', { to: 'plan', kind: 'alert', subject: 'second' });
  const waited = await plan('wait_message', { timeout_ms: 1500 });
  assert.match(waited.text, /收到消息/);

  // broadcast is main-only
  const b1 = await todo('broadcast', { subject: 'nope' });
  assert.equal(b1.isError, true);
  wf.cfg.repos.push({ id: 'ops', path: 'ops' });
  const b2 = await main('broadcast', { subject: 'all hands' });
  assert.ok(!b2.isError, b2.text);
  assert.match(b2.text, /已广播/);
  assert.ok(
    wf.msgs
      .forActor({ role: 'ops', repo: 'ops' }, { includeAcked: true })
      .some((m) => m.subject === 'all hands'),
    'ops repo receives the broadcast',
  );
  assert.equal(
    wf.msgs
      .list()
      .some((m) => m.to.repo === 'ops' && m.to.role !== 'ops' && m.subject === 'all hands'),
    false,
    'no plan@ops / todo@ops orphans',
  );
});

test('escalate requires the caller to be the recipient', async () => {
  const { wf } = fixture();
  const plan = caller(wf, 'plan');
  const toMain = wf.msgs.send({
    from: { role: 'plan', repo: 'repo-a' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'for main only',
  }).message;
  const denied = await plan('escalate', { id: toMain.id, reason: 'peek' });
  assert.equal(denied.isError, true);
  assert.match(denied.text, /只能升级/);

  const toPlan = wf.msgs.send({
    from: { role: 'todo', repo: 'repo-a' },
    to: { role: 'plan', repo: 'repo-a' },
    kind: 'alert',
    subject: 'for plan',
  }).message;
  const allowed = await plan('escalate', { id: toPlan.id, reason: 'urgent' });
  assert.ok(!allowed.isError, allowed.text);
  assert.match(allowed.text, /→ main/);
});

test('main can approve commit and ops requests', async () => {
  const { abs, wf } = fixture();
  const main = caller(wf, 'main');
  fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() { 2 }\n');
  const commit = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat: main-approved',
    role: 'todo',
  });
  const approved = await main('approve_commit', { approval: commit.approval.id });
  assert.ok(!approved.isError, approved.text);
  assert.equal(wf.approvals().find((a) => a.id === commit.approval.id)?.approved_by, 'main');

  const op = wf.requestOps({
    repoId: 'repo-a',
    target: 'staging',
    command: 'echo main-ops-approve',
    reason: 'main approval test',
    role: 'todo',
  });
  const opsOk = await main('ops_approve', { approval: op.id });
  assert.ok(!opsOk.isError, opsOk.text);
  assert.equal(wf.opsApprovals().find((a) => a.id === op.id)?.approved_by, 'main');
});

test('a blocking message blocks the recipient through the tool layer', async () => {
  const { wf } = fixture();
  const plan = caller(wf, 'plan');
  const todo = caller(wf, 'todo');

  const sent = await plan('send_message', {
    to: 'todo',
    kind: 'alert',
    subject: 'stop and read this',
    blocking: true,
  });
  assert.ok(!sent.isError, sent.text);

  const blocked = await todo('milestone_claim', { milestone: 'M1' });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /blocking 告警/);

  const id = /(msg-\d{8}-\d{6}-[a-z0-9]{4})/.exec(sent.text)?.[1];
  await todo('ack_message', { id });
  const ok = await todo('milestone_claim', { milestone: 'M1' });
  assert.ok(!ok.isError, ok.text);
});

test('status defaults to active milestones and full expands history', async () => {
  const { wf, abs } = fixture();
  fs.writeFileSync(
    path.join(abs, 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n| M2 | second |\n',
  );
  const todo1 = fs.readFileSync(path.join(abs, 'TODO-M1.md'), 'utf8').replace('待实现', '已验收');
  fs.writeFileSync(path.join(abs, 'TODO-M1.md'), todo1);
  fs.writeFileSync(
    path.join(abs, 'TODO-M2.md'),
    `# TODO-M2: second

> 状态：实现中

- **影响文件**：
  - \`src/lib.rs\`

## 验收标准

- [ ] ok
`,
  );

  const plan = caller(wf, 'plan');
  const summary = await plan('status');
  assert.match(summary.text, /M2\s+implementing/);
  assert.doesNotMatch(summary.text, /M1\s+accepted/);
  assert.match(summary.text, /1 个已验收\/已提交/);

  const full = await plan('status', { full: true });
  assert.match(full.text, /M1\s+accepted/);
  assert.match(full.text, /M2\s+implementing/);
});

test('full lifecycle through the MCP tool layer', async () => {
  const { root, abs, wf } = fixture();
  const plan = caller(wf, 'plan');
  const todo = caller(wf, 'todo');

  // role gating
  const badClaim = await plan('milestone_claim', { milestone: 'M1' });
  assert.equal(badClaim.isError, true);
  assert.match(badClaim.text, /不能调用 milestone_claim/);

  const st = await plan('status');
  assert.match(st.text, /todo_ready/);
  const next = await plan('next');
  assert.match(next.text, /todo/);

  // plan asks main; blocking question is visible
  const asked = await plan('ask', {
    to: 'main',
    context: '需要用哪个版本？',
    options: ['A: v1', 'B: v2'],
    blocking: true,
  });
  assert.match(asked.text, /Q-repo-a-001/);
  const qid = /Q-[A-Za-z0-9-]+/.exec(asked.text)?.[0];
  assert.ok(qid, asked.text);
  const qs = await plan('questions', {});
  assert.match(qs.text, new RegExp(qid));
  assert.match(qs.text, /blocking/);

  // main answers and the asker closes
  const main = caller(wf, 'main');
  const ans = await main('answer', { id: qid, answer: '用 A', resolution: 'PLAN §3' });
  assert.ok(!ans.isError, ans.text);
  const closed = await plan('close', { id: qid });
  assert.ok(!closed.isError, closed.text);
  assert.equal(wf.findQuestion(qid)?.status, 'closed');

  // todo: claim -> evidence -> complete
  const claim = await todo('milestone_claim', { milestone: 'M1' });
  assert.ok(!claim.isError, claim.text);
  assert.match(claim.text, /implementing/);

  const badAccept = await todo('milestone_accept', { milestone: 'M1' });
  assert.equal(badAccept.isError, true);

  // complete without evidence must fail
  const early = await todo('milestone_complete', { milestone: 'M1' });
  assert.equal(early.isError, true);
  assert.match(early.text, /没有任何证据/);

  const ev = await todo('evidence_run', {
    milestone: 'M1',
    command: 'echo hello-from-evidence',
  });
  assert.ok(!ev.isError, ev.text);
  assert.match(ev.text, /exit=0/);

  const done = await todo('milestone_complete', { milestone: 'M1' });
  assert.match(done.text, /review/);

  // plan accepts
  const acc = await plan('milestone_accept', { milestone: 'M1', note: 'ok' });
  assert.ok(!acc.isError, acc.text);
  assert.match(acc.text, /已验收/);
  assert.equal(wf.milestone('repo-a', 'M1').status, 'accepted');

  // commit: request -> user approval (out of band) -> commit
  fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() { 1 }\n');
  const req = await plan('commit_request', { message: 'feat(M1): first' });
  assert.ok(!req.isError, req.text);
  const id = /审批已创建:\s*(\S+)/.exec(req.text)?.[1];
  assert.ok(id, 'approval id parsed');

  const before = await plan('commit', { approval: id });
  assert.equal(before.isError, true);
  assert.match(before.text, /尚未由用户批准/);

  execFileSync(process.execPath, [CLI, 'approve', id, '--root', root], { encoding: 'utf8' });

  const committed = await plan('commit', { approval: id });
  assert.ok(!committed.isError, committed.text);
  assert.match(committed.text, /已提交/);

  const log = git(abs, ['log', '--oneline', '-1']);
  assert.match(log, /feat\(M1\): first/);

  const again = await plan('commit', { approval: id });
  assert.equal(again.isError, true);
});

test('todo agent is blocked by an open blocking question', async () => {
  const { abs, wf } = fixture();
  fs.appendFileSync(
    path.join(abs, 'docs/agent-questions.md'),
    `\n## Q-009 [open] to: PLAN\n- from: TODO\n- date: 2026-11-24\n- blocking: yes\n- context: stop\n- answer:\n- resolution:\n`,
  );
  assert.equal(wf.programStatus().blockingQuestions.length, 1);

  const input = JSON.stringify({
    cwd: abs,
    tool_name: 'Bash',
    tool_input: { command: 'cargo build' },
  });
  try {
    execFileSync(process.execPath, [CLI, 'hook', 'pretool'], {
      input,
      cwd: abs,
      env: { ...process.env, WF_ROLE: 'todo', WF_REPO: 'repo-a' },
      encoding: 'utf8',
    });
    assert.fail('hook should have blocked');
  } catch (e) {
    const err = e as { status?: number; stderr?: string };
    assert.equal(err.status, 2);
    assert.match(String(err.stderr), /阻塞问题未回答/);
  }
});

test('pretool hook blocks plan writing source and todo writing PLAN', async () => {
  const { abs } = fixture();
  const run = (role: string, tool: string, input: Record<string, unknown>) => {
    try {
      execFileSync(process.execPath, [CLI, 'hook', 'pretool'], {
        input: JSON.stringify({ cwd: abs, tool_name: tool, tool_input: input }),
        cwd: abs,
        env: { ...process.env, WF_ROLE: role, WF_REPO: 'repo-a' },
        encoding: 'utf8',
      });
      return 0;
    } catch (e) {
      return (e as { status: number }).status;
    }
  };

  assert.equal(run('plan', 'Write', { file_path: path.join(abs, 'src/lib.rs') }), 2);
  assert.equal(run('plan', 'Write', { file_path: path.join(abs, 'PLAN.md') }), 0);
  assert.equal(run('todo', 'Write', { file_path: path.join(abs, 'PLAN.md') }), 2);
  assert.equal(run('todo', 'Write', { file_path: path.join(abs, 'src/lib.rs') }), 0);
  assert.equal(run('todo', 'Bash', { command: 'git push origin main' }), 2);
});

function twoRepoFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-mcp2-'));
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
      `# TODO-M1: first\n\n> 状态：待实现\n\n- **影响文件**：\n  - \`src/lib.rs\`\n`,
    );
    fs.writeFileSync(path.join(abs, 'src/lib.rs'), 'fn f() {}\n');
    git(abs, ['init', '-q']);
    git(abs, ['config', 'user.email', 't@example.com']);
    git(abs, ['config', 'user.name', 't']);
    git(abs, ['add', '-A']);
    git(abs, ['commit', '-qm', 'init']);
  }
  init({ root, program: 'mcp-two', repos: ['repo-a', 'repo-b'], adopt: true });
  return { root, wf: new Workflow(root) };
}

test('a repo-bound agent cannot drive another repo through MCP', async () => {
  const { wf } = twoRepoFixture();
  const todo = caller(wf, 'todo');
  const plan = caller(wf, 'plan');

  const claim = await todo('milestone_claim', { milestone: 'M1', repo: 'repo-b' });
  assert.equal(claim.isError, true);
  assert.match(claim.text, /不能操作其他仓库/);

  const commit = await todo('commit_request', { message: 'x', repo: 'repo-b' });
  assert.equal(commit.isError, true);
  assert.match(commit.text, /不能操作其他仓库/);

  const accept = await plan('milestone_accept', { milestone: 'M1', repo: 'repo-b' });
  assert.equal(accept.isError, true);
  assert.match(accept.text, /不能操作其他仓库/);

  const ask = await todo('ask', { to: 'main', context: 'x', repo: 'repo-b' });
  assert.equal(ask.isError, true);
  assert.match(ask.text, /不能向 repo-b 提问/);
});

test('bootstrap accepts a classic worktree milestone without a lane', async () => {
  const { wf } = fixture();
  const res = wf.orcaAgents.reserve({ role: 'todo', repo: 'repo-a', milestone: 'M1' });
  const tools = buildTools({ root: wf.root });
  const out = await invokeTool(
    tools,
    'bootstrap',
    { role: 'todo', repo: 'repo-a', milestone: 'M1', reservation: res.id },
    { wf, role: 'user', repo: 'repo-a' },
  );
  const text = typeof out === 'string' ? out : out.content.map((c) => c.text).join('\n');
  assert.equal(typeof out === 'string' ? false : out.isError, false, text);
  assert.match(text, /bootstrap|角色|todo/);
});

test('bootstrap accepts a plan milestone as reservation context', async () => {
  const { wf } = fixture();
  const res = wf.orcaAgents.reserve({ role: 'plan', repo: 'repo-a', milestone: 'M1' });
  const tools = buildTools({ root: wf.root });
  const out = await invokeTool(
    tools,
    'bootstrap',
    { role: 'plan', repo: 'repo-a', milestone: 'M1', reservation: res.id },
    { wf, role: 'user', repo: 'repo-a' },
  );
  const text = typeof out === 'string' ? out : out.content.map((c) => c.text).join('\n');
  assert.equal(typeof out === 'string' ? false : out.isError, false, text);
});

test('bootstrap still refuses an inferred lane that is not registered', async () => {
  const { wf } = fixture();
  const tools = buildTools({ root: wf.root });
  const out = await invokeTool(
    tools,
    'bootstrap',
    { role: 'todo', repo: 'repo-a' },
    { wf, role: 'user', repo: 'repo-a', lane: 'M9' },
  );
  const text = typeof out === 'string' ? out : out.content.map((c) => c.text).join('\n');
  assert.equal(typeof out === 'string' ? false : out.isError, true);
  assert.match(text, /未注册/);
});
