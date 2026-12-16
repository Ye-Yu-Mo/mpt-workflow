import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig, saveConfig } from '../src/core/config.js';
import { init } from '../src/core/init.js';
import { actorKey, canAsk, canSend } from '../src/core/messages.js';
import { Workflow } from '../src/core/workflow.js';

const CLI = path.resolve(process.cwd(), 'dist/cli.js');

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-msg-'));
  const abs = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(abs, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(abs, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(abs, 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n',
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
  init({ root, program: 'msg-test', repos: ['repo-a'], adopt: true });
  return { root, abs, wf: new Workflow(root) };
}

/* --------------------------------- ACL ---------------------------------- */

test('message ACL matches the alert-only role matrix', () => {
  const plan = { role: 'plan' as const, repo: 'a' };
  const todo = { role: 'todo' as const, repo: 'a' };
  const otherTodo = { role: 'todo' as const, repo: 'b' };

  assert.equal(canSend(plan, { role: 'main' }, 'alert').ok, true);
  assert.equal(canSend(plan, todo, 'alert').ok, true);
  assert.equal(canSend(plan, otherTodo, 'alert').ok, false);
  assert.equal(canSend(plan, { role: 'user' }, 'alert').ok, false);
  assert.equal(canSend(plan, { role: 'main' }, 'event').ok, false);

  assert.equal(canSend(todo, plan, 'alert').ok, true);
  assert.equal(canSend(todo, { role: 'main' }, 'alert').ok, true);
  assert.equal(canSend(todo, plan, 'question').ok, false);

  assert.equal(canSend({ role: 'main' }, otherTodo, 'alert').ok, true);
  assert.equal(canSend({ role: 'user' }, todo, 'alert').ok, true);
  assert.equal(canSend({ role: 'user' }, { role: 'main' }, 'alert').ok, true);
  assert.equal(canSend({ role: 'system' }, { role: 'main' }, 'alert').ok, true);
  assert.equal(canSend({ role: 'system' }, { role: 'user' }, 'alert').ok, false);
});

test('strict hierarchy keeps todo/test behind plan', () => {
  const strict = { strict: true };
  const plan = { role: 'plan' as const, repo: 'a' };
  const todo = { role: 'todo' as const, repo: 'a' };
  const test = { role: 'test' as const, repo: 'a' };

  assert.equal(canSend(todo, plan, 'alert', strict).ok, true);
  assert.equal(canSend(test, plan, 'alert', strict).ok, true);
  assert.equal(canSend(todo, { role: 'main' }, 'alert', strict).ok, false);
  assert.equal(canSend(test, { role: 'main' }, 'alert', strict).ok, false);
  assert.equal(canSend(todo, { role: 'main' }, 'alert', { ...strict, blocking: true }).ok, true);
  assert.equal(
    canSend(todo, { role: 'main' }, 'alert', { ...strict, refs: { incident: 'INC-1' } }).ok,
    true,
  );
  assert.equal(canSend(todo, { role: 'todo', repo: 'b' }, 'alert', strict).ok, false);

  assert.equal(canSend(plan, { role: 'main' }, 'alert', strict).ok, true);
  assert.equal(canSend(plan, todo, 'alert', strict).ok, true);
  assert.equal(canSend(plan, { role: 'todo', repo: 'b' }, 'alert', strict).ok, false);
  assert.equal(canSend({ role: 'main' }, todo, 'alert', strict).ok, true);

  assert.equal(canAsk(todo, { role: 'main' }, strict).ok, false);
  assert.equal(canAsk(todo, plan, strict).ok, true);
  assert.equal(canAsk(plan, { role: 'main' }, strict).ok, true);
  assert.equal(canAsk({ role: 'main' }, todo, strict).ok, true);
});

test('Workflow makes strict the default when Orca is enabled', () => {
  const { root } = fixture();
  const savedNoOrca = process.env.MPT_NO_ORCA;
  const savedHandle = process.env.ORCA_TERMINAL_HANDLE;
  delete process.env.MPT_NO_ORCA;
  process.env.ORCA_TERMINAL_HANDLE = 'term_test';
  try {
    const wf = new Workflow(root);
    assert.equal(wf.hierarchyMode(), 'strict');
    assert.equal(wf.msgs.strict, true);
    assert.throws(
      () =>
        wf.msgs.send({
          from: { role: 'todo', repo: 'repo-a' },
          to: { role: 'main' },
          kind: 'alert',
          subject: 'status',
        }),
      /ACL/,
    );
    assert.doesNotThrow(() =>
      wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a' },
        to: { role: 'plan', repo: 'repo-a' },
        kind: 'alert',
        subject: 'status',
      }),
    );
  } finally {
    if (savedNoOrca === undefined) delete process.env.MPT_NO_ORCA;
    else process.env.MPT_NO_ORCA = savedNoOrca;
    if (savedHandle === undefined) delete process.env.ORCA_TERMINAL_HANDLE;
    else process.env.ORCA_TERMINAL_HANDLE = savedHandle;
  }
});

test('Workflow honors the explicit legacy hierarchy opt-out', () => {
  const { root } = fixture();
  const savedNoOrca = process.env.MPT_NO_ORCA;
  const savedHandle = process.env.ORCA_TERMINAL_HANDLE;
  delete process.env.MPT_NO_ORCA;
  process.env.ORCA_TERMINAL_HANDLE = 'term_test';
  try {
    const cfg = loadConfig(root)!;
    cfg.orca = { enabled: true, hierarchy: 'legacy' };
    saveConfig(root, cfg);
    const wf = new Workflow(root);
    assert.equal(wf.hierarchyMode(), 'legacy');
    assert.equal(wf.msgs.strict, false);
  } finally {
    if (savedNoOrca === undefined) delete process.env.MPT_NO_ORCA;
    else process.env.MPT_NO_ORCA = savedNoOrca;
    if (savedHandle === undefined) delete process.env.ORCA_TERMINAL_HANDLE;
    else process.env.ORCA_TERMINAL_HANDLE = savedHandle;
  }
});

test('send enforces alert-only, ACL and body size', () => {
  const { wf } = fixture();
  assert.throws(
    () =>
      wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a' },
        to: { role: 'main' },
        kind: 'question',
        subject: 'x',
      }),
    /只允许 alert/,
  );
  assert.throws(
    () =>
      wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a' },
        to: { role: 'plan', repo: 'repo-a' },
        kind: 'alert',
        subject: 'x',
        body: 'a'.repeat(33 * 1024),
      }),
    /32KB/,
  );
  assert.throws(
    () =>
      wf.msgs.send({
        from: { role: 'plan', repo: 'repo-a' },
        to: { role: 'user' },
        kind: 'alert',
        subject: 'x',
      }),
    /用户不接收消息/,
  );
});

/* ------------------------------ delivery -------------------------------- */

test('offline delivery: queued -> unread on next bootstrap, then acked', () => {
  const { wf } = fixture();
  const main = { role: 'main' as const };

  // main has no presence -> message is queued
  const { message } = wf.msgs.send({
    from: { role: 'plan', repo: 'repo-a' },
    to: main,
    kind: 'alert',
    subject: 'M1 accepted',
  });
  assert.equal(message.status, 'queued');

  // a fresh Workflow instance reads the same state (server restart)
  const wf2 = new Workflow(wf.root);
  assert.equal(wf2.msgs.get(message.id)?.status, 'queued');

  // main comes online
  wf2.msgs.ping(main);
  wf2.msgs.promoteQueued(main);
  assert.equal(wf2.msgs.get(message.id)?.status, 'unread');
  assert.equal(wf2.msgs.unreadCount(main), 1);

  wf2.msgs.ack(message.id, 'seen');
  assert.equal(wf2.msgs.unreadCount(main), 0);
  assert.equal(wf2.msgs.get(message.id)?.status, 'acked');
  assert.equal(wf2.msgs.get(message.id)?.ack_note, 'seen');
  assert.ok(wf2.msgs.get(message.id)?.read_at, 'ack implies read');
});

test('a sent message can be canceled by the user or sender', () => {
  const { wf } = fixture();
  const plan = { role: 'plan' as const, repo: 'repo-a' };
  const { message } = wf.msgs.send({
    from: { role: 'main' },
    to: plan,
    kind: 'alert',
    subject: 'cancel me',
    blocking: true,
  });
  assert.ok(wf.msgs.blockingFor(plan).some((m) => m.id === message.id));
  assert.throws(
    () => wf.msgs.cancel(message.id, { role: 'todo', repo: 'repo-a' }),
    /只有发送方或用户/,
  );
  const canceled = wf.msgs.cancel(message.id, { role: 'user' }, 'not needed');
  assert.equal(canceled?.status, 'canceled');
  assert.ok(!wf.msgs.forActor(plan).some((m) => m.id === message.id));
  assert.ok(!wf.msgs.blockingFor(plan).some((m) => m.id === message.id));
  assert.throws(() => wf.msgs.ack(message.id), /已取消/);

  const expiredByTtl = wf.msgs.send({
    from: { role: 'plan', repo: 'repo-a' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'cancel before ttl',
    blocking: true,
    expires_at: new Date(0).toISOString(),
  }).message;
  wf.msgs.cancel(expiredByTtl.id, { role: 'user' });
  wf.msgs.expireDue();
  assert.equal(wf.msgs.get(expiredByTtl.id)?.status, 'canceled');

  const second = wf.msgs.send({
    from: { role: 'plan', repo: 'repo-a' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'acked',
  }).message;
  wf.msgs.ack(second.id);
  assert.throws(() => wf.msgs.cancel(second.id, { role: 'user' }), /已 ack/);
});

test('idempotency key produces one message', () => {
  const { wf } = fixture();
  const a = wf.msgs.send({
    from: { role: 'plan', repo: 'repo-a' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'same',
    idempotency_key: 'k-1',
  });
  const b = wf.msgs.send({
    from: { role: 'plan', repo: 'repo-a' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'same',
    idempotency_key: 'k-1',
  });
  assert.equal(a.message.id, b.message.id);
  assert.equal(b.duplicate, true);
  assert.equal(wf.msgs.list().length, 1);
});

/* ------------------------------- blocking ------------------------------- */

test('message list cache sees other processes and local transitions', () => {
  const { root, wf } = fixture();
  const first = wf.msgs.send({
    from: { role: 'system' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'first',
  }).message;
  assert.ok(wf.msgs.list().some((m) => m.id === first.id));

  // Another Workflow instance writes the same directory.
  const other = new Workflow(root);
  const second = other.msgs.send({
    from: { role: 'system' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'second',
  }).message;
  assert.ok(
    wf.msgs.list().some((m) => m.id === second.id),
    'cache sees another writer',
  );

  wf.msgs.ack(first.id, 'done');
  assert.equal(wf.msgs.list().find((m) => m.id === first.id)?.status, 'acked');
});

test('blocking message gates milestone transitions until acked', () => {
  const { wf } = fixture();
  const plan = { role: 'plan' as const, repo: 'repo-a' };
  const todo = { role: 'todo' as const, repo: 'repo-a' };

  const { message } = wf.msgs.send({
    from: todo,
    to: plan,
    kind: 'alert',
    subject: 'which API?',
    blocking: true,
  });

  assert.throws(() => wf.claim('repo-a', 'M1', 'plan'), /blocking 告警/);

  wf.msgs.ack(message.id);
  const claimed = wf.claim('repo-a', 'M1', 'plan');
  assert.equal(claimed.status, 'implementing');
});

test('non-blocking alerts expire after the default TTL, including legacy files', () => {
  const { root, wf } = fixture();
  const sent = wf.msgs.send({
    from: { role: 'plan', repo: 'repo-a' },
    to: { role: 'main' },
    kind: 'alert',
    subject: 'routine progress',
  }).message;
  assert.ok(sent.expires_at, 'new non-blocking alerts get a TTL');

  const oldId = 'msg-legacy-old-alert';
  const oldPath = path.join(root, '.workflow/runtime/messages', `${oldId}.json`);
  fs.writeFileSync(
    oldPath,
    JSON.stringify({
      ...sent,
      id: oldId,
      status: 'unread',
      expires_at: undefined,
      created_at: new Date(Date.now() - 8 * 86_400_000).toISOString(),
    }),
  );
  const fresh = new Workflow(root);
  const expired = fresh.msgs.expireDue();
  assert.ok(expired.some((m) => m.id === oldId));
  assert.equal(fresh.msgs.get(oldId)?.status, 'expired');
  assert.ok(
    ['queued', 'unread'].includes(fresh.msgs.get(sent.id)?.status || ''),
    'fresh alert stays active',
  );
});

test('expired blocking message escalates to main', () => {
  const { wf } = fixture();
  const { message } = wf.msgs.send({
    from: { role: 'todo', repo: 'repo-a' },
    to: { role: 'plan', repo: 'repo-a' },
    kind: 'alert',
    subject: 'stale',
    blocking: true,
    expires_at: new Date(Date.now() - 1000).toISOString(),
  });
  wf.programStatus(); // triggers expireDue
  assert.equal(wf.msgs.get(message.id)?.status, 'expired');
  const escalated = wf.msgs.forActor({ role: 'main' }, { limit: 10 });
  assert.ok(escalated.some((m) => m.kind === 'alert' && m.refs.message_id === message.id));
});

/* --------------------------- automatic events --------------------------- */

test('milestone lifecycle emits no messages', async () => {
  const { wf } = fixture();
  const before = wf.msgs.list().length;
  wf.claim('repo-a', 'M1', 'todo');
  await wf.runEvidence({
    repoId: 'repo-a',
    milestone: 'M1',
    command: 'echo ok',
    role: 'todo',
  });
  wf.complete('repo-a', 'M1', 'todo');
  wf.accept('repo-a', 'M1', 'plan', { note: 'ok' });
  assert.equal(wf.msgs.list().length, before, 'state transitions are read via status/next');
});

test('blocking questions gate the implementer and normalize @repo labels', async () => {
  const { appendQuestion } = await import('../src/core/questions.js');
  const first = fixture();
  appendQuestion(path.join(first.wf.repoRef('repo-a').abs, 'docs/agent-questions.md'), {
    id: 'Q-001',
    to: 'PLAN',
    from: 'TODO',
    blocking: true,
    context: 'which API?',
  });
  assert.throws(() => first.wf.claim('repo-a', 'M1', 'todo'), /blocking 问题/);
  first.wf.answerQuestion(first.wf.findQuestion('Q-001')!, 'use v1', undefined, {
    role: 'plan',
    repo: 'repo-a',
  });
  assert.equal(first.wf.claim('repo-a', 'M1', 'todo').status, 'implementing');

  const second = fixture();
  appendQuestion(path.join(second.wf.repoRef('repo-a').abs, 'docs/agent-questions.md'), {
    id: 'Q-repo-a-001',
    to: 'TODO@repo-a',
    from: 'PLAN',
    blocking: true,
    context: 'confirm the field',
  });
  assert.throws(() => second.wf.claim('repo-a', 'M1', 'todo'), /blocking 问题/);
});

test('question lifecycle clears the blocker without messages', async () => {
  const { wf } = fixture();
  const plan = { role: 'plan' as const, repo: 'repo-a' };
  const { appendQuestion } = await import('../src/core/questions.js');
  appendQuestion(path.join(wf.repoRef('repo-a').abs, 'docs/agent-questions.md'), {
    id: 'Q-001',
    to: 'PLAN',
    from: 'TODO',
    blocking: true,
    context: 'which version?',
  });
  const before = wf.msgs.list().length;
  assert.throws(() => wf.claim('repo-a', 'M1', 'plan'), /blocking 问题/);

  const q = wf.findQuestion('Q-001')!;
  wf.answerQuestion(q, 'use v1', 'PLAN §3', plan);

  assert.equal(wf.msgs.list().length, before, 'answering does not create a message');
  assert.equal(wf.claim('repo-a', 'M1', 'plan').status, 'implementing');
});

/* ------------------------------- hooks ---------------------------------- */

test('session-start hook injects unread messages', () => {
  if (!fs.existsSync(CLI)) return;
  const { abs, wf } = fixture();
  const plan = { role: 'plan' as const, repo: 'repo-a' };
  wf.msgs.send({
    from: { role: 'todo', repo: 'repo-a' },
    to: plan,
    kind: 'alert',
    subject: 'needs your review',
  });

  const out = execFileSync(process.execPath, [CLI, 'hook', 'session-start'], {
    cwd: abs,
    env: { ...process.env, WF_ROLE: 'plan', WF_REPO: 'repo-a', CLAUDE_PROJECT_DIR: abs },
    encoding: 'utf8',
  });
  assert.match(out, /未读消息/);
  assert.match(out, /needs your review/);

  const mainOut = execFileSync(process.execPath, [CLI, 'hook', 'session-start'], {
    cwd: abs,
    env: { ...process.env, WF_ROLE: 'main', WF_REPO: '', CLAUDE_PROJECT_DIR: abs },
    encoding: 'utf8',
  });
  assert.match(mainOut, /Main intake rule/);
  assert.match(mainOut, /ask\(to="user", blocking=true/);
});

/* -------------------------------- CLI ----------------------------------- */

test('CLI inbox/ack round-trip', () => {
  if (!fs.existsSync(CLI)) return;
  const { root, abs, wf } = fixture();
  const plan = { role: 'plan' as const, repo: 'repo-a' };
  const { message } = wf.msgs.send({
    from: { role: 'todo', repo: 'repo-a' },
    to: plan,
    kind: 'alert',
    subject: 'cli check',
  });

  const env = { ...process.env, WF_ROLE: 'plan', WF_REPO: 'repo-a' };
  const inbox = execFileSync(process.execPath, [CLI, 'inbox', '--root', root], {
    cwd: abs,
    env,
    encoding: 'utf8',
  });
  assert.match(inbox, /cli check/);

  execFileSync(process.execPath, [CLI, 'ack', message.id, '--note', 'done', '--root', root], {
    cwd: abs,
    env,
    encoding: 'utf8',
  });
  assert.equal(new Workflow(root).msgs.get(message.id)?.status, 'acked');
});

test('actorKey formats addresses', () => {
  assert.equal(actorKey({ role: 'plan', repo: 'x' }), 'plan@x');
  assert.equal(actorKey({ role: 'main' }), 'main');
  assert.equal(actorKey({ role: 'user' }), 'user');
});

test('message ids cannot escape the message store', () => {
  const { wf } = fixture();
  assert.equal(wf.msgs.get('../../x'), null);
  assert.equal(wf.msgs.markRead('../../x'), null);
  assert.equal(wf.msgs.ack('../../x'), null);
});

test('workflow transitions never emit messages', () => {
  const { wf } = fixture();
  const plan = { role: 'plan' as const, repo: 'repo-a' };
  const todo = { role: 'todo' as const, repo: 'repo-a' };
  wf.msgs.send({
    from: todo,
    to: plan,
    kind: 'alert',
    subject: 'pre-sent',
    idempotency_key: 'msg-test:repo-a:M1:claim:plan@repo-a',
  });
  const before = wf.msgs.list().length;
  wf.claim('repo-a', 'M1', 'todo');
  assert.equal(wf.msgs.list().length, before, 'claim adds no workflow notification');
});
