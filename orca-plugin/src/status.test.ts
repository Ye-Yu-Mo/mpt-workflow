import { assert, test } from 'orca/testing';
import {
  buildStatusView,
  errorStatusView,
  hiddenStatusView,
  type StatusJson,
  selectFocus,
} from './status';

const baseStatus: StatusJson = {
  program: 'demo',
  root: '/workspace',
  phases: [{ id: 'P1', title: '基线', status: 'active', repos: ['repo-a'] }],
  repos: [
    {
      id: 'repo-a',
      absPath: '/workspace/repo-a',
      currentMilestone: { id: 'M2', title: 'second', status: 'implementing' },
      milestones: [
        { id: 'M1', status: 'accepted' },
        { id: 'M2', status: 'implementing' },
      ],
    },
    {
      id: 'repo-b',
      absPath: '/workspace/repo-b',
      currentMilestone: null,
      milestones: [{ id: 'M1', status: 'committed' }],
    },
  ],
  questions: [{ status: 'open' }, { status: 'closed' }],
  blockingQuestions: [],
  next: [
    {
      actor: 'todo',
      action: '实现 M2',
      repo: 'repo-a',
      milestone: 'M2',
    },
  ],
};

test('selects the repo containing the focused workspace', () => {
  const focus = selectFocus(baseStatus, '/workspace/repo-a/src');
  assert.equal(focus.repo?.id, 'repo-a');
  assert.equal(focus.milestone?.id, 'M2');
  const completed = selectFocus(baseStatus, '/workspace/repo-b');
  assert.equal(completed.repo?.id, 'repo-b');
  assert.equal(completed.milestone, null);
});

test('selects a next-action repo when the umbrella root is focused', () => {
  const focus = selectFocus(baseStatus, '/workspace');
  assert.equal(focus.repo?.id, 'repo-a');
  assert.equal(focus.milestone?.id, 'M2');
});

test('lane focus overrides the workspace path', () => {
  const focus = selectFocus(baseStatus, '/worktrees/lane', {
    repo: 'repo-a',
    milestone: 'M1',
    laneId: 'lane-1',
  });
  assert.equal(focus.repo?.id, 'repo-a');
  assert.equal(focus.milestone?.id, 'M1');
});

test('builds status bar text, tone and tooltip', () => {
  const view = buildStatusView({
    status: baseStatus,
    inbox: { unread: 2 },
    focusPath: '/workspace/repo-a',
  });
  assert.equal(view.visible, true);
  assert.equal(view.text, 'M2 implementing · 2 未读');
  assert.equal(view.tone, 'warning');
  assert.match(view.tooltip, /mpt-workflow · demo/);
  assert.match(view.tooltip, /repo-a: M2 implementing（1\/2）/);
  assert.match(view.tooltip, /未读: 2 · 待处理问题: 1（阻塞 0）/);
  assert.match(view.tooltip, /下一步: \[todo\] 实现 M2 \(repo-a\/M2\)/);
});

test('blocking questions use the danger tone and appear in the text', () => {
  const view = buildStatusView({
    status: { ...baseStatus, blockingQuestions: [{ id: 'Q-1' }] },
    inbox: { unread: 0 },
    focusPath: '/workspace/repo-a',
  });
  assert.equal(view.text, 'M2 implementing · 1 阻塞');
  assert.equal(view.tone, 'danger');
});

test('completed repos use the success tone', () => {
  const view = buildStatusView({
    status: { ...baseStatus, questions: [] },
    inbox: { unread: 0 },
    focusPath: '/workspace/repo-b',
  });
  assert.equal(view.text, '全部完成');
  assert.equal(view.tone, 'success');
});

test('rejected milestones use the danger tone', () => {
  const rejected: StatusJson = {
    ...baseStatus,
    repos: [
      {
        ...baseStatus.repos[0],
        currentMilestone: { id: 'M2', status: 'rejected' },
      },
    ],
  };
  const view = buildStatusView({
    status: rejected,
    inbox: { unread: 0 },
    focusPath: '/workspace/repo-a',
  });
  assert.equal(view.tone, 'danger');
});

test('hidden and error views are explicit', () => {
  assert.equal(hiddenStatusView().visible, false);
  const err = errorStatusView('ENOENT: mpt-workflow');
  assert.equal(err.visible, true);
  assert.equal(err.tone, 'danger');
  assert.match(err.tooltip, /ENOENT/);
});

test('keeps tooltips within Orca status bar limits', () => {
  const view = buildStatusView({
    status: {
      ...baseStatus,
      root: '/very/long/workspace/path/' + 'x'.repeat(300),
      next: [{ actor: 'plan', action: 'long action '.repeat(20), repo: 'repo-a', milestone: 'M2' }],
    },
    inbox: { unread: 9 },
    focusPath: '/workspace/repo-a',
  });
  assert.ok(view.tooltip.length <= 256, `tooltip length ${view.tooltip.length}`);
  assert.ok(errorStatusView('x'.repeat(500)).tooltip.length <= 256);
});
