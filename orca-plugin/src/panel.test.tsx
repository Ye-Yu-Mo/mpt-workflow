import { assert, mount, mockHost, test } from 'orca/testing';
import * as panel from './panel';
import type { DashboardData } from './protocol';

function snapshot(): { ok: true } & DashboardData {
  return {
    ok: true,
    root: '/workspace',
    program: 'demo',
    generatedAt: '2026-12-18T08:00:00.000Z',
    phases: [{ id: 'P1', title: '基线', status: 'active' }],
    repos: [
      {
        id: 'repo-a',
        phase: 'P1',
        current: { id: 'M1', title: 'first', status: 'todo_ready' },
        total: 2,
        done: 1,
        branch: 'main',
        shortHead: 'abc1234',
        dirty: false,
        milestones: [
          { id: 'M0', title: 'zero', status: 'accepted' },
          { id: 'M1', title: 'first', status: 'todo_ready' },
        ],
      },
    ],
    next: [
      {
        actor: 'plan',
        action: 'spawn test（red）M1',
        detail: 'repo-a / M1',
        repo: 'repo-a',
        milestone: 'M1',
        blocking: false,
      },
    ],
    questions: [
      {
        id: 'Q-1',
        status: 'open',
        from: 'todo@repo-a',
        to: 'main',
        repo: 'repo-a',
        lane: 'M1',
        blocking: true,
        context: '需要决定 A 还是 B',
        recommendation: '选 A',
      },
    ],
    blockingQuestions: 1,
    messages: [
      {
        id: 'm-1',
        from: 'plan@repo-a',
        to: 'user',
        kind: 'alert',
        subject: '需要审批',
        body: '请看板',
        status: 'unread',
        blocking: true,
        createdAt: '2026-12-18T07:55:00.000Z',
      },
    ],
    unread: 2,
    inboxTotal: 5,
    approvals: [
      {
        id: 'ap-1',
        repo: 'repo-a',
        milestone: 'M1',
        message: 'feat(M1): x',
        requestedBy: 'todo',
        files: 2,
        createdAt: '2026-12-18T07:50:00.000Z',
        approved: false,
        stale: false,
      },
    ],
    staleApprovals: 0,
    timeboxes: [
      {
        id: 'tb-1',
        title: '实现 M1',
        owner: 'todo@repo-a/M1',
        assigner: 'plan@repo-a',
        state: 'at_risk',
        status: 'active',
        startAt: '2026-12-18T07:00:00.000Z',
        dueAt: '2026-12-18T09:00:00.000Z',
        remainingMs: 120000,
        elapsedMs: 600000,
        windowSec: 3600,
        extensionPending: true,
        extensionMinutes: 30,
      },
    ],
    errors: [],
  };
}

test('renders the dashboard summary and switches tabs', async () => {
  const host = mockHost({ requests: { 'dashboard.get': () => snapshot() } });
  const view = await mount(panel, { host });
  try {
    assert.match(view.summary().join('\n'), /mpt-workflow/);
    assert.match(view.find({ text: /M1 todo_ready/ })?.text ?? '', /repo-a M1 todo_ready/);
    assert.equal(view.find({ text: '2 未读' })?.text, '2 未读');

    await view.select({ type: 'Tabs' }, 'next');
    assert.match(view.find({ text: /\[plan\] spawn test/ })?.text ?? '', /spawn test/);

    await view.select({ type: 'Tabs' }, 'inbox');
    assert.match(view.find({ text: /需要审批/ })?.text ?? '', /需要审批/);

    await view.select({ type: 'Tabs' }, 'questions');
    assert.match(view.find({ text: /Q-1 需要决定/ })?.text ?? '', /Q-1/);

    await view.select({ type: 'Tabs' }, 'approvals');
    assert.match(view.find({ text: /feat\(M1\): x/ })?.text ?? '', /feat/);

    await view.select({ type: 'Tabs' }, 'timeboxes');
    assert.match(view.find({ text: /实现 M1/ })?.text ?? '', /实现 M1/);

    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.refusals, []);
  } finally {
    await view.unmount();
  }
});

test('shows the worker error when the workspace is not an mpt root', async () => {
  const host = mockHost({
    requests: {
      'dashboard.get': () => ({ ok: false, error: '当前工作区不是 mpt-workflow 根目录' }),
    },
  });
  const view = await mount(panel, { host });
  try {
    assert.match(view.summary().join('\n'), /无法读取/);
    assert.match(
      view.find({ text: /当前工作区不是 mpt-workflow 根目录/ })?.text ?? '',
      /当前工作区不是 mpt-workflow 根目录/,
    );
  } finally {
    await view.unmount();
  }
});

test('runs panel write actions through plugin.request', async () => {
  let current = snapshot();
  const calls: { name: string; input: unknown }[] = [];
  const host = mockHost({
    requests: {
      'dashboard.get': () => current,
      'approval.approve': ({ id }) => {
        calls.push({ name: 'approval.approve', input: { id } });
        current = {
          ...snapshot(),
          approvals: [{ ...snapshot().approvals[0], approved: true }],
        };
        return { ok: true, message: `已批准 ${id}`, snapshot: current };
      },
      'question.answer': (input) => {
        calls.push({ name: 'question.answer', input });
        return { ok: true, message: `已回答 ${input.id}`, snapshot: current };
      },
      'message.ack': ({ id }) => {
        calls.push({ name: 'message.ack', input: { id } });
        return { ok: true, message: `已 ack ${id}`, snapshot: current };
      },
      'timebox.approve-extension': (input) => {
        calls.push({ name: 'timebox.approve-extension', input });
        return { ok: true, message: '已批准延期', snapshot: current };
      },
    },
  });
  const view = await mount(panel, { host });
  try {
    await view.select({ type: 'Tabs' }, 'approvals');
    await view.press({ text: '批准提交' });
    await view.press({ text: '确认批准' });
    assert.deepEqual(calls.at(-1), { name: 'approval.approve', input: { id: 'ap-1' } });
    assert.match(view.find({ text: /已批准 ap-1/ })?.text ?? '', /已批准 ap-1/);

    await view.select({ type: 'Tabs' }, 'questions');
    await view.type({ type: 'Textarea' }, '选 A');
    await view.press({ text: '提交回答' });
    assert.deepEqual(calls.at(-1), {
      name: 'question.answer',
      input: { id: 'Q-1', answer: '选 A' },
    });

    await view.select({ type: 'Tabs' }, 'inbox');
    await view.press({ text: '确认收到' });
    await view.press({ text: '确认' });
    assert.deepEqual(calls.at(-1), { name: 'message.ack', input: { id: 'm-1' } });

    await view.select({ type: 'Tabs' }, 'timeboxes');
    await view.press({ text: '批准延期' });
    await view.press({ text: '确认批准' });
    assert.deepEqual(calls.at(-1), {
      name: 'timebox.approve-extension',
      input: { id: 'tb-1', approved: true },
    });
    assert.match(view.summary().join('\n'), /已批准延期|操作成功/);
    assert.deepEqual(view.errors, []);
    assert.deepEqual(view.refusals, []);
  } finally {
    await view.unmount();
  }
});
