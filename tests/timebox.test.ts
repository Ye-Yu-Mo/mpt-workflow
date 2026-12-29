import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { init } from '../src/core/init.js';
import { acquireLock } from '../src/core/state.js';
import { Workflow } from '../src/core/workflow.js';
import { buildTools, invokeTool } from '../src/mcp/server.js';
import { startWebServer } from '../src/web/server.js';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-tb-'));
  for (const id of ['repo-a', 'repo-b', 'infra']) {
    const abs = path.join(root, id);
    fs.mkdirSync(path.join(abs, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(abs, 'PLAN.md'),
      `# PLAN: ${id}\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n`,
    );
    fs.writeFileSync(
      path.join(abs, 'TODO-M1.md'),
      '# TODO-M1: first\n\n> 状态：待实现\n\n- **影响文件**：\n  - `src/a.txt`\n\n## 验收标准\n\n- [ ] ok\n',
    );
    fs.writeFileSync(path.join(abs, 'src/a.txt'), 'ok\n');
    git(abs, ['init', '-q']);
    git(abs, ['config', 'user.email', 't@example.com']);
    git(abs, ['config', 'user.name', 't']);
    git(abs, ['add', '-A']);
    git(abs, ['commit', '-qm', 'init']);
  }
  init({ root, program: 'tb-test', repos: ['repo-a', 'repo-b', 'infra'], adopt: true });
  const wf = new Workflow(root);
  const nowIso = new Date().toISOString();
  wf.lanes.save({
    lane_id: 'repo-a-M1-test',
    repo: 'repo-a',
    milestone: 'M1',
    actor: 'todo@repo-a/M1',
    worktree_abs: path.join(root, 'repo-a'),
    branch: 'main',
    base_head: '',
    state: 'active',
    created_at: nowIso,
    updated_at: nowIso,
  });
  return { root, wf };
}

function textOf(out: unknown): string {
  return typeof out === 'string'
    ? out
    : (out as { content: { text: string }[] }).content.map((c) => c.text).join('\n');
}

test('timebox_assign enforces the superior hierarchy', () => {
  const { wf } = fixture();
  // user -> main
  const mainBox = wf.assignTimebox({
    caller: { role: 'user' },
    to: 'main',
    title: '统筹 M101-M104',
    windowMin: 45,
  });
  assert.equal(mainBox.assigner.role, 'user');
  assert.equal(mainBox.owner.role, 'main');
  assert.equal(mainBox.window_sec, 45 * 60);
  assert.deepEqual(mainBox.checkpoints_sec, [
    Math.round(45 * 60 * 0.25),
    Math.round(45 * 60 * 0.5),
    Math.round(45 * 60 * 0.75),
  ]);

  // main -> plan@repo-a
  const planBox = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: '拆解 M101',
    windowMin: 25,
    checkpointsMin: [5, 10, 15],
  });
  assert.equal(planBox.assigner.role, 'main');
  assert.equal(planBox.owner.repo, 'repo-a');
  assert.deepEqual(planBox.checkpoints_sec, [300, 600, 900]);
  // assignment mail goes to the owner
  assert.ok(wf.msgs.list().some((m) => m.refs.timebox_id === planBox.id && m.to.role === 'plan'));

  // main -> ops@infra
  const opsBox = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'ops@infra',
    title: 'M10 部署',
    windowMin: 10,
  });
  assert.equal(opsBox.owner.role, 'ops');
  assert.equal(opsBox.owner.repo, 'infra');

  // plan@repo-a -> todo@repo-a/M1
  const todoBox = wf.assignTimebox({
    caller: { role: 'plan', repo: 'repo-a' },
    to: 'todo@repo-a/M1',
    title: '实现 M1',
    windowMin: 20,
  });
  assert.equal(todoBox.assigner.role, 'plan');
  assert.equal(todoBox.owner.lane, 'M1');

  // main cannot assign to main or todo/test
  assert.throws(
    () => wf.assignTimebox({ caller: { role: 'main' }, to: 'main', title: 'x', windowMin: 5 }),
    /直接下属 plan\/ops/,
  );
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'main' },
        to: 'todo@repo-a/M1',
        title: 'x',
        windowMin: 5,
      }),
    /plan\/ops/,
  );
  // plan cannot assign to another repo or to plan
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'plan', repo: 'repo-a' },
        to: 'todo@repo-b/M1',
        title: 'x',
        windowMin: 5,
      }),
    /同仓/,
  );
  // todo cannot assign
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'todo', repo: 'repo-a', lane: 'M1' },
        to: 'test@repo-a/M1',
        title: 'x',
        windowMin: 5,
      }),
    /不能指派/,
  );
  // ops must target an ops repo
  assert.throws(
    () =>
      wf.assignTimebox({ caller: { role: 'main' }, to: 'ops@repo-a', title: 'x', windowMin: 5 }),
    /ops\/infra/,
  );
  // non-ops/plan target cannot bind an ops repo
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'user' },
        to: 'todo@infra/M1',
        title: 'x',
        windowMin: 5,
      }),
    /只能指派给 ops\/plan/,
  );
});

test('checkin records progress and only the owner can report', () => {
  const { wf } = fixture();
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: '拆解 M101',
    windowMin: 20,
    checkpointsMin: [5],
  });
  const checked = wf.checkinTimebox({
    id: tb.id,
    caller: { role: 'plan', repo: 'repo-a' },
    note: 'M101 方案已出，还差验收标准',
    etaMin: 6,
  });
  assert.equal(checked.last_checkin?.note, 'M101 方案已出，还差验收标准');
  assert.equal(checked.last_checkin?.eta_min, 6);
  assert.throws(
    () =>
      wf.checkinTimebox({
        id: tb.id,
        caller: { role: 'main' },
        note: 'nope',
      }),
    /不能回报/,
  );
});

test('tickTimeboxes fires checkpoints, near-deadline and overdue escalation once', () => {
  const { wf } = fixture();
  const t0 = Date.now() + 60 * 60 * 1000;
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'M101 方案',
    windowMin: 10,
    checkpointsMin: [2, 5],
    startAt: new Date(t0).toISOString(),
  });
  assert.equal(wf.getTimebox(tb.id).state, 'scheduled');
  // before start: no pushes
  assert.equal(wf.tickTimeboxes(t0 - 1000).pushed, 0);

  const cp1 = wf.tickTimeboxes(t0 + 2 * 60 * 1000);
  assert.equal(cp1.pushed, 1);
  let v = wf.getTimebox(tb.id);
  assert.equal(v.pushes.filter((p) => p.kind === 'checkpoint').length, 1);
  // idempotent
  assert.equal(wf.tickTimeboxes(t0 + 2 * 60 * 1000 + 500).pushed, 0);

  const cp2 = wf.tickTimeboxes(t0 + 5 * 60 * 1000);
  assert.equal(cp2.pushed, 1);
  assert.equal(wf.getTimebox(tb.id).pushes.filter((p) => p.kind === 'checkpoint').length, 2);

  // 10min window => near threshold = min(5min, 2min) = 2min; at +8min remaining=2min
  const near = wf.tickTimeboxes(t0 + 8 * 60 * 1000);
  assert.equal(near.pushed, 1);
  assert.equal(wf.getTimebox(tb.id).pushes.filter((p) => p.kind === 'near_deadline').length, 1);

  const over = wf.tickTimeboxes(t0 + 10 * 60 * 1000 + 5000);
  assert.equal(over.pushed, 1);
  v = wf.getTimebox(tb.id);
  assert.ok(v.overdue_notified_at);
  assert.equal(v.pushes.filter((p) => p.kind === 'overdue').length, 1);
  // owner got the overdue reminder; assigner (main) got the escalation message
  const msgs = wf.msgs.list().filter((m) => m.refs.timebox_id === tb.id);
  assert.ok(msgs.some((m) => m.to.role === 'plan' && m.subject.includes('已超时')));
  assert.ok(msgs.some((m) => m.to.role === 'main' && m.subject.includes('超时升级')));
  const overduePush = v.pushes.find((p) => p.kind === 'overdue');
  assert.ok(overduePush?.message_id);
  assert.ok(overduePush?.escalation_message_id);
  // no duplicate overdue push
  assert.equal(wf.tickTimeboxes(t0 + 11 * 60 * 1000).pushed, 0);
});

test('extension request flows owner -> assigner approval and extends the deadline', () => {
  const { wf } = fixture();
  const t0 = Date.now() + 60 * 60 * 1000;
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'M101 方案',
    windowMin: 10,
    checkpointsMin: [],
    startAt: new Date(t0).toISOString(),
  });
  // only owner can request
  assert.throws(
    () =>
      wf.requestTimeboxExtension({
        id: tb.id,
        caller: { role: 'main' },
        minutes: 5,
        reason: 'x',
      }),
    /只有 owner/,
  );
  const requested = wf.requestTimeboxExtension({
    id: tb.id,
    caller: { role: 'plan', repo: 'repo-a' },
    minutes: 5,
    reason: '等待 12 月数据切片',
  });
  assert.equal(requested.extension_request?.minutes, 5);
  assert.equal(requested.extension_request?.reason, '等待 12 月数据切片');
  // duplicate request refused
  assert.throws(
    () =>
      wf.requestTimeboxExtension({
        id: tb.id,
        caller: { role: 'plan', repo: 'repo-a' },
        minutes: 3,
        reason: 'again',
      }),
    /已有待审批/,
  );
  // main (assigner) approves
  const approved = wf.approveTimeboxExtension({
    id: tb.id,
    caller: { role: 'main' },
    approved: true,
  });
  assert.equal(approved.extension_request, null);
  assert.equal(approved.window_sec, 15 * 60);
  assert.equal(Date.parse(approved.due_at), t0 + 15 * 60 * 1000);
  assert.equal(approved.extensions.length, 1);
  assert.equal(approved.extensions[0].source, 'approval');
  // owner gets the approval notification
  assert.ok(
    wf.msgs.list().some((m) => m.refs.timebox_id === tb.id && m.subject.includes('延期已批准')),
  );
  // todo is not the assigner/superior and cannot approve
  wf.requestTimeboxExtension({
    id: tb.id,
    caller: { role: 'plan', repo: 'repo-a' },
    minutes: 1,
    reason: 'x',
  });
  assert.throws(
    () =>
      wf.approveTimeboxExtension({
        id: tb.id,
        caller: { role: 'todo', repo: 'repo-a', lane: 'M1' },
        approved: true,
      }),
    /不能审批延期/,
  );
});

test('extension deny and direct extend keep hierarchy and notifications', () => {
  const { wf } = fixture();
  const tb = wf.assignTimebox({
    caller: { role: 'user' },
    to: 'main',
    title: 'main box',
    windowMin: 20,
    checkpointsMin: [],
  });
  // main cannot approve its own extension (assigner is user)
  wf.requestTimeboxExtension({
    id: tb.id,
    caller: { role: 'main' },
    minutes: 5,
    reason: 'need more time',
  });
  assert.throws(
    () =>
      wf.approveTimeboxExtension({
        id: tb.id,
        caller: { role: 'main' },
        approved: true,
      }),
    /不能审批延期/,
  );
  const denied = wf.approveTimeboxExtension({
    id: tb.id,
    caller: { role: 'user' },
    approved: false,
    note: '按原窗口完成',
  });
  assert.equal(denied.extension_request, null);
  assert.ok(denied.pushes.some((p) => p.kind === 'extension_denied'));

  const extended = wf.extendTimebox({
    id: tb.id,
    caller: { role: 'user' },
    minutes: 5,
  });
  assert.equal(extended.window_sec, 25 * 60);
  assert.ok(extended.pushes.some((p) => p.kind === 'extended'));

  const done = wf.doneTimebox({
    id: tb.id,
    caller: { role: 'main' },
    note: 'completed',
  });
  assert.equal(done.status, 'done');
  assert.equal(done.state, 'done');
  assert.equal(wf.tickTimeboxes(Date.now() + 1000).changed.length, 0);
});

test('MCP timebox tools flow with roles and errors', async () => {
  const { root, wf } = fixture();
  const tools = buildTools({ root });
  const mainCtx = { wf, role: 'main' as const, repo: null, declared: true };
  const planCtx = { wf, role: 'plan' as const, repo: 'repo-a', declared: true };

  const assigned = await invokeTool(
    tools,
    'timebox_assign',
    { to: 'plan@repo-a', title: 'M101 方案', window_min: 12, checkpoints_min: [3, 6] },
    mainCtx,
  );
  const assignedText = textOf(assigned);
  assert.match(assignedText, /时间盒已指派: tb-/);
  const id = /(tb-[A-Za-z0-9-]+)/.exec(assignedText)?.[1];
  assert.ok(id);

  const status = await invokeTool(tools, 'timebox_status', {}, mainCtx);
  assert.match(textOf(status), /M101 方案/);

  const checkin = await invokeTool(
    tools,
    'timebox_checkin',
    { id, note: '完成一半', eta_min: 4 },
    planCtx,
  );
  assert.match(textOf(checkin), /已记录回报/);

  const requestExt = await invokeTool(
    tools,
    'timebox_request_extension',
    { id, minutes: 3, reason: '等数据' },
    planCtx,
  );
  assert.match(textOf(requestExt), /等待 main 批准/);

  const approve = await invokeTool(
    tools,
    'timebox_approve_extension',
    { id, approved: true },
    mainCtx,
  );
  assert.match(textOf(approve), /延期申请已批准/);

  const bad = await invokeTool(
    tools,
    'timebox_assign',
    { to: 'main', title: 'self', window_min: 5 },
    mainCtx,
  );
  assert.equal((bad as { isError?: boolean }).isError, true);
  assert.match(textOf(bad), /plan\/ops/);
});

test('dashboard renders timebox cards and Gantt view', async () => {
  const { wf } = fixture();
  wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'UI timebox title',
    windowMin: 10,
    checkpointsMin: [2],
    description: 'UI description visible',
  });
  const canceled = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'UI canceled box',
    windowMin: 10,
    checkpointsMin: [],
  });
  wf.cancelTimebox({ id: canceled.id, caller: { role: 'main' }, reason: 'done with it' });
  const server = await startWebServer(wf, 0);
  const errors: Error[] = [];
  const html = fs.readFileSync(path.resolve(process.cwd(), 'src/web/public/index.html'), 'utf8');
  const dom = new JSDOM(html, {
    url: server.url + '/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = ((input: string | URL, init?: RequestInit) =>
        fetch(new URL(String(input), server.url), init)) as typeof window.fetch;
      window.AbortController =
        globalThis.AbortController as unknown as typeof window.AbortController;
      window.matchMedia = ((q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      })) as unknown as typeof window.matchMedia;
      window.addEventListener('error', (e) => {
        errors.push((e as ErrorEvent).error || new Error(String(e)));
      });
    },
  });
  const doc = dom.window.document;
  try {
    const deadline = Date.now() + 8000;
    while (
      Date.now() < deadline &&
      !doc.querySelector('#timeboxes')?.textContent?.includes('UI timebox title')
    ) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.match(doc.querySelector('#timeboxes')?.textContent || '', /UI timebox title/);
    assert.match(doc.querySelector('#timeboxes')?.textContent || '', /UI description visible/);
    assert.match(doc.querySelector('#timebox-count')?.textContent || '', /1 已取消/);
    assert.ok(doc.querySelector('[data-tb-action="push"]'), 'push button rendered');
    const ganttBtn = doc.querySelector('[data-tb-view="gantt"]') as HTMLElement | null;
    assert.ok(ganttBtn);
    ganttBtn.click();
    assert.ok(doc.querySelectorAll('.tb-gantt-row').length >= 1, 'Gantt rows rendered');
    // switch back to cards
    (doc.querySelector('[data-tb-view="cards"]') as HTMLElement).click();
    assert.ok(doc.querySelector('[data-tb-action="done"]'), 'card actions restored');
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
    await server.close();
  }
});

const CLI = path.resolve(process.cwd(), 'dist/cli.js');

test('CLI timebox-list and timebox-tick --once work', { skip: !fs.existsSync(CLI) }, () => {
  const { root, wf } = fixture();
  wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'CLI box',
    windowMin: 10,
    checkpointsMin: [5],
  });
  const list = execFileSync(process.execPath, [CLI, 'timebox-list', '--root', root], {
    encoding: 'utf8',
  });
  assert.match(list, /CLI box/);
  assert.match(list, /main → plan@repo-a/);
  const tick = execFileSync(process.execPath, [CLI, 'timebox-tick', '--once', '--root', root], {
    encoding: 'utf8',
  });
  assert.match(tick, /timebox tick: pushed=/);
});

test('CLI timebox actions approve extensions, extend and complete', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, wf } = fixture();
  const box = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'CLI actions',
    windowMin: 10,
    checkpointsMin: [],
  });
  wf.requestTimeboxExtension({
    id: box.id,
    caller: { role: 'plan', repo: 'repo-a' },
    minutes: 3,
    reason: 'need more',
  });
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [CLI, ...args, '--root', root], { encoding: 'utf8' });
  assert.match(run('timebox-approve-extension', box.id, '--approve'), /CLI actions/);
  assert.match(run('timebox-extend', box.id, '--minutes', '5', '--reason', 'more'), /CLI actions/);
  assert.match(run('timebox-done', box.id, '--note', 'done via cli'), /CLI actions/);
  const fresh = new Workflow(root).getTimebox(box.id);
  assert.equal(fresh.status, 'done');
  assert.equal(fresh.extensions.length, 2);
});

test('lane sessions and repo-level targets match timebox owners consistently', () => {
  const { wf } = fixture();
  // plan running from a lane worktree still canonicalizes to plan@repo
  const planBox = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'plan box',
    windowMin: 10,
    checkpointsMin: [],
  });
  const planLaneCaller = { role: 'plan' as const, repo: 'repo-a', lane: 'M1' };
  const checked = wf.checkinTimebox({ id: planBox.id, caller: planLaneCaller, note: 'from lane' });
  assert.equal(checked.last_checkin?.note, 'from lane');
  wf.requestTimeboxExtension({
    id: planBox.id,
    caller: planLaneCaller,
    minutes: 2,
    reason: 'lane plan asks',
  });
  const approved = wf.approveTimeboxExtension({
    id: planBox.id,
    caller: { role: 'main' },
    approved: true,
  });
  assert.equal(approved.extension_request, null);

  // plan from a lane assigns todo, assigner is stored as plan@repo (no lane)
  const todoBox = wf.assignTimebox({
    caller: planLaneCaller,
    to: 'todo@repo-a/M1',
    title: 'todo box',
    windowMin: 10,
    checkpointsMin: [],
  });
  assert.deepEqual(todoBox.assigner, { role: 'plan', repo: 'repo-a' });
  const extended = wf.extendTimebox({
    id: todoBox.id,
    caller: { role: 'plan', repo: 'repo-a' },
    minutes: 1,
  });
  assert.equal(extended.window_sec, 11 * 60);

  // repo-level todo target fans delivery out to a bound lane actor
  wf.orcaAgents.bind({
    actor: 'todo@repo-a/M1',
    role: 'todo',
    repo: 'repo-a',
    milestone: 'M1',
    mailbox: 'term_test',
    last_seen: new Date().toISOString(),
  });
  const repoLevel = wf.assignTimebox({
    caller: { role: 'plan', repo: 'repo-a' },
    to: 'todo@repo-a',
    title: 'repo-level todo',
    windowMin: 10,
    checkpointsMin: [],
  });
  const todoLaneCaller = { role: 'todo' as const, repo: 'repo-a', lane: 'M1' };
  assert.ok(
    wf.msgs
      .list()
      .some(
        (m) => m.refs.timebox_id === repoLevel.id && m.to.role === 'todo' && m.to.lane === 'M1',
      ),
  );
  wf.checkinTimebox({ id: repoLevel.id, caller: todoLaneCaller, note: 'lane checkin' });
  wf.requestTimeboxExtension({
    id: repoLevel.id,
    caller: todoLaneCaller,
    minutes: 1,
    reason: 'lane ask',
  });
  const done = wf.doneTimebox({ id: repoLevel.id, caller: todoLaneCaller });
  assert.equal(done.status, 'done');
});

test('owners cannot cancel or push their own timebox', () => {
  const { wf } = fixture();
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'permissions',
    windowMin: 10,
    checkpointsMin: [],
  });
  const owner = { role: 'plan' as const, repo: 'repo-a' };
  assert.throws(() => wf.cancelTimebox({ id: tb.id, caller: owner, reason: 'self' }), /不能取消/);
  assert.throws(() => wf.pushTimebox({ id: tb.id, caller: owner, note: 'self' }), /不能催办/);
  const pushed = wf.pushTimebox({ id: tb.id, caller: { role: 'main' }, note: 'nudge' });
  assert.equal(pushed.pushes.at(-1)?.kind, 'manual');
  const canceled = wf.cancelTimebox({ id: tb.id, caller: { role: 'main' }, reason: 'stop' });
  assert.equal(canceled.status, 'canceled');
});

test('overdue extension starts from now and re-arms deadline reminders', () => {
  const { wf } = fixture();
  const now = Date.now();
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'overdue extend',
    windowMin: 10,
    checkpointsMin: [],
    startAt: new Date(now - 30 * 60 * 1000).toISOString(),
  });
  const first = wf.tickTimeboxes(now);
  assert.equal(first.pushed, 1);
  assert.equal(wf.getTimebox(tb.id).pushes.filter((p) => p.kind === 'overdue').length, 1);
  wf.requestTimeboxExtension({
    id: tb.id,
    caller: { role: 'plan', repo: 'repo-a' },
    minutes: 5,
    reason: 'still working',
  });
  const beforeApprove = Date.now();
  const approved = wf.approveTimeboxExtension({
    id: tb.id,
    caller: { role: 'main' },
    approved: true,
  });
  const dueMs = Date.parse(approved.due_at);
  assert.ok(
    dueMs >= beforeApprove + 5 * 60 * 1000 - 1000,
    `new due should be future: ${approved.due_at}`,
  );
  assert.equal(approved.overdue_notified_at, undefined);
  assert.equal(approved.near_notified_at, undefined);
  const second = wf.tickTimeboxes(dueMs + 1000);
  assert.equal(second.pushed, 1);
  assert.equal(wf.getTimebox(tb.id).pushes.filter((p) => p.kind === 'overdue').length, 2);
});

test('extension while near deadline fires a fresh near-deadline reminder', () => {
  const { wf } = fixture();
  const now = Date.now();
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'near extend',
    windowMin: 10,
    checkpointsMin: [],
    startAt: new Date(now - 9 * 60 * 1000).toISOString(),
  });
  assert.equal(wf.tickTimeboxes(now).pushed, 1);
  assert.equal(wf.getTimebox(tb.id).pushes.filter((p) => p.kind === 'near_deadline').length, 1);
  wf.requestTimeboxExtension({
    id: tb.id,
    caller: { role: 'plan', repo: 'repo-a' },
    minutes: 1,
    reason: 'small buffer',
  });
  wf.approveTimeboxExtension({ id: tb.id, caller: { role: 'main' }, approved: true });
  const next = wf.tickTimeboxes(Date.now());
  assert.equal(next.pushed, 1);
  assert.equal(wf.getTimebox(tb.id).pushes.filter((p) => p.kind === 'near_deadline').length, 2);
});

test('short-window default checkpoints are unique and explicit bounds are validated', () => {
  const { wf } = fixture();
  const now = Date.now();
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'short window',
    windowMin: 0.05,
    startAt: new Date(now - 2500).toISOString(),
  });
  assert.deepEqual(tb.checkpoints_sec, [1, 2]);
  const tick = wf.tickTimeboxes(now);
  assert.equal(tick.pushed, 3); // 2 checkpoints + near deadline
  const kinds = wf.getTimebox(tb.id).pushes.map((p) => p.kind);
  assert.equal(kinds.filter((k) => k === 'checkpoint').length, 2);
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'main' },
        to: 'plan@repo-a',
        title: 'bad cp',
        windowMin: 0.05,
        checkpointsMin: [0.001],
      }),
    /checkpoints_min/,
  );
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'main' },
        to: 'plan@repo-a',
        title: 'bad cp 2',
        windowMin: 1,
        checkpointsMin: [1],
      }),
    /必须小于窗口长度/,
  );
});

test('input validation, single-line titles, done caps and on_miss enum', () => {
  const { wf } = fixture();
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'main' },
        to: 'plan@repo-a',
        title: 'x',
        windowMin: 10,
        description: 'd'.repeat(2001),
      }),
    /description 过长/,
  );
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'main' },
        to: 'plan@repo-a',
        title: 'x',
        windowMin: 10,
        onMiss: 'weird' as never,
      }),
    /on_miss/,
  );
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'main' },
        to: 'plan@repo-a',
        title: 'x',
        windowMin: 10,
        startAt: '275760-09-13T00:00:00.000Z',
      }),
    /无效的 start_at|超出可表示范围/,
  );
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'line1\nline2',
    windowMin: 10,
    checkpointsMin: [],
  });
  assert.equal(tb.title, 'line1 line2');
  assert.ok(!tb.title.includes('\n'));
  assert.throws(
    () => wf.pushTimebox({ id: tb.id, caller: { role: 'main' }, note: 'n'.repeat(1001) }),
    /过长/,
  );
  assert.throws(
    () =>
      wf.extendTimebox({
        id: tb.id,
        caller: { role: 'main' },
        minutes: 1,
        reason: 'r'.repeat(501),
      }),
    /过长/,
  );
  assert.throws(
    () => wf.cancelTimebox({ id: tb.id, caller: { role: 'main' }, reason: 'r'.repeat(501) }),
    /过长/,
  );
  // scheduled future timebox done before start should not report early_sec > window
  const future = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'future',
    windowMin: 5,
    checkpointsMin: [],
    startAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  const done = wf.doneTimebox({
    id: future.id,
    caller: { role: 'plan', repo: 'repo-a' },
    note: 'n'.repeat(10),
  });
  assert.equal(done.state, 'done');
  assert.ok((done.early_sec ?? 0) <= done.window_sec);

  // corrupted program.yaml should say parse/read failed, not "not found"
  const badRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-tb-badcfg-'));
  fs.mkdirSync(path.join(badRoot, '.workflow'), { recursive: true });
  fs.writeFileSync(path.join(badRoot, '.workflow/program.yaml'), 'program: [unclosed\n');
  assert.throws(() => new Workflow(badRoot), /无法读取或解析/);
});

test('timebox targets reject ghost/released lanes, allow plan on ops repos', () => {
  const { wf } = fixture();
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'plan', repo: 'repo-a' },
        to: 'todo@repo-a/M999',
        title: 'ghost lane',
        windowMin: 10,
        checkpointsMin: [],
      }),
    /不存在/,
  );
  const lane = wf.lanes.list().find((l) => l.lane_id === 'repo-a-M1-test');
  assert.ok(lane);
  wf.lanes.save({ ...lane, state: 'released' });
  assert.throws(
    () =>
      wf.assignTimebox({
        caller: { role: 'plan', repo: 'repo-a' },
        to: 'todo@repo-a/M1',
        title: 'released lane',
        windowMin: 10,
        checkpointsMin: [],
      }),
    /状态为 released/,
  );
  // main -> plan@infra is allowed even though infra is an ops repo
  const planInfra = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@infra',
    title: 'infra plan',
    windowMin: 10,
    checkpointsMin: [],
  });
  assert.equal(planInfra.owner.role, 'plan');
  assert.equal(planInfra.owner.repo, 'infra');
});

test('repo-level fanout uses active/live lanes only and avoids duplicate repo targets', () => {
  const { wf } = fixture();
  const nowIso = new Date().toISOString();
  wf.orcaAgents.bind({
    actor: 'todo@repo-a/M1',
    role: 'todo',
    repo: 'repo-a',
    milestone: 'M1',
    mailbox: 'term_live',
    last_seen: nowIso,
  });
  wf.orcaAgents.bind({
    actor: 'todo@repo-a/M99',
    role: 'todo',
    repo: 'repo-a',
    milestone: 'M99',
    mailbox: 'term_old',
    state: 'stopped',
    last_seen: nowIso,
  });
  wf.orcaAgents.bind({
    actor: 'todo@repo-a',
    role: 'todo',
    repo: 'repo-a',
    mailbox: 'term_repo',
    last_seen: nowIso,
  });
  const tb = wf.assignTimebox({
    caller: { role: 'plan', repo: 'repo-a' },
    to: 'todo@repo-a',
    title: 'fanout',
    windowMin: 10,
    checkpointsMin: [],
  });
  const targets = wf.msgs
    .list()
    .filter((m) => m.refs.timebox_id === tb.id)
    .map((m) => `${m.to.role}@${m.to.repo || ''}/${m.to.lane || ''}`);
  assert.deepEqual([...new Set(targets)], ['todo@repo-a/M1']);
  assert.ok(!targets.some((t) => t.includes('M99')));
  assert.ok(!targets.some((t) => t === 'todo@repo-a/'));
});

test('corrupt timebox records are skipped and tick heartbeat health works', () => {
  const { root, wf } = fixture();
  const dir = path.join(root, '.workflow/runtime/timeboxes');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'tb-no-created.json'),
    JSON.stringify({ id: 'tb-no-created', title: 'bad' }),
  );
  fs.writeFileSync(
    path.join(dir, 'tb-no-owner.json'),
    JSON.stringify({
      id: 'tb-no-owner',
      title: 'bad2',
      assigner: { role: 'main' },
      owner: null,
      created_at: new Date().toISOString(),
      start_at: new Date().toISOString(),
      due_at: new Date().toISOString(),
      window_sec: 60,
      status: 'active',
    }),
  );
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'good',
    windowMin: 10,
    checkpointsMin: [],
  });
  const list = wf.listTimeboxes({ all: true });
  assert.deepEqual(
    list.map((v) => v.id),
    [tb.id],
  );
  assert.match(wf.timeboxTickHealth() ?? '', /没有 timebox tick 心跳/);
  wf.tickTimeboxes();
  assert.equal(wf.timeboxTickHealth(), null);
  const doctorRows = wf.doctor();
  assert.ok(doctorRows.some((f) => f.code === 'timebox-tick' && f.level === 'OK'));
});

test('tick and mutations share the same per-timebox lock', () => {
  const { root, wf } = fixture();
  const now = Date.now();
  const tb = wf.assignTimebox({
    caller: { role: 'main' },
    to: 'plan@repo-a',
    title: 'lock share',
    windowMin: 10,
    checkpointsMin: [1],
    startAt: new Date(now - 2 * 60 * 1000).toISOString(),
  });
  const held = acquireLock(root, `timebox-${tb.id}`);
  assert.ok(held);
  try {
    const skipped = wf.tickTimeboxes(now);
    assert.equal(skipped.pushed, 0);
    assert.equal(wf.getTimebox(tb.id).pushes.filter((p) => p.kind === 'checkpoint').length, 0);
  } finally {
    held.release();
  }
  const ran = wf.tickTimeboxes(now);
  assert.equal(ran.pushed, 1);
  assert.equal(wf.getTimebox(tb.id).pushes.filter((p) => p.kind === 'checkpoint').length, 1);
});

test('package files include timebox docs and MCP schema', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
    files: string[];
  };
  assert.ok(pkg.files.includes('docs/timebox.md'));
  assert.ok(pkg.files.includes('schemas/mcp-tools.json'));
});

test('CLI timebox-tick validates --interval and exits promptly on SIGINT', {
  skip: !fs.existsSync(CLI),
}, async () => {
  const { root } = fixture();
  const bad = spawnSync(process.execPath, [CLI, 'timebox-tick', '--interval', '--root', root], {
    encoding: 'utf8',
  });
  assert.notEqual(bad.status, 0);
  assert.match(`${bad.stdout}${bad.stderr}`, /--interval/);

  const child = spawn(
    process.execPath,
    [CLI, 'timebox-tick', '--root', root, '--interval', '5000'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon did not start in time')), 4000);
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += String(d);
      if (buf.includes('timebox tick daemon')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('error', reject);
  });
  const t0 = Date.now();
  child.kill('SIGINT');
  await new Promise<void>((resolve) => child.on('exit', () => resolve()));
  assert.ok(Date.now() - t0 < 1500, `daemon took ${Date.now() - t0}ms to exit`);
});

test('MCP inbox defaults to unread-only 30 rows with a truncation hint', async () => {
  const { root, wf } = fixture();
  for (let i = 0; i < 35; i++) {
    wf.msgs.send({
      from: { role: 'main' },
      to: { role: 'plan', repo: 'repo-a' },
      kind: 'alert',
      subject: `bulk ${i}`,
      body: 'x',
    });
  }
  const tools = buildTools({ root });
  const out = await invokeTool(
    tools,
    'inbox',
    {},
    { wf, role: 'plan', repo: 'repo-a', declared: true },
  );
  const text = textOf(out);
  assert.match(text, /显示 30 \/ 35 条/);
  assert.match(text, /另有 5 条未显示/);
});

test('web API supports timebox assignment, approval, push and done', async () => {
  const { wf } = fixture();
  const server = await startWebServer(wf, 0);
  try {
    const post = async (p: string, body: unknown) => {
      const r = await fetch(server.url + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 200);
      return (await r.json()) as { id: string; [k: string]: unknown };
    };
    const postRaw = (p: string, raw: string) =>
      fetch(server.url + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: raw,
      });
    const created = await post('/api/timeboxes/assign', {
      to: 'plan@repo-a',
      title: 'web box',
      window_min: 10,
      checkpoints_min: [2],
    });
    assert.ok(created.id);
    // strict validation / HTTP status mapping
    assert.equal((await postRaw('/api/timeboxes/assign', 'null')).status, 400);
    assert.equal(
      (
        await postRaw(
          '/api/timeboxes/assign',
          JSON.stringify({ to: 'plan@repo-a', title: 'x', window_min: 10, on_miss: 'weird' }),
        )
      ).status,
      400,
    );
    const missing = await postRaw('/api/timeboxes/push', JSON.stringify({ id: 'tb-nope' }));
    assert.equal(missing.status, 404);
    const overview = (await (await fetch(`${server.url}/api/overview`)).json()) as {
      timeboxes: { id: string }[];
    };
    assert.ok(overview.timeboxes.some((t) => t.id === created.id));

    // owner requests extension via workflow, web must validate approved strictly
    wf.requestTimeboxExtension({
      id: created.id,
      caller: { role: 'plan', repo: 'repo-a' },
      minutes: 4,
      reason: 'long task',
    });
    assert.equal(
      (await postRaw('/api/timeboxes/approve-extension', JSON.stringify({ id: created.id })))
        .status,
      400,
    );
    assert.equal(
      (
        await postRaw(
          '/api/timeboxes/approve-extension',
          JSON.stringify({ id: created.id, approved: 'false' }),
        )
      ).status,
      400,
    );
    assert.equal(wf.getTimebox(created.id).extension_request?.minutes, 4);
    const approved = await post('/api/timeboxes/approve-extension', {
      id: created.id,
      approved: true,
    });
    assert.equal(approved.extension_request, null);

    const pushed = await post('/api/timeboxes/push', { id: created.id, note: '请回报' });
    assert.ok(Array.isArray((pushed as { pushes?: unknown[] }).pushes));

    const done = await post('/api/timeboxes/done', { id: created.id });
    assert.equal(done.status, 'done');
    assert.equal(
      (await postRaw('/api/timeboxes/done', JSON.stringify({ id: created.id }))).status,
      409,
    );
  } finally {
    await server.close();
  }
});
