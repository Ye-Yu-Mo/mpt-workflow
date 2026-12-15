import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { saveConfig } from '../src/core/config.js';
import { createDemoWorkspace } from '../src/core/demo.js';
import { Workflow } from '../src/core/workflow.js';

const CLI = path.resolve(process.cwd(), 'dist/cli.js');

test('demo workspace has a ready milestone and no user messages', () => {
  const { root } = createDemoWorkspace();
  const wf = new Workflow(root);
  assert.equal(wf.milestone('demo-service', 'M1').status, 'todo_ready');
  assert.equal(wf.programStatus().repos.length, 1);
  assert.equal(wf.msgs.forActor({ role: 'user' }).length, 0);
});

test('CLI --version prints the package version', { skip: !fs.existsSync(CLI) }, () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
    version: string;
  };
  const out = execFileSync(process.execPath, [CLI, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(out, pkg.version);
});

test('CLI demo runs end-to-end', { skip: !fs.existsSync(CLI) }, () => {
  const out = execFileSync(process.execPath, [CLI, 'demo'], { encoding: 'utf8', timeout: 120_000 });
  assert.match(out, /Demo workspace:/);
  assert.match(out, /todo_ready/);
  assert.match(out, /mpt-workflow web --root/);
});

test('CLI gc is a dry run by default', { skip: !fs.existsSync(CLI) }, () => {
  const { root } = createDemoWorkspace();
  const out = execFileSync(process.execPath, [CLI, 'gc', '--root', root], { encoding: 'utf8' });
  assert.match(out, /dry-run/);
  assert.match(out, /未删除任何文件/);
});

test('CLI rejects invalid roles', { skip: !fs.existsSync(CLI) }, () => {
  const { root } = createDemoWorkspace();
  for (const args of [
    ['acl', 'bogus'],
    ['mcp', '--root', root, '--role', 'PLAN'],
  ]) {
    try {
      execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 10_000 });
      assert.fail(`expected ${args.join(' ')} to fail`);
    } catch (e) {
      const err = e as { status?: number; stderr?: string };
      assert.equal(err.status, 1);
    }
  }
});

test('CLI boolean flags reject non-boolean values and honor false', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root } = createDemoWorkspace();
  assert.match(
    execFileSync(process.execPath, [CLI, 'gc', '--root', root, '--apply', 'false'], {
      encoding: 'utf8',
    }),
    /dry-run/,
  );
  assert.match(
    execFileSync(process.execPath, [CLI, 'gc', '--root', root, '--apply=false'], {
      encoding: 'utf8',
    }),
    /dry-run/,
  );
  try {
    execFileSync(process.execPath, [CLI, 'gc', '--root', root, '--apply=maybe'], {
      encoding: 'utf8',
    });
    assert.fail('non-boolean --apply should fail');
  } catch (e) {
    assert.equal((e as { status?: number }).status, 1);
  }
});

test('CLI orca lane list and status expose lane, TDD and worker state', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root } = createDemoWorkspace();
  const wf = new Workflow(root);
  const repo = wf.cfg.repos[0].id;
  const repoAbs = wf.repoRef(repo).abs;
  const laneAbs = path.join(root, 'lane-M1');
  fs.mkdirSync(laneAbs, { recursive: true });
  const lane = wf.lanes.create({
    lane_id: `${repo}-M1-test`,
    repo,
    milestone: 'M1',
    actor: `todo@${repo}/M1`,
    worktree_abs: laneAbs,
    branch: `mpt/${repo}/M1-test`,
    base_head: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoAbs,
      encoding: 'utf8',
    }).trim(),
    state: 'active',
    dispatch_id: 'd-test-1',
    tdd_phase: 'red',
  });
  wf.orcaAgents.bind({
    actor: lane.actor,
    role: 'todo',
    repo,
    milestone: 'M1',
    mailbox: 'term_lane',
    dispatch: 'd-test-1',
    state: 'working',
    last_seen: '2026-12-10T00:00:00.000Z',
  });

  // 1.14: TDD is on by default when orca.tdd is omitted.
  const listDefault = execFileSync(
    process.execPath,
    [CLI, 'orca', 'lane', 'list', '--root', root],
    {
      encoding: 'utf8',
    },
  );
  assert.match(listDefault, /TDD on（red → green → verify → commit）/);
  assert.match(listDefault, /TDD red/);
  assert.doesNotMatch(listDefault, /preview/, 'the 1.14 preview wording is gone');

  const statusDefault = execFileSync(process.execPath, [CLI, 'orca', 'status', '--root', root], {
    encoding: 'utf8',
  });
  assert.match(statusDefault, /TDD on/);
  assert.match(statusDefault, /TDD 流程: red → green → verify → commit/);
  assert.match(statusDefault, /TDD red/);

  // An explicit orca.tdd: false keeps the classic neutral display.
  wf.cfg.orca = { ...(wf.cfg.orca || {}), enabled: true, tdd: false };
  saveConfig(root, wf.cfg);

  const listOff = execFileSync(process.execPath, [CLI, 'orca', 'lane', 'list', '--root', root], {
    encoding: 'utf8',
  });
  assert.match(listOff, /TDD off（orca\.tdd: false）/);
  assert.match(listOff, /TDD —/, 'TDD stays neutral when orca.tdd is false');
  assert.doesNotMatch(listOff, /TDD red/);

  const statusOff = execFileSync(process.execPath, [CLI, 'orca', 'status', '--root', root], {
    encoding: 'utf8',
  });
  assert.match(statusOff, /TDD off（orca\.tdd: false）/);
  assert.doesNotMatch(statusOff, /TDD red/);

  // Turn the flow back on explicitly for the remaining lane/status assertions.
  wf.cfg.orca = { ...(wf.cfg.orca || {}), tdd: true };
  saveConfig(root, wf.cfg);

  const list = execFileSync(process.execPath, [CLI, 'orca', 'lane', 'list', '--root', root], {
    encoding: 'utf8',
  });
  assert.match(list, new RegExp(lane.lane_id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(list, /TDD red/);
  assert.match(list, /分支 mpt\//);
  assert.match(list, /worktree /);
  assert.match(list, /term_lane/);
  assert.match(list, /worker working/);

  const status = execFileSync(process.execPath, [CLI, 'orca', 'status', '--root', root], {
    encoding: 'utf8',
  });
  assert.match(status, /Agents: 1/);
  assert.match(status, /Lanes: 1/);
  assert.match(status, /TDD red/);
  assert.match(status, /d-test-1/);

  const byLane = execFileSync(
    process.execPath,
    [CLI, 'status', '--root', root, '--lane', lane.lane_id],
    { encoding: 'utf8' },
  );
  assert.match(byLane, /^Lane: /m);
  assert.match(byLane, /TDD: on（red → green → verify → commit）/);
  assert.match(byLane, /TDD red/);
  assert.match(byLane, new RegExp(`${repo}/M1`));
});

test('CLI orca commands explain missing lanes', { skip: !fs.existsSync(CLI) }, () => {
  const { root } = createDemoWorkspace();
  const runFail = (args: string[]) => {
    try {
      execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 20_000 });
      assert.fail(`expected ${args.join(' ')} to fail`);
    } catch (e) {
      const err = e as { status?: number; stderr?: string };
      assert.equal(err.status, 1);
      return err.stderr || '';
    }
  };
  const merge = runFail(['orca', 'lane', 'merge', 'missing-lane', '--root', root]);
  assert.match(merge, /找不到 lane/);
  assert.match(merge, /orca lane list/);
  assert.match(runFail(['orca', 'lane', 'release', 'missing-lane', '--root', root]), /找不到 lane/);
  assert.match(runFail(['orca', 'stop', '--root', root]), /用法: mpt-workflow orca stop/);
  assert.match(runFail(['status', '--root', root, '--lane', 'missing-lane']), /找不到 lane/);
});
