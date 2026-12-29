import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkAcl } from '../src/core/acl.js';
import { actorKey, actorMatches, parseActor } from '../src/core/actors.js';
import {
  findRootDetailed,
  loadConfig,
  normalizeOrca,
  saveConfig,
  writeRootPointer,
} from '../src/core/config.js';
import { excludeFromGit, init } from '../src/core/init.js';
import { OrcaAgentRegistry } from '../src/core/orca.js';
import type { OrcaConfig } from '../src/core/types.js';
import { Workflow } from '../src/core/workflow.js';
import { buildTools, invokeTool } from '../src/mcp/server.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function withEnvAsync<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const FAKE_ORCA = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const log = process.env.FAKE_ORCA_LOG;
if (log) fs.appendFileSync(log, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
const has = (s) => args.includes(s);
const after = (s) => args[args.indexOf(s) + 1];
const out = (obj) => { process.stdout.write(JSON.stringify(obj)); process.exit(0); };
if (has('--version')) { process.stdout.write('1.4.304\\n'); process.exit(0); }
if (args[0] === 'agent' && args[1] === 'list') {
  out({ ok: true, result: { agents: [{ paneKey: process.env.FAKE_PANE || 'pane-1', orcaSessionId: 'sess-1', kind: 'chat' }] } });
}
if (args[0] === 'worktree' && args[1] === 'ps') out({ ok: true, result: { worktrees: [] } });
if (args[0] === 'repo' && args[1] === 'list') {
  out({ ok: true, result: { repos: [{ id: 'orca-repo-1', path: process.env.FAKE_REPO_PATH }] } });
}
if (args[0] === 'orchestration' && args[1] === 'send') {
  const to = after('--to') || '';
  if (process.env.FAKE_FAIL_DISPATCH === '1' && to.startsWith('dispatch:')) {
    process.stderr.write('error: dispatch_inactive: Dispatch is completed');
    process.exit(1);
  }
  if (process.env.FAKE_SEND_FAIL) {
    process.stderr.write(process.env.FAKE_SEND_FAIL);
    process.exit(1);
  }
  const result = { messageId: 'orca-msg-1' };
  if (process.env.FAKE_SEND_HELD) result.warnings = [{ code: 'recipient_delivery_held' }];
  out({ ok: true, result });
}
if (args[0] === 'orchestration' && args[1] === 'reply') out({ ok: true });
if (args[0] === 'orchestration' && args[1] === 'worker-start') {
  out({ ok: true, result: { dispatchId: 'd-fake-1', runId: 'run-fake-1', launch: { outcome: { kind: 'terminal', handle: 'term_fake_1' } } } });
}
if (args[0] === 'orchestration' && args[1] === 'worker-stop') {
  const mark = process.env.FAKE_STOP_MARK;
  if (mark) fs.appendFileSync(mark, (after('--dispatch') || '') + '\\n');
  out({ ok: true, result: { dispatch: after('--dispatch') } });
}
if (args[0] === 'orchestration' && args[1] === 'worker-show') {
  const d = after('--dispatch');
  const live = (process.env.FAKE_LIVE_DISPATCH || '').split(',').filter(Boolean).includes(d);
  out({ ok: true, result: { worker: { state: live ? 'working' : (process.env.FAKE_WORKER_STATE || 'stopped'), liveness: live ? 'live' : 'unverifiable' } } });
}
if (args[0] === 'terminal' && args[1] === 'rename') out({ ok: true, result: { renamed: true } });
if (args[0] === 'chat' && args[1] === 'rename') out({ ok: true, result: { renamed: true } });
if (args[0] === 'orchestration' && args[1] === 'worker-list') {
  out({ ok: true, result: { workers: process.env.FAKE_WORKERS ? JSON.parse(process.env.FAKE_WORKERS) : [] } });
}
if (args[0] === 'orchestration' && args[1] === 'worker-release') {
  const d = after('--dispatch') || '';
  const ready = (process.env.FAKE_READY_RELEASE || '').split(',').filter(Boolean);
  const mark = process.env.FAKE_STOP_MARK;
  const stopped = Boolean(mark && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8').split('\\n').includes(d));
  if (ready.includes(d) && !stopped) {
    process.stderr.write('error: dispatch_inactive: Dispatch ' + d + ' is ready; only a settled worker can release. Use worker-stop to cancel an active worker.');
    process.exit(1);
  }
  out({ ok: true, result: { released: true } });
}
if (args[0] === 'worktree' && args[1] === 'create') {
  out({ ok: true, result: { worktree: { id: 'orca-repo-1::' + process.env.FAKE_WORKTREE_PATH, path: process.env.FAKE_WORKTREE_PATH, branch: after('--branch') } } });
}
if (args[0] === 'worktree' && args[1] === 'rm') out({ ok: true, result: { removed: true } });
out({ ok: false, error: { message: 'unknown fake command ' + args.join(' ') } });
`;

function fakeOrca(dir: string): string {
  const p = path.join(dir, 'orca-fake');
  fs.writeFileSync(p, FAKE_ORCA, { mode: 0o755 });
  return p;
}

function repoFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-orca-'));
  const repoAbs = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(repoAbs, 'docs'), { recursive: true });
  fs.writeFileSync(
    path.join(repoAbs, 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n| M2 | second |\n',
  );
  const todo = (id: string, file: string) => `# TODO-${id}: ${id}

> 状态：待实现　受验 SHA：实现完成后回填

## 0. 边界

- **影响文件**：
  - \`${file}\`

## 3. 验收标准（可执行）

- [ ] echo 通过

- **回归命令**：\`true\`
`;
  fs.writeFileSync(path.join(repoAbs, 'TODO-M1.md'), todo('M1', 'src/m1.txt'));
  fs.writeFileSync(path.join(repoAbs, 'TODO-M2.md'), todo('M2', 'src/m2.txt'));
  fs.mkdirSync(path.join(repoAbs, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repoAbs, 'src/m1.txt'), 'm1\n');
  fs.writeFileSync(path.join(repoAbs, 'src/m2.txt'), 'm2\n');
  git(repoAbs, ['init', '-q']);
  git(repoAbs, ['config', 'user.email', 't@example.com']);
  git(repoAbs, ['config', 'user.name', 't']);
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'init']);
  init({ root, program: 'orca-test', repos: ['repo-a'], adopt: true });
  const cfg = loadConfig(root);
  if (cfg) {
    cfg.orca = { enabled: true, tdd: true };
    saveConfig(root, cfg);
  }
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'scaffold']);
  return { root, repoAbs };
}

/** TDD is the 1.14 default; these lane tests pin it explicitly. */
function enableTdd(root: string) {
  const cfg = loadConfig(root);
  if (!cfg) throw new Error(`enableTdd: no config at ${root}`);
  cfg.orca = { ...(cfg.orca || {}), enabled: true, tdd: true };
  saveConfig(root, cfg);
}

function addLane(wf: Workflow, root: string, repoAbs: string, milestone: string) {
  const laneAbs = path.join(root, `lane-${milestone.toLowerCase()}`);
  git(repoAbs, ['worktree', 'add', '-q', '-b', `mpt/test-${milestone}`, laneAbs, 'HEAD']);
  writeRootPointer(laneAbs, root);
  excludeFromGit(laneAbs, ['.mpt-root', '.mpt-lane.json', '.mcp.json', '.claude/settings.json']);
  return wf.lanes.create({
    lane_id: `repo-a-${milestone}-test`,
    repo: 'repo-a',
    milestone,
    actor: `todo@repo-a/${milestone}`,
    worktree_abs: laneAbs,
    branch: `mpt/test-${milestone}`,
    base_head: git(repoAbs, ['rev-parse', 'HEAD']).trim(),
    state: 'active',
  });
}

test('lane actor keys and repo-level fan-out matching', () => {
  assert.equal(actorKey({ role: 'todo', repo: 'repo-a', lane: 'M3' }), 'todo@repo-a/M3');
  assert.deepEqual(parseActor('todo@repo-a/M3'), { role: 'todo', repo: 'repo-a', lane: 'M3' });
  assert.equal(
    actorMatches({ role: 'todo', repo: 'repo-a' }, { role: 'todo', repo: 'repo-a', lane: 'M3' }),
    true,
  );
  assert.equal(
    actorMatches(
      { role: 'todo', repo: 'repo-a', lane: 'M3' },
      { role: 'todo', repo: 'repo-a', lane: 'M4' },
    ),
    false,
  );
});

test('.mpt-root points at the umbrella and a broken pointer fails closed', () => {
  const { root, repoAbs } = repoFixture();
  const laneAbs = path.join(root, 'lane');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'point-test', laneAbs, 'HEAD']);
  writeRootPointer(laneAbs, root);
  assert.equal(findRootDetailed(laneAbs).root, fs.realpathSync(root));
  fs.writeFileSync(path.join(laneAbs, '.mpt-root'), JSON.stringify({ root: '/no/such/root' }));
  const broken = findRootDetailed(laneAbs);
  assert.equal(broken.root, null);
  assert.match(broken.error || '', /program\.yaml/);
});

test('lane ACL: lane files are repo scope, metadata is denied', () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  const repos = wf.pathRefs();
  const allowed = checkAcl(
    'todo',
    path.join(lane.worktree_abs, 'src/m1.txt'),
    root,
    'repo-a',
    lane.worktree_abs,
    repos,
  );
  assert.equal(allowed.allowed, true, allowed.reason);
  const meta = checkAcl(
    'todo',
    path.join(lane.worktree_abs, '.mpt-root'),
    root,
    'repo-a',
    lane.worktree_abs,
    repos,
  );
  assert.equal(meta.allowed, false);
  const canonical = checkAcl(
    'todo',
    path.join(repoAbs, 'src/m1.txt'),
    root,
    'repo-a',
    lane.worktree_abs,
    repos,
  );
  assert.equal(canonical.allowed, false);
});

test('lane lifecycle: claim/evidence/accept/commit happen inside the lane', async () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  const canonicalTodo = fs.readFileSync(path.join(repoAbs, 'TODO-M1.md'), 'utf8');

  const claim = wf.claim('repo-a', 'M1', 'todo');
  assert.equal(claim.status, 'implementing');
  assert.equal(wf.gitInfoFor(lane.worktree_abs).dirty, true);
  assert.equal(fs.readFileSync(path.join(repoAbs, 'TODO-M1.md'), 'utf8'), canonicalTodo);

  await wf.runEvidence({
    repoId: 'repo-a',
    milestone: 'M1',
    command: 'true',
    role: 'todo',
  });
  const done = wf.complete('repo-a', 'M1', 'todo');
  assert.equal(done.status, 'review');

  const accepted = wf.accept('repo-a', 'M1', 'plan');
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.lane?.lane_id, lane.lane_id);

  const request = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat(M1): lane work',
    role: 'todo',
    milestone: 'M1',
  });
  assert.equal(request.approval.lane_id, lane.lane_id);
  assert.equal(request.approval.worktree_abs, lane.worktree_abs);
  assert.ok(
    request.approval.worktree_id === undefined || typeof request.approval.worktree_id === 'string',
  );

  wf.approve(request.approval.id, 'user');
  const committed = wf.commitApproved({
    repoId: 'repo-a',
    approvalId: request.approval.id,
    role: 'user',
  });
  assert.ok(committed.head);
  assert.equal(wf.gitInfoFor(repoAbs).head, git(repoAbs, ['rev-parse', 'HEAD']).trim());
  const laneHead = git(lane.worktree_abs, ['rev-parse', 'HEAD']).trim();
  assert.equal(laneHead, committed.head);
  assert.match(git(lane.worktree_abs, ['log', '-1', '--format=%B']), /Mpt-Lane: repo-a-M1-test/);
  assert.equal(wf.lanes.get(lane.lane_id)?.state, 'committed');

  const merged = wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id });
  assert.equal(merged.state, 'released');
  assert.ok(merged.merged_sha);
  assert.equal(fs.existsSync(lane.worktree_abs), false);
});

test('lane_merge release=false keeps the merged lane worktree', async () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  wf.claim('repo-a', 'M1', 'todo');
  await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
  wf.complete('repo-a', 'M1', 'todo');
  wf.accept('repo-a', 'M1', 'plan');
  const req = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat(M1): keep lane',
    role: 'todo',
    milestone: 'M1',
  });
  wf.approve(req.approval.id, 'user');
  wf.commitApproved({ repoId: 'repo-a', approvalId: req.approval.id, role: 'user' });
  const kept = wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id, release: false });
  assert.equal(kept.state, 'merged');
  assert.ok(fs.existsSync(lane.worktree_abs));
  // A repeated merge with the default releases the retained lane.
  const released = wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id });
  assert.equal(released.state, 'released');
  assert.equal(fs.existsSync(lane.worktree_abs), false);
});

test('housekeeping releases leftover merged lanes', () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  const head = git(repoAbs, ['rev-parse', 'HEAD']).trim();
  wf.lanes.update(lane.lane_id, { state: 'merged', merged_sha: head });
  const dry = wf.housekeeping(false, 'main');
  assert.deepEqual(dry.mergedLanes, [lane.lane_id]);
  assert.ok(fs.existsSync(lane.worktree_abs));
  const applied = wf.housekeeping(true, 'main');
  assert.deepEqual(applied.released, [lane.lane_id]);
  assert.equal(wf.lanes.get(lane.lane_id)?.state, 'released');
  assert.equal(fs.existsSync(lane.worktree_abs), false);
  assert.throws(() => wf.housekeeping(true, 'todo'), /main\/user/);
});

test('housekeeping releases a merged lane whose worktree is already gone', () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  const head = git(repoAbs, ['rev-parse', 'HEAD']).trim();
  wf.lanes.update(lane.lane_id, { state: 'merged', merged_sha: head });
  // Simulate Orca's own cleanup having removed the worktree directory first.
  fs.rmSync(lane.worktree_abs, { recursive: true, force: true });
  const applied = wf.housekeeping(true, 'main');
  assert.deepEqual(applied.released, [lane.lane_id]);
  assert.equal(wf.lanes.get(lane.lane_id)?.state, 'released');
});

test('lane_merge requires a regression command unless forced', () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  const laneTodo = path.join(lane.worktree_abs, 'TODO-M1.md');
  fs.writeFileSync(
    laneTodo,
    fs.readFileSync(laneTodo, 'utf8').replace(/\n- \*\*回归命令\*\*：`true`\n/, '\n'),
  );
  wf.lanes.update(lane.lane_id, {
    state: 'committed',
    committed_sha: git(repoAbs, ['rev-parse', 'HEAD']).trim(),
  });
  assert.throws(() => wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id }), /回归命令/);
  const merged = wf.laneMerge({
    caller: { role: 'user' },
    laneId: lane.lane_id,
    force: true,
  });
  // The lane worktree has an uncommitted TODO edit, so auto-release skips it.
  assert.equal(merged.state, 'merged');
});

test('two lanes in one repo are visible as a state overlay', () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  addLane(wf, root, repoAbs, 'M1');
  addLane(wf, root, repoAbs, 'M2');
  const st = wf.repoState('repo-a');
  assert.equal(st.lanes?.length, 2);
  assert.equal(st.milestones.find((m) => m.id === 'M1')?.lane?.lane_id, 'repo-a-M1-test');
  assert.equal(st.milestones.find((m) => m.id === 'M2')?.lane?.lane_id, 'repo-a-M2-test');
});

test('Orca identity and mail use the fake CLI without shell interpolation', async () => {
  const { root, repoAbs } = repoFixture();
  const log = path.join(root, 'orca.log');
  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      ORCA_TERMINAL_HANDLE: undefined,
      ORCA_AGENT_PANE: 'pane-1',
      ORCA_PANE_KEY: undefined,
      FAKE_ORCA_LOG: log,
      FAKE_PANE: 'pane-1',
      FAKE_REPO_PATH: repoAbs,
    },
    async () => {
      const wf = new Workflow(root);
      const identity = wf.orcaIdentity();
      assert.equal(identity?.mailbox, 'orca_session_id:sess-1');
      wf.registerBinding({
        actor: { role: 'plan', repo: 'repo-a' },
        mailbox: identity?.mailbox,
        session: 'sess-plan',
      });
      const { message } = wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a', lane: 'M1' },
        to: { role: 'plan', repo: 'repo-a' },
        kind: 'alert',
        subject: 'need review',
        body: 'please check $(rm -rf /)',
      });
      const delivery = wf.deliverMessage(message);
      assert.equal(delivery?.state, 'delivered');
      const args = fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).args as string[]);
      const send = args.find((a) => a[0] === 'orchestration' && a[1] === 'send');
      assert.ok(send);
      assert.ok(send.includes('--body-file'));
      assert.ok(send.includes('--environment'));
      assert.equal(send[send.indexOf('--to') + 1], 'orca_session_id:sess-1');
    },
  );
});

test('mail falls back to the terminal when the dispatch is dead', async () => {
  const { root, repoAbs } = repoFixture();
  const log = path.join(root, 'orca.log');
  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      ORCA_TERMINAL_HANDLE: undefined,
      FAKE_ORCA_LOG: log,
      FAKE_REPO_PATH: repoAbs,
      FAKE_LIVE_DISPATCH: 'other-live',
    },
    async () => {
      const wf = new Workflow(root);
      wf.registerBinding({
        actor: { role: 'plan', repo: 'repo-a' },
        mailbox: 'term_live',
        dispatch: 'd-dead',
        session: 'sess-plan',
      });
      const { message } = wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a' },
        to: { role: 'plan', repo: 'repo-a' },
        kind: 'alert',
        subject: 'status',
      });
      const delivery = wf.deliverMessage(message);
      assert.equal(delivery?.state, 'delivered');
      assert.equal(delivery?.mailbox, 'term_live');
      const calls = fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).args as string[]);
      const send = calls.find((a) => a[0] === 'orchestration' && a[1] === 'send');
      assert.equal(send?.[send.indexOf('--to') + 1], 'term_live');
      assert.equal(send?.[send.indexOf('--type') + 1], 'status');
    },
  );
});

test('mail prefers a live dispatch and uses question for blocking alerts', async () => {
  const { root, repoAbs } = repoFixture();
  const log = path.join(root, 'orca.log');
  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      ORCA_TERMINAL_HANDLE: undefined,
      FAKE_ORCA_LOG: log,
      FAKE_REPO_PATH: repoAbs,
      FAKE_LIVE_DISPATCH: 'd-live',
    },
    async () => {
      const wf = new Workflow(root);
      wf.registerBinding({
        actor: { role: 'plan', repo: 'repo-a' },
        mailbox: 'term_live',
        dispatch: 'd-live',
        session: 'sess-plan',
      });
      const { message } = wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a' },
        to: { role: 'plan', repo: 'repo-a' },
        kind: 'alert',
        subject: 'blocked',
        blocking: true,
      });
      const delivery = wf.deliverMessage(message);
      assert.equal(delivery?.state, 'delivered');
      assert.equal(delivery?.mailbox, 'dispatch:d-live');
      const calls = fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).args as string[]);
      const send = calls.find((a) => a[0] === 'orchestration' && a[1] === 'send');
      assert.equal(send?.[send.indexOf('--to') + 1], 'dispatch:d-live');
      assert.equal(send?.[send.indexOf('--type') + 1], 'question');
    },
  );
});

test('a failed dispatch send falls back to the terminal mailbox', async () => {
  const { root, repoAbs } = repoFixture();
  const log = path.join(root, 'orca.log');
  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      ORCA_TERMINAL_HANDLE: undefined,
      FAKE_ORCA_LOG: log,
      FAKE_REPO_PATH: repoAbs,
      FAKE_LIVE_DISPATCH: 'd-live',
      FAKE_FAIL_DISPATCH: '1',
    },
    async () => {
      const wf = new Workflow(root);
      wf.registerBinding({
        actor: { role: 'plan', repo: 'repo-a' },
        mailbox: 'term_live',
        dispatch: 'd-live',
        session: 'sess-plan',
      });
      const { message } = wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a' },
        to: { role: 'plan', repo: 'repo-a' },
        kind: 'alert',
        subject: 'status',
      });
      const delivery = wf.deliverMessage(message);
      assert.equal(delivery?.state, 'delivered');
      assert.equal(delivery?.mailbox, 'term_live');
      assert.equal(delivery?.fallback_from, 'dispatch:d-live');
      assert.match(delivery?.error ?? '', /dispatch_inactive/);
    },
  );
});

test('held receipts are recorded and status mail is not auto-replied', async () => {
  const { root, repoAbs } = repoFixture();
  const log = path.join(root, 'orca.log');
  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      ORCA_TERMINAL_HANDLE: undefined,
      FAKE_ORCA_LOG: log,
      FAKE_REPO_PATH: repoAbs,
      FAKE_SEND_HELD: '1',
    },
    async () => {
      const wf = new Workflow(root);
      wf.registerBinding({
        actor: { role: 'plan', repo: 'repo-a' },
        mailbox: 'term_live',
        session: 'sess-plan',
      });
      const { message } = wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a' },
        to: { role: 'plan', repo: 'repo-a' },
        kind: 'alert',
        subject: 'status',
      });
      const delivery = wf.deliverMessage(message);
      assert.equal(delivery?.state, 'delivered');
      assert.equal(delivery?.held, true);
      assert.equal(delivery?.receipt, 'held');
      const stored = wf.msgs.get(message.id);
      assert.ok(stored);
      stored.ack_note = 'handled';
      assert.equal(wf.replyDelivery(stored), false);
      const calls = fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).args as string[]);
      assert.equal(
        calls.some((a) => a[0] === 'orchestration' && a[1] === 'reply'),
        false,
      );
    },
  );
});

test('agent_spawn authority and dry-run brief', () => {
  const { root, repoAbs } = repoFixture();
  const cli = fakeOrca(root);
  withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
    },
    () => {
      const wf = new Workflow(root);
      // main has full permissions and can spawn any worker role directly.
      const mainDry = wf.spawnAgent({
        caller: { role: 'main' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
        redReviewed: true,
        dryRun: true,
      });
      assert.equal(mainDry.dryRun, true);
      assert.match(mainDry.brief, /bootstrap\(role="todo", repo="repo-a", milestone="M1"/);
      const dry = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
        redReviewed: true,
        dryRun: true,
      });
      assert.equal(dry.dryRun, true);
      assert.match(dry.brief, /bootstrap\(role="todo", repo="repo-a", milestone="M1"/);
      assert.match(dry.brief, /milestone_complete/);
      assert.match(dry.brief, /worker_done/);
      assert.match(dry.brief, /不要用 wait_message/);
    },
  );
});

test('test role writes tests but not source, and TDD hands the lane over', async () => {
  const { root, repoAbs } = repoFixture();
  enableTdd(root);
  const cli = fakeOrca(root);
  const laneAbs = path.join(root, 'tdd-lane');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'tdd-lane', laneAbs, 'HEAD']);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
      FAKE_WORKTREE_PATH: laneAbs,
    },
    async () => {
      const wf = new Workflow(root);
      // test ACL
      const repos = wf.pathRefs();
      const testFile = checkAcl(
        'test',
        path.join(laneAbs, 'tests/m1.test.ts'),
        root,
        'repo-a',
        laneAbs,
        repos,
      );
      assert.equal(testFile.allowed, true, testFile.reason);
      const source = checkAcl(
        'test',
        path.join(laneAbs, 'src/m1.txt'),
        root,
        'repo-a',
        laneAbs,
        repos,
      );
      assert.equal(source.allowed, false);

      const red = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'test',
        repoId: 'repo-a',
        milestone: 'M1',
        tddPhase: 'red',
      });
      assert.ok(red.lane);
      assert.equal(red.lane?.tdd_phase, 'red');
      assert.equal(red.lane?.actor, 'test@repo-a/M1');
      assert.match(
        wf
          .programStatus()
          .next.map((n) => n.action)
          .join('\n'),
        /spawn todo/,
      );

      await wf.runEvidence({
        repoId: 'repo-a',
        milestone: 'M1',
        command: 'false',
        role: 'test',
      });
      const handoffFile = path.join(laneAbs, 'docs/milestones/M1/handoff.md');
      assert.ok(fs.existsSync(handoffFile), 'red evidence writes the TDD handoff');
      assert.match(fs.readFileSync(handoffFile, 'utf8'), /red evidence: E1/);
      // The red handoff must be reviewed before green: no flag, no spawn.
      assert.throws(
        () =>
          wf.spawnAgent({
            caller: { role: 'plan', repo: 'repo-a' },
            role: 'todo',
            repoId: 'repo-a',
            milestone: 'M1',
          }),
        /red_reviewed/,
      );
      const green = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
        redReviewed: true,
      });
      assert.equal(green.lane?.lane_id, red.lane?.lane_id);
      assert.equal(green.lane?.tdd_phase, 'green');
      assert.equal(green.lane?.actor, 'todo@repo-a/M1');

      wf.claim('repo-a', 'M1', 'todo');
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
      wf.complete('repo-a', 'M1', 'todo');
      assert.match(
        wf
          .programStatus()
          .next.map((n) => n.action)
          .join('\n'),
        /spawn test（verify）/,
      );

      const verify = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'test',
        repoId: 'repo-a',
        milestone: 'M1',
        tddPhase: 'verify',
      });
      assert.equal(verify.lane?.tdd_phase, 'verify');
      assert.equal(verify.lane?.actor, 'test@repo-a/M1');
      assert.match(
        wf
          .programStatus()
          .next.map((n) => n.action)
          .join('\n'),
        /验收\/打回/,
      );

      await wf.runEvidence({
        repoId: 'repo-a',
        milestone: 'M1',
        command: 'true',
        role: 'test',
      });
      const accepted = wf.accept('repo-a', 'M1', 'plan');
      assert.equal(accepted.status, 'accepted');
      assert.match(
        wf
          .programStatus()
          .next.map((n) => n.action)
          .join('\n'),
        /请 todo 提交/,
      );
      assert.match(
        wf
          .programStatus()
          .next.map((n) => n.action)
          .join('\n'),
        /评审并 commit/,
      );
      const commit = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
        tddPhase: 'commit',
      });
      assert.equal(commit.lane?.tdd_phase, 'commit');
      assert.equal(commit.lane?.actor, 'todo@repo-a/M1');
    },
  );
});

test('TDD handoff pins test hashes and only a plan note accepts drift', async () => {
  const { root, repoAbs } = repoFixture();
  enableTdd(root);
  // The TODO declares the test path so the handoff can pin it.
  fs.mkdirSync(path.join(repoAbs, 'tests'), { recursive: true });
  const todoText = fs
    .readFileSync(path.join(repoAbs, 'TODO-M1.md'), 'utf8')
    .replace('  - `src/m1.txt`', '  - `src/m1.txt`\n  - `tests/m1.test.ts`');
  fs.writeFileSync(path.join(repoAbs, 'TODO-M1.md'), todoText);
  fs.writeFileSync(path.join(repoAbs, 'tests/m1.test.ts'), 'test("red");\n');
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'declare test file']);

  const cli = fakeOrca(root);
  const laneAbs = path.join(root, 'handoff-lane');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'handoff-lane', laneAbs, 'HEAD']);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
      FAKE_WORKTREE_PATH: laneAbs,
    },
    async () => {
      const wf = new Workflow(root);
      const red = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'test',
        repoId: 'repo-a',
        milestone: 'M1',
        tddPhase: 'red',
      });
      assert.ok(red.lane);
      // The test worker writes the red tests and records the failing evidence.
      fs.writeFileSync(path.join(laneAbs, 'tests/m1.test.ts'), 'test("red");\n');
      await wf.runEvidence({
        repoId: 'repo-a',
        milestone: 'M1',
        command: 'exit 1',
        role: 'test',
      });
      const handoffFile = path.join(laneAbs, 'docs/milestones/M1/handoff.md');
      const handoff = fs.readFileSync(handoffFile, 'utf8');
      assert.match(handoff, /tests\/m1\.test\.ts/);
      assert.match(handoff, /red evidence: E1/);

      // todo rewrites a test: handoff rejects the green handoff.
      fs.writeFileSync(path.join(laneAbs, 'tests/m1.test.ts'), 'test("changed");\n');
      assert.throws(
        () =>
          wf.spawnAgent({
            caller: { role: 'plan', repo: 'repo-a' },
            role: 'todo',
            repoId: 'repo-a',
            milestone: 'M1',
            redReviewed: true,
          }),
        /handoff 校验失败/,
      );
      const green = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
        redReviewed: true,
        handoffNote: 'plan 同意测试调整',
      });
      assert.equal(green.lane?.tdd_phase, 'green');
      assert.match(fs.readFileSync(handoffFile, 'utf8'), /plan 同意测试调整/);

      wf.claim('repo-a', 'M1', 'todo');
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
      wf.complete('repo-a', 'M1', 'todo');

      // A later rewrite is also caught before verify.
      fs.writeFileSync(path.join(laneAbs, 'tests/m1.test.ts'), 'test("verify");\n');
      assert.throws(
        () =>
          wf.spawnAgent({
            caller: { role: 'plan', repo: 'repo-a' },
            role: 'test',
            repoId: 'repo-a',
            milestone: 'M1',
            tddPhase: 'verify',
          }),
        /handoff 校验失败/,
      );
      const verify = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'test',
        repoId: 'repo-a',
        milestone: 'M1',
        tddPhase: 'verify',
        handoffNote: 'verify 前确认测试调整',
      });
      assert.equal(verify.lane?.tdd_phase, 'verify');
    },
  );
});

test('TDD milestone_accept(force) requires a note and records the override', async () => {
  const { root, repoAbs } = repoFixture();
  enableTdd(root);
  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
    },
    async () => {
      const wf = new Workflow(root);
      const lane = addLane(wf, root, repoAbs, 'M1');
      wf.lanes.update(lane.lane_id, { tdd_phase: 'green' });
      wf.claim('repo-a', 'M1', 'todo');
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
      wf.complete('repo-a', 'M1', 'todo');
      await new Promise((r) => setTimeout(r, 5));
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'test' });

      assert.throws(() => wf.accept('repo-a', 'M1', 'plan', { force: true }), /必须填写 note/);
      const accepted = wf.accept('repo-a', 'M1', 'plan', {
        force: true,
        note: '紧急发布，证据已人工复核',
      });
      assert.equal(accepted.status, 'accepted');
      const text = fs.readFileSync(path.join(lane.worktree_abs, 'TODO-M1.md'), 'utf8');
      assert.match(text, /force: true/);
      assert.match(text, /紧急发布，证据已人工复核/);
    },
  );
});

test('TDD defaults on, global off wins, and a TODO tdd:false opts out', () => {
  const { root, repoAbs } = repoFixture();
  const cli = fakeOrca(root);
  const configure = (orca: OrcaConfig) => {
    const cfg = loadConfig(root);
    if (!cfg) throw new Error('missing config');
    cfg.orca = orca;
    saveConfig(root, cfg);
  };
  const m1Actions = (wf: Workflow) =>
    wf
      .programStatus()
      .next.filter((n) => n.milestone === 'M1')
      .map((n) => n.action)
      .join('\n');

  withEnv({ MPT_NO_ORCA: undefined, ORCA_CLI_COMMAND: cli, FAKE_REPO_PATH: repoAbs }, () => {
    // normalizeOrca defaults tdd on, and an explicit false stays false.
    assert.equal(normalizeOrca({ enabled: true })?.tdd, true);
    assert.equal(normalizeOrca({ enabled: true, tdd: false })?.tdd, false);

    // Default on (tdd omitted in program.yaml).
    configure({ enabled: true });
    let wf = new Workflow(root);
    assert.match(m1Actions(wf), /spawn test（red）M1/);
    assert.throws(
      () =>
        wf.spawnAgent({
          caller: { role: 'plan', repo: 'repo-a' },
          role: 'todo',
          repoId: 'repo-a',
          milestone: 'M1',
          dryRun: true,
        }),
      /red_reviewed/,
    );

    // Global off still disables everything.
    configure({ enabled: true, tdd: false });
    wf = new Workflow(root);
    const off = wf.spawnAgent({
      caller: { role: 'plan', repo: 'repo-a' },
      role: 'todo',
      repoId: 'repo-a',
      milestone: 'M1',
      dryRun: true,
    });
    assert.doesNotMatch(off.brief, /TDD green 阶段/);
    assert.match(m1Actions(wf), /claim 并实现 M1/);

    // A TODO-level opt-out works without a content heuristic.
    configure({ enabled: true });
    const todoPath = path.join(repoAbs, 'TODO-M1.md');
    fs.writeFileSync(todoPath, `---\ntdd: false\n---\n${fs.readFileSync(todoPath, 'utf8')}`);
    wf = new Workflow(root);
    assert.match(m1Actions(wf), /claim 并实现 M1/);
    assert.doesNotMatch(m1Actions(wf), /spawn test（red）/);
    const perTodoOff = wf.spawnAgent({
      caller: { role: 'plan', repo: 'repo-a' },
      role: 'todo',
      repoId: 'repo-a',
      milestone: 'M1',
      dryRun: true,
    });
    assert.doesNotMatch(perTodoOff.brief, /TDD green 阶段/);
  });
});

test('ops repos are TDD-exempt unless the TODO explicitly requests it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-ops-tdd-'));
  const ops = path.join(root, 'ops');
  fs.mkdirSync(path.join(ops, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(ops, 'PLAN.md'),
    '# PLAN: ops\n\n| M | 名称 |\n|---|---|\n| M1 | deploy |\n',
  );
  const todoBase = `# TODO-M1: deploy

> 状态：待实现

- **影响文件**：
  - \`src/run.sh\`

## 验收标准

- [ ] true
`;
  fs.writeFileSync(path.join(ops, 'TODO-M1.md'), todoBase);
  fs.writeFileSync(path.join(ops, 'src/run.sh'), '#!/bin/sh\n');
  git(ops, ['init', '-q']);
  git(ops, ['config', 'user.email', 't@example.com']);
  git(ops, ['config', 'user.name', 't']);
  git(ops, ['add', '-A']);
  git(ops, ['commit', '-qm', 'init']);
  init({ root, program: 'ops-tdd', repos: ['ops'], adopt: true });
  const cfg = loadConfig(root);
  if (!cfg) throw new Error('missing config');
  cfg.orca = { enabled: true, tdd: true };
  saveConfig(root, cfg);

  const m1Actions = (wf: Workflow) =>
    wf
      .programStatus()
      .next.filter((n) => n.milestone === 'M1')
      .map((n) => n.action)
      .join('\n');

  withEnv({ MPT_NO_ORCA: undefined, ORCA_CLI_COMMAND: fakeOrca(root) }, () => {
    let wf = new Workflow(root);
    assert.match(m1Actions(wf), /claim 并实现 M1/);
    assert.doesNotMatch(m1Actions(wf), /spawn test（red）/);

    fs.writeFileSync(path.join(ops, 'TODO-M1.md'), `---\ntdd: true\n---\n${todoBase}`);
    wf = new Workflow(root);
    assert.match(m1Actions(wf), /spawn test（red）/);
  });
});

test('milestone_reject resets a TDD lane to green for the same todo worker', async () => {
  const { root, repoAbs } = repoFixture();
  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
    },
    async () => {
      const wf = new Workflow(root);
      const lane = addLane(wf, root, repoAbs, 'M1');
      wf.lanes.update(lane.lane_id, { tdd_phase: 'verify' });
      wf.claim('repo-a', 'M1', 'todo');
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
      wf.complete('repo-a', 'M1', 'todo');
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'test' });

      const rejected = wf.reject('repo-a', 'M1', 'plan', '实现与验收标准不符');
      assert.equal(rejected.status, 'rejected');
      const updated = wf.lanes.get(lane.lane_id);
      assert.equal(updated?.state, 'active');
      assert.equal(updated?.tdd_phase, 'green');
    },
  );
});

test('TDD accept re-verifies test hashes and refuses drift unless forced', async () => {
  const { root, repoAbs } = repoFixture();
  fs.mkdirSync(path.join(repoAbs, 'tests'), { recursive: true });
  const todoText = fs
    .readFileSync(path.join(repoAbs, 'TODO-M1.md'), 'utf8')
    .replace('  - `src/m1.txt`', '  - `src/m1.txt`\n  - `tests/m1.test.ts`');
  fs.writeFileSync(path.join(repoAbs, 'TODO-M1.md'), todoText);
  fs.writeFileSync(path.join(repoAbs, 'tests/m1.test.ts'), 'test("red");\n');
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'declare test file']);

  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
    },
    async () => {
      const wf = new Workflow(root);
      const lane = addLane(wf, root, repoAbs, 'M1');
      wf.lanes.update(lane.lane_id, { tdd_phase: 'red' });
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'exit 1', role: 'test' });
      const handoffFile = path.join(lane.worktree_abs, 'docs/milestones/M1/handoff.md');
      assert.ok(fs.existsSync(handoffFile), 'red evidence pins the tests');

      wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
        redReviewed: true,
      });
      wf.claim('repo-a', 'M1', 'todo');
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
      wf.complete('repo-a', 'M1', 'todo');
      wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'test',
        repoId: 'repo-a',
        milestone: 'M1',
        tddPhase: 'verify',
      });
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'test' });

      // Drift after verify: accept is refused unless plan force-accepts.
      fs.writeFileSync(path.join(lane.worktree_abs, 'tests/m1.test.ts'), 'test("drift");\n');
      assert.throws(() => wf.accept('repo-a', 'M1', 'plan'), /handoff 校验失败|force=true/);

      const accepted = wf.accept('repo-a', 'M1', 'plan', {
        force: true,
        note: '测试调整已人工确认',
      });
      assert.equal(accepted.status, 'accepted');
      const handoff = fs.readFileSync(handoffFile, 'utf8');
      assert.match(handoff, /测试调整已人工确认/);
      assert.match(handoff, /tests\/m1\.test\.ts/);
    },
  );
});

test('agent_spawn creates a lane and starts a fake worker; agent_stop stops it', () => {
  const { root, repoAbs } = repoFixture();
  const cli = fakeOrca(root);
  const callLog = path.join(root, 'orca-calls.jsonl');
  const laneAbs = path.join(root, 'fake-lane');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'fake-lane', laneAbs, 'HEAD']);
  withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
      FAKE_WORKTREE_PATH: laneAbs,
      FAKE_ORCA_LOG: callLog,
    },
    () => {
      const wf = new Workflow(root);
      if (wf.cfg.orca) wf.cfg.orca.tdd = false;
      const res = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
      });
      assert.ok(res.lane);
      assert.equal(res.lane?.state, 'active');
      assert.equal(res.lane?.dispatch_id, 'd-fake-1');
      assert.equal(res.lane?.worktree_abs, laneAbs);
      assert.match(res.brief, new RegExp(laneAbs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.ok(fs.existsSync(path.join(laneAbs, '.mpt-root')));
      assert.ok(fs.existsSync(path.join(laneAbs, '.mpt-lane.json')));
      assert.ok(fs.existsSync(path.join(laneAbs, '.mcp.json')));

      const calls = fs
        .readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { args: string[] });
      const rename = calls.find((c) => c.args[0] === 'terminal' && c.args[1] === 'rename');
      assert.ok(rename, 'spawn names the worker tab');
      assert.equal(rename?.args[rename.args.indexOf('--title') + 1], 'repo-a · todo · M1');
      const start = calls.find(
        (c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-start',
      );
      assert.ok(start?.args.includes('--keep-open'), 'todo is long-lived for its lane');

      const stopped = wf.agentStop({
        caller: { role: 'main' },
        laneId: res.lane?.lane_id,
        reason: 'test stop',
      });
      assert.equal(stopped.stopped, true);
      assert.equal(wf.lanes.get(res.lane!.lane_id)?.state, 'stopped');
      const afterStop = fs
        .readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { args: string[] });
      const release = afterStop.find(
        (c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-release',
      );
      assert.ok(release, 'agent_stop releases the settled worker');
      assert.equal(release?.args[release.args.indexOf('--dispatch') + 1], 'd-fake-1');
    },
  );
});

test('multi-machine environment flows to worktree, worker and mail commands', () => {
  const { root, repoAbs } = repoFixture();
  const cli = fakeOrca(root);
  const callLog = path.join(root, 'orca-calls.jsonl');
  const laneAbs = path.join(root, 'remote-lane');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'remote-lane', laneAbs, 'HEAD']);
  withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
      FAKE_WORKTREE_PATH: laneAbs,
      FAKE_ORCA_LOG: callLog,
    },
    () => {
      const wf = new Workflow(root);
      if (wf.cfg.orca) wf.cfg.orca.tdd = false;
      const res = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
        environment: 'vps-1',
      });
      assert.equal(res.lane?.environment, 'vps-1');
      assert.equal(res.reservation.environment, 'vps-1');

      wf.registerBinding({
        actor: { role: 'plan', repo: 'repo-a' },
        mailbox: 'term_plan',
        environment: 'vps-1',
        session: 'sess-plan',
      });
      const { message } = wf.msgs.send({
        from: { role: 'todo', repo: 'repo-a' },
        to: { role: 'plan', repo: 'repo-a' },
        kind: 'alert',
        subject: 'remote',
      });
      assert.equal(wf.deliverMessage(message)?.state, 'delivered');

      wf.agentStop({ caller: { role: 'main' }, laneId: res.lane!.lane_id });

      const calls = fs
        .readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { args: string[] });
      const worktree = calls.find((c) => c.args[0] === 'worktree' && c.args[1] === 'create');
      assert.equal(worktree?.args[worktree.args.indexOf('--environment') + 1], 'vps-1');
      const start = calls.find(
        (c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-start',
      );
      assert.equal(start?.args[start.args.indexOf('--on') + 1], 'vps-1');
      const send = calls.find((c) => c.args[0] === 'orchestration' && c.args[1] === 'send');
      assert.equal(send?.args[send.args.indexOf('--on') + 1], 'vps-1');
      assert.equal(send?.args.includes('--environment'), false);
      const stop = calls.find((c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-stop');
      assert.equal(stop?.args[stop.args.indexOf('--on') + 1], 'vps-1');
      const release = calls.find(
        (c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-release',
      );
      assert.equal(release?.args[release.args.indexOf('--on') + 1], 'vps-1');
    },
  );
});

test('agent_status(reconcile) marks a failed worker and releases it', () => {
  const { root, repoAbs } = repoFixture();
  const cli = fakeOrca(root);
  const callLog = path.join(root, 'orca-calls.jsonl');
  const laneAbs = path.join(root, 'fake-lane-reconcile');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'fake-lane-reconcile', laneAbs, 'HEAD']);
  withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
      FAKE_WORKTREE_PATH: laneAbs,
      FAKE_ORCA_LOG: callLog,
      FAKE_WORKERS: JSON.stringify([
        {
          dispatchId: 'd-fake-1',
          state: 'failed',
          liveness: 'exited',
          attention: ['failure'],
          lastError: 'The worker agent exited',
          next: 'orca orchestration worker-release --dispatch d-fake-1',
          terminalState: 'reclaimable',
        },
        {
          dispatchId: 'd-orphan',
          state: 'failed',
          liveness: 'exited',
          attention: ['failure'],
          lastError: 'orphan worker exited',
          next: 'orca orchestration worker-release --dispatch d-orphan',
          terminalState: 'reclaimable',
        },
      ]),
    },
    () => {
      const wf = new Workflow(root);
      if (wf.cfg.orca) wf.cfg.orca.tdd = false;
      const res = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
      });
      assert.ok(res.lane);
      const text = wf.agentStatus(true, true);
      assert.match(text, /Reconciled: .*failed/);
      assert.equal(wf.lanes.get(res.lane!.lane_id)?.state, 'failed');
      assert.match(wf.lanes.get(res.lane!.lane_id)?.error ?? '', /agent exited/);
      const alerts = wf.msgs.forActor({ role: 'plan', repo: 'repo-a' });
      assert.ok(
        alerts.some((m) => /d-fake-1/.test(m.body) && /failure/.test(m.body)),
        'parent gets a failure alert',
      );
      const calls = fs
        .readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { args: string[] });
      assert.ok(
        calls.some(
          (c) =>
            c.args[0] === 'orchestration' &&
            c.args[1] === 'worker-release' &&
            c.args[c.args.indexOf('--dispatch') + 1] === 'd-fake-1',
        ),
        'failed worker is released',
      );
      assert.ok(
        calls.some(
          (c) =>
            c.args[0] === 'orchestration' &&
            c.args[1] === 'worker-release' &&
            c.args[c.args.indexOf('--dispatch') + 1] === 'd-orphan',
        ),
        'orphan reclaimable worker is released',
      );
      assert.match(text, /orphan workers released: 1/);
    },
  );
});

test('reconcile stops then releases an orphaned ready mpt worker', () => {
  const { root, repoAbs } = repoFixture();
  const cli = fakeOrca(root);
  const callLog = path.join(root, 'orca-calls.jsonl');
  const stopMark = path.join(root, 'stopped-workers.log');
  withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
      FAKE_ORCA_LOG: callLog,
      FAKE_STOP_MARK: stopMark,
      FAKE_READY_RELEASE: 'd-ready-orphan',
      FAKE_WORKERS: JSON.stringify([
        {
          dispatchId: 'd-ready-orphan',
          state: 'ready',
          liveness: 'live',
          terminalState: 'retained',
          workspace: '/tmp/mpt-repo-a-M1-old',
        },
      ]),
    },
    () => {
      const wf = new Workflow(root);
      const text = wf.agentStatus(true, true);
      assert.match(text, /orphan workers released: 1/);
      const calls = fs
        .readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { args: string[] });
      const stop = calls.find(
        (c) =>
          c.args[0] === 'orchestration' &&
          c.args[1] === 'worker-stop' &&
          c.args[c.args.indexOf('--dispatch') + 1] === 'd-ready-orphan',
      );
      assert.ok(stop, 'ready worker is stopped first');
      const releases = calls.filter(
        (c) =>
          c.args[0] === 'orchestration' &&
          c.args[1] === 'worker-release' &&
          c.args[c.args.indexOf('--dispatch') + 1] === 'd-ready-orphan',
      );
      assert.ok(releases.length >= 1, 'worker is released after stop');
    },
  );
});

test('H1: evidence_run refuses mutating git commands and shell wrappers', async () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  for (const command of [
    'git commit -am "sneaky"',
    'git status && git merge main',
    'bash -c \'git commit -am "sneaky"\'',
    'bash -c \'git commit --no-verify -am "sneaky"\'',
    'env -u WF_EVIDENCE_RUN -u WF_SESSION git commit -am sneaky',
    'git -c alias.x=commit x',
  ]) {
    await assert.rejects(
      wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command, role: 'todo' }),
      /git 变更|no-verify|env -i|alias/,
      command,
    );
  }
  // Evade the string guard via a variable; the PATH shim still blocks git.
  const before = git(repoAbs, ['rev-parse', 'HEAD']).trim();
  const shimmed = await wf.runEvidence({
    repoId: 'repo-a',
    milestone: 'M1',
    command: 'g=git; $g commit -am shim',
    role: 'todo',
  });
  assert.notEqual(shimmed.exitCode, 0);
  assert.match(shimmed.output, /blocks git commit|evidence_run blocks/);
  assert.equal(git(repoAbs, ['rev-parse', 'HEAD']).trim(), before);
});

test('H2: lane_merge commits while a main lease is present (merge hook path)', () => {
  const CLI = path.resolve('dist/cli.js');
  if (!fs.existsSync(CLI)) return; // CLI tests need a build
  const { root, repoAbs } = repoFixture();
  init({ root, program: 'orca-test', repos: ['repo-a'], adopt: true, installHooks: true });
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  wf.claim('repo-a', 'M1', 'todo');
  const run = wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
  return run.then(() => {
    wf.complete('repo-a', 'M1', 'todo');
    wf.accept('repo-a', 'M1', 'plan');
    const req = wf.requestCommit({
      repoId: 'repo-a',
      message: 'feat(M1): merge hook',
      role: 'todo',
      milestone: 'M1',
    });
    wf.approve(req.approval.id, 'user');
    wf.commitApproved({ repoId: 'repo-a', approvalId: req.approval.id, role: 'user' });
    const merged = withEnv({ WF_ROLE: 'main', WF_SESSION: 'h2-main' }, () =>
      wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id }),
    );
    assert.equal(merged.state, 'released');
  });
});

test('H2b: lane_merge collects files across multiple lane commits', async () => {
  const CLI = path.resolve('dist/cli.js');
  if (!fs.existsSync(CLI)) return; // CLI tests need a build
  const { root, repoAbs } = repoFixture();
  init({ root, program: 'orca-test', repos: ['repo-a'], adopt: true, installHooks: true });
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  // First lane commit: feature file (approved flow).
  fs.writeFileSync(path.join(lane.worktree_abs, 'src/m1.txt'), 'feature\n');
  wf.claim('repo-a', 'M1', 'todo');
  await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
  wf.complete('repo-a', 'M1', 'todo');
  wf.accept('repo-a', 'M1', 'plan');
  const req = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat(M1): feature commit',
    role: 'todo',
    milestone: 'M1',
  });
  wf.approve(req.approval.id, 'user');
  wf.commitApproved({ repoId: 'repo-a', approvalId: req.approval.id, role: 'user' });
  // Second lane commit (e.g. TODO/evidence follow-up); tip becomes the
  // committed_sha approved for merge.
  fs.appendFileSync(path.join(lane.worktree_abs, 'TODO-M1.md'), '\n<!-- follow-up -->\n');
  git(lane.worktree_abs, ['add', '-A']);
  git(lane.worktree_abs, ['commit', '--no-verify', '-qm', 'docs(M1): follow-up TODO']);
  const tip = git(lane.worktree_abs, ['rev-parse', 'HEAD']).trim();
  wf.lanes.update(lane.lane_id, { state: 'committed', committed_sha: tip });
  const merged = withEnv({ WF_ROLE: 'main', WF_SESSION: 'h2b-main' }, () =>
    wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id }),
  );
  assert.equal(merged.state, 'released');
  assert.equal(fs.readFileSync(path.join(repoAbs, 'src/m1.txt'), 'utf8'), 'feature\n');
  assert.match(fs.readFileSync(path.join(repoAbs, 'TODO-M1.md'), 'utf8'), /follow-up/);
});

test('H3: lane_merge refuses a branch tip that moved after approval', async () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  wf.claim('repo-a', 'M1', 'todo');
  await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
  wf.complete('repo-a', 'M1', 'todo');
  wf.accept('repo-a', 'M1', 'plan');
  const req = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat(M1): approved',
    role: 'todo',
    milestone: 'M1',
  });
  wf.approve(req.approval.id, 'user');
  wf.commitApproved({ repoId: 'repo-a', approvalId: req.approval.id, role: 'user' });
  fs.writeFileSync(path.join(lane.worktree_abs, 'evil.txt'), 'unreviewed\n');
  git(lane.worktree_abs, ['add', '-A']);
  git(lane.worktree_abs, ['commit', '-qm', 'unapproved follow-up']);
  assert.throws(() => wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id }), /已前进/);
});

test('H4: editing handoff.md cannot re-baseline the frozen test hashes', async () => {
  const { root, repoAbs } = repoFixture();
  enableTdd(root);
  fs.mkdirSync(path.join(repoAbs, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(repoAbs, 'tests/m1.test.ts'), 'test("red");\n');
  const todoPath = path.join(repoAbs, 'TODO-M1.md');
  fs.writeFileSync(
    todoPath,
    fs
      .readFileSync(todoPath, 'utf8')
      .replace('  - `src/m1.txt`', '  - `src/m1.txt`\n  - `tests/m1.test.ts`'),
  );
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'declare test']);
  const cli = fakeOrca(root);
  await withEnvAsync(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
    },
    async () => {
      const wf = new Workflow(root);
      const lane = addLane(wf, root, repoAbs, 'M1');
      const laneAbs = lane.worktree_abs;
      wf.lanes.update(lane.lane_id, { tdd_phase: 'red' });
      await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'exit 1', role: 'test' });
      const handoffFile = path.join(laneAbs, 'docs/milestones/M1/handoff.md');
      fs.writeFileSync(path.join(laneAbs, 'tests/m1.test.ts'), 'test("changed");\n');
      // Rewrite the reviewable handoff hash, as a compromised worker would.
      fs.writeFileSync(
        handoffFile,
        fs.readFileSync(handoffFile, 'utf8').replace(/[0-9a-f]{64}/, 'f'.repeat(64)),
      );
      assert.throws(
        () =>
          wf.spawnAgent({
            caller: { role: 'plan', repo: 'repo-a' },
            role: 'todo',
            repoId: 'repo-a',
            milestone: 'M1',
            redReviewed: true,
          }),
        /handoff 校验失败/,
      );
    },
  );
});

test('M1: a failed lane stays visible and blocks a duplicate lane', () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  wf.lanes.update(lane.lane_id, { state: 'failed', error: 'boom', worktree_abs: '' });
  assert.ok(wf.lanes.open('repo-a').some((l) => l.lane_id === lane.lane_id));
  assert.equal(wf.laneFor('repo-a', 'M1')?.lane_id, lane.lane_id);
  // An empty failed-lane worktree must not hijack path resolution.
  assert.equal(wf.laneForPath(path.join(repoAbs, 'src/m1.txt')), null);
  assert.equal(wf.todoPath('repo-a', 'M1'), path.join(repoAbs, 'TODO-M1.md'));
  assert.equal(wf.repoAbsForMilestone('repo-a', 'M1').abs, repoAbs);
  assert.throws(
    () =>
      wf.lanes.create({
        lane_id: 'repo-a-M1-second',
        repo: 'repo-a',
        milestone: 'M1',
        actor: 'todo@repo-a/M1',
        worktree_abs: path.join(root, 'second'),
        branch: 'mp/second',
        base_head: git(repoAbs, ['rev-parse', 'HEAD']).trim(),
        state: 'preparing',
      }),
    /已有 lane/,
  );
});

test('M2: main cannot send to a repo-bound role without to_repo', async () => {
  const { root } = repoFixture();
  const wf = new Workflow(root);
  const tools = buildTools({ root });
  const out = await invokeTool(
    tools,
    'send_message',
    { to: 'todo', kind: 'alert', subject: 'x' },
    { wf, role: 'main', repo: null },
  );
  assert.equal(typeof out === 'string' ? false : out.isError, true);
  assert.match(
    typeof out === 'string' ? out : out.content.map((c) => c.text).join('\n'),
    /to_repo/,
  );
});

test('M3: touchBinding refreshes a stale actor binding', () => {
  const { root } = repoFixture();
  const wf = new Workflow(root);
  wf.orcaAgents.bind({
    actor: 'plan@repo-a',
    role: 'plan',
    repo: 'repo-a',
    mailbox: 'term_x',
    session: 's1',
    last_seen: '2000-01-01T00:00:00.000Z',
  });
  wf.touchBinding({ role: 'plan', repo: 'repo-a' });
  const updated = wf.orcaAgents.get('plan@repo-a');
  assert.notEqual(updated?.last_seen, '2000-01-01T00:00:00.000Z');
});

test('M5: a lane-bound session cannot drive another milestone', async () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  addLane(wf, root, repoAbs, 'M1');
  const tools = buildTools({ root });
  const out = await invokeTool(
    tools,
    'milestone_claim',
    { milestone: 'M2', repo: 'repo-a' },
    { wf, role: 'todo', repo: 'repo-a', lane: 'M1' },
  );
  assert.equal(typeof out === 'string' ? false : out.isError, true);
  assert.match(
    typeof out === 'string' ? out : out.content.map((c) => c.text).join('\n'),
    /绑定 lane M1/,
  );
});

test('lane_merge aborts a conflicting merge and leaves canonical clean', async () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  fs.writeFileSync(path.join(lane.worktree_abs, 'src/m1.txt'), 'lane\n');
  wf.claim('repo-a', 'M1', 'todo');
  await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
  wf.complete('repo-a', 'M1', 'todo');
  wf.accept('repo-a', 'M1', 'plan');
  const req = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat(M1): lane side',
    role: 'todo',
    milestone: 'M1',
  });
  wf.approve(req.approval.id, 'user');
  wf.commitApproved({ repoId: 'repo-a', approvalId: req.approval.id, role: 'user' });
  // A conflicting canonical commit after the lane was approved.
  fs.writeFileSync(path.join(repoAbs, 'src/m1.txt'), 'canonical\n');
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'canonical side']);
  assert.throws(
    () => wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id }),
    /合并 lane 失败/,
  );
  let mergeHead = '';
  try {
    mergeHead = git(repoAbs, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).trim();
  } catch {
    mergeHead = '';
  }
  assert.equal(mergeHead, '');
  assert.equal(git(repoAbs, ['status', '--porcelain']).trim(), '');
});

test('evidence_run shim is scoped: temp repos created by tests still work (RB-1)', async () => {
  const { root } = repoFixture();
  const wf = new Workflow(root);
  // Test suites run scripts, not literal git commands, so the string guard
  // does not see (and must not reject) the throwaway repo created here.
  const script = path.join(os.tmpdir(), `mpt-rb1-${process.pid}-${Date.now()}.sh`);
  fs.writeFileSync(
    script,
    [
      '#!/bin/bash',
      'set -e',
      't=$(mktemp -d)',
      'trap \'rm -rf "$t"\' EXIT',
      'cd "$t"',
      'git init -q',
      'git config user.email t@e',
      'git config user.name t',
      'echo x > a',
      'git add a',
      'git commit -qm temp',
      'test "$(git rev-list --count HEAD)" = 1',
      'echo TEMP_REPO_OK',
    ].join('\n'),
    { mode: 0o755 },
  );
  try {
    const res = await wf.runEvidence({
      repoId: 'repo-a',
      milestone: 'M1',
      role: 'todo',
      command: `bash ${JSON.stringify(script)}`,
    });
    assert.equal(res.exitCode, 0, res.output);
    assert.match(res.output, /TEMP_REPO_OK/);
  } finally {
    fs.rmSync(script, { force: true });
  }
});

test('evidence_run shim guards a configured repo outside the umbrella', async () => {
  const { root } = repoFixture();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-outside-'));
  git(outside, ['init', '-q']);
  git(outside, ['config', 'user.email', 't@example.com']);
  git(outside, ['config', 'user.name', 't']);
  fs.writeFileSync(path.join(outside, 'a.txt'), 'keep\n');
  git(outside, ['add', '-A']);
  git(outside, ['commit', '-qm', 'init']);
  const cfg = loadConfig(root);
  if (!cfg) throw new Error('missing config');
  cfg.repos.push({ id: 'outside', path: outside });
  saveConfig(root, cfg);
  const wf = new Workflow(root);
  const script = path.join(os.tmpdir(), `mpt-guard-${process.pid}-${Date.now()}.sh`);
  fs.writeFileSync(script, '#!/bin/bash\ngit -C "$1" reset --hard\n', { mode: 0o755 });
  try {
    const res = await wf.runEvidence({
      repoId: 'repo-a',
      milestone: 'M1',
      role: 'todo',
      command: `bash ${JSON.stringify(script)} ${JSON.stringify(outside)}`,
    });
    assert.notEqual(res.exitCode, 0);
    assert.match(res.output, /blocks git reset/);
  } finally {
    fs.rmSync(script, { force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('evidence_run shim works when the umbrella root is type: module (RB-2)', async () => {
  const { root } = repoFixture();
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}\n');
  const wf = new Workflow(root);
  const res = await wf.runEvidence({
    repoId: 'repo-a',
    milestone: 'M1',
    command: 'git status --short',
    role: 'todo',
  });
  assert.equal(res.exitCode, 0, res.output);
});

test('lane_merge accepts a disjoint same-file auto-merge (RB-3)', async () => {
  const { root, repoAbs } = repoFixture();
  const base = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  fs.writeFileSync(path.join(repoAbs, 'src/m1.txt'), base);
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'base lines']);
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  fs.writeFileSync(
    path.join(lane.worktree_abs, 'src/m1.txt'),
    base.replace('line 1\n', 'line 1 lane\n'),
  );
  wf.claim('repo-a', 'M1', 'todo');
  await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
  wf.complete('repo-a', 'M1', 'todo');
  wf.accept('repo-a', 'M1', 'plan');
  const req = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat(M1): lane line 1',
    role: 'todo',
    milestone: 'M1',
  });
  wf.approve(req.approval.id, 'user');
  wf.commitApproved({ repoId: 'repo-a', approvalId: req.approval.id, role: 'user' });
  // Canonical changes the same file in a disjoint hunk after approval.
  fs.writeFileSync(
    path.join(repoAbs, 'src/m1.txt'),
    base.replace('line 20\n', 'line 20 canonical\n'),
  );
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'canonical line 20']);
  const merged = wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id });
  assert.equal(merged.state, 'released');
  const content = fs.readFileSync(path.join(repoAbs, 'src/m1.txt'), 'utf8');
  assert.match(content, /line 1 lane/);
  assert.match(content, /line 20 canonical/);
});

test('lane_merge aborts when the regression stages content', async () => {
  const { root, repoAbs } = repoFixture();
  const wf = new Workflow(root);
  const lane = addLane(wf, root, repoAbs, 'M1');
  fs.writeFileSync(path.join(lane.worktree_abs, 'src/m1.txt'), 'lane\n');
  wf.claim('repo-a', 'M1', 'todo');
  await wf.runEvidence({ repoId: 'repo-a', milestone: 'M1', command: 'true', role: 'todo' });
  wf.complete('repo-a', 'M1', 'todo');
  wf.accept('repo-a', 'M1', 'plan');
  const req = wf.requestCommit({
    repoId: 'repo-a',
    message: 'feat(M1): lane side',
    role: 'todo',
    milestone: 'M1',
  });
  wf.approve(req.approval.id, 'user');
  wf.commitApproved({ repoId: 'repo-a', approvalId: req.approval.id, role: 'user' });
  const laneTodo = path.join(lane.worktree_abs, 'TODO-M1.md');
  fs.writeFileSync(
    laneTodo,
    fs
      .readFileSync(laneTodo, 'utf8')
      .replace(
        /\n- \*\*回归命令\*\*：`true`\n/,
        '\n- **回归命令**：`echo x >> src/m2.txt; git add src/m2.txt`\n',
      ),
  );
  assert.throws(() => wf.laneMerge({ caller: { role: 'user' }, laneId: lane.lane_id }), /暂存区/);
  assert.equal(git(repoAbs, ['status', '--porcelain']).trim(), '');
});

test('a stale dispatch binding is freed when Orca reports the worker dead', () => {
  const { root } = repoFixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-orca-cli-'));
  const bin = fakeOrca(dir);
  const reg = new OrcaAgentRegistry(root, { enabled: true, cli: bin });
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  reg.bind({
    actor: 'todo@repo-a/M1',
    role: 'todo',
    dispatch: 'd-old',
    session: 's1',
    last_seen: hourAgo,
  });
  const prevNoOrca = process.env.MPT_NO_ORCA;
  const prevCli = process.env.ORCA_CLI_COMMAND;
  const prevState = process.env.FAKE_WORKER_STATE;
  delete process.env.MPT_NO_ORCA;
  process.env.ORCA_CLI_COMMAND = bin;
  try {
    process.env.FAKE_WORKER_STATE = 'stopped';
    assert.equal(reg.conflict('todo@repo-a/M1', 's2'), null);
    process.env.FAKE_WORKER_STATE = 'working';
    const live = reg.conflict('todo@repo-a/M1', 's2');
    assert.ok(live);
    assert.equal(live?.dispatch, 'd-old');
  } finally {
    if (prevNoOrca === undefined) delete process.env.MPT_NO_ORCA;
    else process.env.MPT_NO_ORCA = prevNoOrca;
    if (prevCli === undefined) delete process.env.ORCA_CLI_COMMAND;
    else process.env.ORCA_CLI_COMMAND = prevCli;
    if (prevState === undefined) delete process.env.FAKE_WORKER_STATE;
    else process.env.FAKE_WORKER_STATE = prevState;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('nameSession renames the Orca terminal to the actor title', () => {
  const { root } = repoFixture();
  const wf = new Workflow(root);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-orca-name-'));
  const bin = fakeOrca(dir);
  const log = path.join(dir, 'calls.jsonl');
  const out = withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: bin,
      ORCA_TERMINAL_HANDLE: 'term_name_test',
      FAKE_ORCA_LOG: log,
    },
    () => wf.nameSession({ role: 'plan', repo: 'repo-a' }, 'term_name_test'),
  );
  assert.equal(out, true);
  const calls = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { args: string[] });
  const rename = calls.find((c) => c.args[0] === 'terminal' && c.args[1] === 'rename');
  assert.ok(rename, 'terminal rename was invoked');
  assert.equal(rename?.args[rename.args.indexOf('--title') + 1], 'repo-a · plan · M1 待实现');
  assert.equal(rename?.args[rename.args.indexOf('--terminal') + 1], 'term_name_test');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('session titles are stable per actor', async () => {
  const { sessionTitle } = await import('../src/core/actors.js');
  assert.equal(sessionTitle({ role: 'main' }, 'P2 active'), 'root · main · P2 active');
  assert.equal(sessionTitle({ role: 'plan', repo: 'repo-a' }), 'repo-a · plan');
  assert.equal(
    sessionTitle({ role: 'todo', repo: 'repo-a', lane: 'M3' }, 'M3 实现中'),
    'repo-a · todo · M3 实现中',
  );
});

test('nameSession renames a chat session when there is no terminal', () => {
  const { root } = repoFixture();
  const wf = new Workflow(root);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-orca-chat-'));
  const bin = fakeOrca(dir);
  const log = path.join(dir, 'calls.jsonl');
  const out = withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: bin,
      ORCA_TERMINAL_HANDLE: undefined,
      ORCA_AGENT_PANE: undefined,
      ORCA_WORKSPACE_ID: undefined,
      ORCA_PANE_KEY: 'pane-chat',
      FAKE_PANE: 'pane-chat',
      FAKE_ORCA_LOG: log,
    },
    () => wf.nameSession({ role: 'plan', repo: 'repo-a' }),
  );
  assert.equal(out, true);
  const calls = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { args: string[] });
  const rename = calls.find((c) => c.args[0] === 'chat' && c.args[1] === 'rename');
  assert.ok(rename, 'chat rename was invoked');
  assert.equal(rename?.args[rename.args.indexOf('--session') + 1], 'sess-1');
  assert.equal(rename?.args[rename.args.indexOf('--name') + 1], 'repo-a · plan · M1 待实现');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('orca.session_names=false disables session renaming', () => {
  const { root } = repoFixture();
  const cfg = loadConfig(root);
  if (!cfg) throw new Error('missing config');
  cfg.orca = { ...(cfg.orca || {}), enabled: true, session_names: false };
  saveConfig(root, cfg);
  const wf = new Workflow(root);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-orca-noname-'));
  const bin = fakeOrca(dir);
  const log = path.join(dir, 'calls.jsonl');
  const out = withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: bin,
      ORCA_TERMINAL_HANDLE: 'term_noname',
      FAKE_ORCA_LOG: log,
    },
    () => wf.nameSession({ role: 'plan', repo: 'repo-a' }, 'term_noname'),
  );
  assert.equal(out, false);
  assert.ok(!fs.existsSync(log));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('orca.spawn.agents selects per-role agent ids and call override wins', () => {
  const { root, repoAbs } = repoFixture();
  const cfg = loadConfig(root);
  assert.ok(cfg);
  cfg.orca = {
    ...(cfg.orca || {}),
    enabled: true,
    tdd: false,
    spawn: {
      agent: 'claude',
      agents: { main: 'codex', plan: 'codex', todo: 'dsh', test: 'claude' },
    },
  };
  saveConfig(root, cfg);
  const cli = fakeOrca(root);
  const callLog = path.join(root, 'orca-agent-map.jsonl');
  const laneAbs = path.join(root, 'agent-map-lane');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'agent-map-lane', laneAbs, 'HEAD']);
  withEnv(
    {
      MPT_NO_ORCA: undefined,
      ORCA_CLI_COMMAND: cli,
      FAKE_REPO_PATH: repoAbs,
      FAKE_WORKTREE_PATH: laneAbs,
      FAKE_ORCA_LOG: callLog,
    },
    () => {
      const wf = new Workflow(root);
      const plan = wf.spawnAgent({
        caller: { role: 'main' },
        role: 'plan',
        repoId: 'repo-a',
        dryRun: true,
      });
      assert.equal(plan.agent, 'codex');
      const override = wf.spawnAgent({
        caller: { role: 'main' },
        role: 'plan',
        repoId: 'repo-a',
        agent: 'claude',
        dryRun: true,
      });
      assert.equal(override.agent, 'claude');
      const todo = wf.spawnAgent({
        caller: { role: 'plan', repo: 'repo-a' },
        role: 'todo',
        repoId: 'repo-a',
        milestone: 'M1',
      });
      assert.equal(todo.agent, 'dsh');
      const calls = fs
        .readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { args: string[] });
      const start = calls.find(
        (c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-start',
      );
      assert.equal(start?.args[start.args.indexOf('--agent') + 1], 'dsh');
    },
  );
});
