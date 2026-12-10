#!/usr/bin/env node
/**
 * Disposable Orca smoke test for mpt-workflow lanes.
 *
 * Default (no flags) is a dry run: it prints the plan and the exact Orca
 * commands, and touches nothing. `--live` creates a temporary umbrella, a
 * temporary git repo with PLAN/TODO-M1.md, registers that repo in Orca,
 * creates a lane worktree, writes the mpt pointer files, starts a trivial
 * supervised worker, verifies the dispatch, stops/releases it, removes the
 * worktree and deletes the temp tree.
 *
 * It never uses the user's real workspace or repositories. Everything it
 * writes is under `os.tmpdir()/mpt-orca-smoke-<random>`, and the only Orca
 * state it mutates is the temporary repo, branch and worktree it created.
 *
 * Node 22+, built-in modules only. Run `--live` only with explicit approval.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const NAME = 'mpt-orca-smoke';
const MILESTONE = 'M1';
const REPO_ID = 'smoke';
const POINTERS = ['.mpt-root', '.mpt-lane.json', '.mcp.json', '.claude/settings.json'];

const USAGE = `${NAME} — disposable Orca smoke test for mpt-workflow lanes

Usage:
  node scripts/orca-smoke.mjs                 dry run: print the plan and commands
  node scripts/orca-smoke.mjs --live          run the disposable smoke (explicit approval)

Options:
  --live                 perform the smoke; without it nothing is created
  --agent <id>           Orca agent id for the trivial worker (default: claude)
  --orca <command>       Orca CLI command (default: $ORCA_CLI_COMMAND or orca)
  --keep-temp            keep the temporary tree after the run (debugging)
  --timeout-ms <n>       timeout for worker-start (default: 180000)
  -h, --help             show this help

Environment:
  ORCA_CLI_COMMAND       same as --orca; on Linux this usually needs orca-ide
  MPT_NO_ORCA            ignored here: the smoke calls the Orca CLI directly
`;

function parseArgs(argv) {
  const opts = {
    live: false,
    keepTemp: false,
    agent: 'claude',
    orca: undefined,
    timeoutMs: 180_000,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--live') opts.live = true;
    else if (arg === '--keep-temp') opts.keepTemp = true;
    else if (arg === '--agent') opts.agent = needValue(argv, ++i, arg);
    else if (arg === '--orca') opts.orca = needValue(argv, ++i, arg);
    else if (arg === '--timeout-ms') opts.timeoutMs = Number(needValue(argv, ++i, arg));
    else if (arg === '-h' || arg === '--help') {
      process.stdout.write(USAGE);
      process.exit(0);
    } else {
      throw new Error(`unknown option: ${arg}\n\n${USAGE}`);
    }
  }
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) {
    throw new Error('--timeout-ms must be a positive number');
  }
  return opts;
}

function needValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value`);
  return value;
}

function resolveOrca(opts) {
  return (
    opts.orca?.trim() ||
    process.env.ORCA_CLI_COMMAND?.trim() ||
    // Linux outside an Orca terminal can resolve `orca` to a screen reader;
    // the mpt code uses `orca-ide` there too.
    (process.platform === 'linux' ? 'orca-ide' : 'orca')
  );
}

function newContext(opts) {
  const suffix = crypto.randomBytes(4).toString('hex');
  const tmp = path.join(os.tmpdir(), `${NAME}-${suffix}`);
  return {
    orca: resolveOrca(opts),
    agent: opts.agent,
    tmp,
    umbrella: path.join(tmp, 'umbrella'),
    repoDir: path.join(tmp, 'repo'),
    specFile: path.join(tmp, 'worker-spec.md'),
    repoId: '<repo-id>',
    worktreeId: '<worktree-id>',
    worktreePath: path.join(tmp, '<worktree>'),
    dispatch: '<dispatch-id>',
    baseHead: '<HEAD>',
    branch: `mpt/smoke/${MILESTONE}-${suffix}`,
    laneId: `smoke-${MILESTONE}-${suffix}`,
    worktreeName: `${NAME}-${suffix}`,
  };
}

function argList(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function commandLine(argv) {
  return argv.map((arg) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : argList(arg))).join(' ');
}

function pick(value, paths) {
  for (const p of paths) {
    let cur = value;
    for (const part of p.split('.')) {
      if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
      else {
        cur = undefined;
        break;
      }
    }
    if (cur !== undefined && cur !== null && cur !== '') return cur;
  }
  return undefined;
}

function parseJson(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return undefined;
  const candidates = [trimmed];
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* try the next shape */
    }
  }
  return undefined;
}

function run(argv, timeoutMs) {
  const res = spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs ?? 120_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) throw new Error(`${commandLine(argv)} failed: ${res.error.message}`);
  if (res.status !== 0) {
    const out = String(res.stdout ?? '').trim();
    const err = String(res.stderr ?? '').trim();
    throw new Error(
      `${commandLine(argv)} exited ${res.status}` +
        (out ? `\nstdout:\n${out}` : '') +
        (err ? `\nstderr:\n${err}` : ''),
    );
  }
  return String(res.stdout ?? '');
}

function runJson(argv, timeoutMs) {
  const out = run(argv, timeoutMs);
  const json = parseJson(out);
  if (!json) throw new Error(`${commandLine(argv)} did not return JSON:\n${out.trim()}`);
  return json;
}

function git(cwd, args) {
  return run(['git', '-C', cwd, ...args]);
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function msg(error) {
  return error instanceof Error ? error.message : String(error);
}

function plannedCommands(ctx) {
  const selector = `id:${ctx.worktreeId}`;
  return [
    {
      title: 'Create the temporary umbrella and git repo, then commit PLAN/TODO',
      note: `under ${ctx.tmp}`,
      commands: [
        ['git', 'init', '-q', ctx.repoDir],
        ['git', '-C', ctx.repoDir, 'config', 'user.email', 'smoke@example.invalid'],
        ['git', '-C', ctx.repoDir, 'config', 'user.name', 'mpt smoke'],
        ['git', '-C', ctx.repoDir, 'add', '-A'],
        ['git', '-C', ctx.repoDir, 'commit', '-qm', 'smoke: PLAN/TODO'],
      ],
    },
    {
      title: 'Register the temporary repo in Orca (only if the path is absent)',
      commands: [
        [ctx.orca, 'repo', 'list', '--json'],
        [ctx.orca, 'repo', 'add', '--path', ctx.repoDir, '--json'],
      ],
    },
    {
      title: 'Create the lane worktree',
      note: 'the smoke passes --setup skip so the temp repo cannot run hooks',
      commands: [
        [
          ctx.orca,
          'worktree',
          'create',
          '--environment',
          'local',
          '--repo',
          `id:${ctx.repoId}`,
          '--name',
          ctx.worktreeName,
          '--branch',
          ctx.branch,
          '--base-branch',
          ctx.baseHead,
          '--setup',
          'skip',
          '--no-parent',
          '--json',
        ],
      ],
    },
    {
      title: 'Prepare the worktree',
      note:
        `write ${path.join(ctx.worktreePath, '.mpt-root')} and ` +
        `${path.join(ctx.worktreePath, '.mpt-lane.json')}; exclude ` +
        `${POINTERS.join(', ')} via git info/exclude`,
    },
    {
      title: 'Write a trivial worker spec and start one supervised worker',
      commands: [
        [
          ctx.orca,
          'orchestration',
          'worker-start',
          '--environment',
          'local',
          '--spec-file',
          ctx.specFile,
          '--worktree',
          selector,
          '--agent',
          ctx.agent,
          '--json',
        ],
      ],
    },
    {
      title: 'Verify the receipt and the dispatch',
      commands: [[ctx.orca, 'orchestration', 'worker-show', '--dispatch', ctx.dispatch, '--json']],
    },
    {
      title: 'Stop and release the worker',
      commands: [
        [ctx.orca, 'orchestration', 'worker-stop', '--dispatch', ctx.dispatch, '--json'],
        [ctx.orca, 'orchestration', 'worker-release', '--dispatch', ctx.dispatch, '--json'],
      ],
    },
    {
      title: 'Remove the lane worktree',
      commands: [
        [
          ctx.orca,
          'worktree',
          'rm',
          '--worktree',
          selector,
          '--force',
          '--delete-branch',
          '--json',
        ],
      ],
    },
    {
      title: 'Clean up',
      note:
        `hide the temporary Orca repo (Orca has no repo-remove verb), then ` + `delete ${ctx.tmp}`,
      commands: [[ctx.orca, 'repo', 'hide', '--repo', `id:${ctx.repoId}`, '--json']],
    },
  ];
}

function printPlan(ctx) {
  process.stdout.write(`${NAME} — dry run (nothing is created)\n`);
  process.stdout.write(`Orca CLI: ${ctx.orca}\n`);
  process.stdout.write(`Worker agent: ${ctx.agent}\n`);
  process.stdout.write(`Temp root: ${ctx.tmp}\n`);
  process.stdout.write(`Branch: ${ctx.branch}\n`);
  process.stdout.write(`Lane: ${ctx.laneId}\n\n`);
  process.stdout.write('Values in <angle brackets> come from the previous command.\n');
  const steps = plannedCommands(ctx);
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    process.stdout.write(`\n${i + 1}. ${step.title}\n`);
    if (step.note) process.stdout.write(`   ${step.note}\n`);
    for (const argv of step.commands ?? []) {
      process.stdout.write(`   $ ${commandLine(argv)}\n`);
    }
  }
  process.stdout.write(
    `\nThis is a dry run. Re-run with --live only with explicit approval.\n` +
      `See docs/orca-smoke.md for what --live verifies and its limits.\n`,
  );
}

function assertNode22() {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(major) || major < 22) {
    throw new Error(`Node 22+ is required (current ${process.versions.node})`);
  }
}

function assertFreshDir(dir) {
  if (fs.existsSync(dir)) throw new Error(`refusing to reuse existing path: ${dir}`);
}

function safeRemoveTemp(dir) {
  const tmpRoot = path.resolve(os.tmpdir());
  const abs = path.resolve(dir);
  if (!abs.startsWith(tmpRoot + path.sep)) {
    throw new Error(`refusing to delete outside ${tmpRoot}: ${abs}`);
  }
  if (!path.basename(abs).startsWith(`${NAME}-`)) {
    throw new Error(`refusing to delete an unexpected directory: ${abs}`);
  }
  fs.rmSync(abs, { recursive: true, force: true });
}

function writeFixture(ctx) {
  write(
    path.join(ctx.umbrella, '.workflow', 'program.yaml'),
    [
      'schema_version: 1',
      'program: orca-smoke',
      'repos:',
      `  - id: ${REPO_ID}`,
      '    path: ../repo',
      'phases:',
      '  - id: P1',
      '    title: smoke',
      '    status: active',
      '    repos:',
      `      - ${REPO_ID}`,
      'orca:',
      '  enabled: true',
      '  hierarchy: strict',
      '  lanes: true',
      '  tdd: false',
      '',
    ].join('\n'),
  );
  write(path.join(ctx.umbrella, '.workflow', '.gitignore'), 'runtime/\n');
  write(
    path.join(ctx.repoDir, 'PLAN.md'),
    `# PLAN: smoke\n\n| M | 名称 |\n|---|---|\n| ${MILESTONE} | smoke |\n`,
  );
  write(
    path.join(ctx.repoDir, `TODO-${MILESTONE}.md`),
    [
      `# TODO-${MILESTONE}: smoke`,
      '',
      '> 状态：待实现',
      '',
      '## 0. 边界',
      '',
      '- **影响文件**：',
      '  - `src/app.txt`',
      '',
      '## 3. 验收标准（可执行）',
      '',
      '- [ ] `test -f src/app.txt`',
      '',
    ].join('\n'),
  );
  write(path.join(ctx.repoDir, 'src', 'app.txt'), 'smoke\n');
}

function prepareWorktree(ctx, worktreePath, worktreeId) {
  write(
    path.join(worktreePath, '.mpt-root'),
    `${JSON.stringify({ root: path.resolve(ctx.umbrella), schema: 1 }, null, 2)}\n`,
  );
  write(
    path.join(worktreePath, '.mpt-lane.json'),
    `${JSON.stringify(
      {
        root: path.resolve(ctx.umbrella),
        repo: REPO_ID,
        milestone: MILESTONE,
        lane_id: ctx.laneId,
        actor: `todo@${REPO_ID}/${MILESTONE}`,
        worktree_id: worktreeId,
        branch: ctx.branch,
      },
      null,
      2,
    )}\n`,
  );

  const excludeRel = git(worktreePath, ['rev-parse', '--git-path', 'info/exclude']).trim();
  const excludeAbs = path.isAbsolute(excludeRel) ? excludeRel : path.join(worktreePath, excludeRel);
  fs.mkdirSync(path.dirname(excludeAbs), { recursive: true });
  const current = fs.existsSync(excludeAbs) ? fs.readFileSync(excludeAbs, 'utf8') : '';
  const missing = POINTERS.filter((file) => !current.split('\n').includes(file));
  if (missing.length) {
    const prefix = current && !current.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(
      excludeAbs,
      `${prefix}# mpt-workflow lane pointers (${NAME})\n${missing.join('\n')}\n`,
    );
  }

  const rootPointer = JSON.parse(fs.readFileSync(path.join(worktreePath, '.mpt-root'), 'utf8'));
  if (path.resolve(String(rootPointer.root)) !== path.resolve(ctx.umbrella)) {
    throw new Error('.mpt-root does not point at the temporary umbrella');
  }
  if (!fs.existsSync(path.join(rootPointer.root, '.workflow', 'program.yaml'))) {
    throw new Error('.mpt-root target has no .workflow/program.yaml');
  }
  const lanePointer = JSON.parse(
    fs.readFileSync(path.join(worktreePath, '.mpt-lane.json'), 'utf8'),
  );
  if (lanePointer.lane_id !== ctx.laneId || lanePointer.worktree_id !== worktreeId) {
    throw new Error('.mpt-lane.json does not match the created lane');
  }
}

function writeWorkerSpec(ctx) {
  write(
    ctx.specFile,
    [
      '# mpt Orca smoke worker',
      '',
      'This is a disposable smoke test for mpt-workflow lane discovery. You are',
      'running in a temporary git worktree. Do not edit, commit, push, deploy, or',
      'use the network.',
      '',
      `1. Read \`.mpt-root\` and \`.mpt-lane.json\` in your worktree.`,
      `2. Confirm they point at the temporary umbrella and lane \`${ctx.laneId}\`.`,
      '3. Reply with one short sentence, then finish with worker_done as your Orca',
      '   preamble instructs.',
      '',
    ].join('\n'),
  );
}

function live(ctx, opts) {
  assertNode22();
  assertFreshDir(ctx.tmp);
  const errors = [];
  let started = false;
  let stopped = false;
  let worktreeCreated = false;
  let repoAdded = false;

  try {
    process.stdout.write(`${NAME} — live run under ${ctx.tmp}\n`);

    // 1. Temporary umbrella + repo.
    writeFixture(ctx);
    run(['git', 'init', '-q', ctx.repoDir]);
    git(ctx.repoDir, ['config', 'user.email', 'smoke@example.invalid']);
    git(ctx.repoDir, ['config', 'user.name', 'mpt smoke']);
    git(ctx.repoDir, ['add', '-A']);
    git(ctx.repoDir, ['commit', '-qm', 'smoke: PLAN/TODO']);
    ctx.baseHead = git(ctx.repoDir, ['rev-parse', 'HEAD']).trim();
    process.stdout.write(`repo: ${ctx.repoDir} (HEAD ${ctx.baseHead.slice(0, 8)})\n`);

    // 2. Register the repo in Orca.
    const repoList = runJson([ctx.orca, 'repo', 'list', '--json']);
    const repos = pick(repoList, ['result.repos', 'repos']) || [];
    const wanted = fs.realpathSync(ctx.repoDir);
    const existing = Array.isArray(repos)
      ? repos.find((row) => {
          try {
            return fs.realpathSync(String(row.path ?? '')) === wanted;
          } catch {
            return false;
          }
        })
      : undefined;
    if (existing?.id) {
      ctx.repoId = String(existing.id);
      process.stdout.write(`repo already registered: ${ctx.repoId}\n`);
    } else {
      const added = runJson([ctx.orca, 'repo', 'add', '--path', ctx.repoDir, '--json'], 120_000);
      const id = pick(added, ['result.repo.id', 'result.id', 'repo.id', 'id']);
      if (!id) throw new Error('orca repo add did not return a repo id');
      ctx.repoId = String(id);
      repoAdded = true;
      process.stdout.write(`repo registered: ${ctx.repoId}\n`);
    }

    // 3. Create the lane worktree.
    const created = runJson(
      [
        ctx.orca,
        'worktree',
        'create',
        '--environment',
        'local',
        '--repo',
        `id:${ctx.repoId}`,
        '--name',
        ctx.worktreeName,
        '--branch',
        ctx.branch,
        '--base-branch',
        ctx.baseHead,
        '--setup',
        'skip',
        '--no-parent',
        '--json',
      ],
      300_000,
    );
    const worktreeId = pick(created, [
      'result.worktree.id',
      'result.worktreeId',
      'result.id',
      'worktree.id',
      'id',
    ]);
    const worktreePath = pick(created, [
      'result.worktree.path',
      'result.path',
      'worktree.path',
      'path',
    ]);
    if (!worktreeId || !worktreePath) {
      throw new Error('orca worktree create did not return id/path');
    }
    ctx.worktreeId = String(worktreeId);
    ctx.worktreePath = String(worktreePath);
    worktreeCreated = true;
    if (!fs.existsSync(ctx.worktreePath)) {
      throw new Error(`worktree path does not exist: ${ctx.worktreePath}`);
    }
    process.stdout.write(`worktree: ${ctx.worktreeId}\n  path: ${ctx.worktreePath}\n`);

    // 4. Prepare mpt discovery.
    prepareWorktree(ctx, ctx.worktreePath, ctx.worktreeId);
    process.stdout.write('prepared .mpt-root / .mpt-lane.json\n');

    // 5. Start one trivial supervised worker.
    writeWorkerSpec(ctx);
    const receipt = runJson(
      [
        ctx.orca,
        'orchestration',
        'worker-start',
        '--environment',
        'local',
        '--spec-file',
        ctx.specFile,
        '--worktree',
        `id:${ctx.worktreeId}`,
        '--agent',
        ctx.agent,
        '--json',
      ],
      opts.timeoutMs,
    );
    const dispatch = pick(receipt, [
      'result.dispatchId',
      'result.dispatch_id',
      'result.dispatch.id',
      'result.dispatch',
      'dispatchId',
      'dispatch',
    ]);
    if (!dispatch) throw new Error('worker-start receipt has no dispatch id');
    ctx.dispatch = String(dispatch);
    started = true;
    const runId = pick(receipt, ['result.runId', 'result.run_id', 'result.run.id', 'runId']);
    const handle = pick(receipt, [
      'result.terminal',
      'result.launch.outcome.handle',
      'result.handle',
      'launch.outcome.handle',
    ]);
    process.stdout.write(
      `worker started: dispatch=${ctx.dispatch}` +
        (runId ? ` run=${String(runId)}` : '') +
        (handle ? ` handle=${String(handle)}` : '') +
        '\n',
    );

    // 6. Verify the dispatch resolves through Orca.
    const shown = runJson(
      [ctx.orca, 'orchestration', 'worker-show', '--dispatch', ctx.dispatch, '--json'],
      60_000,
    );
    if (shown && typeof shown === 'object' && shown.ok === false) {
      throw new Error(`worker-show reported failure for ${ctx.dispatch}`);
    }
    const state = pick(shown, [
      'result.state',
      'result.dispatch.state',
      'result.dispatch.state.state',
      'state',
    ]);
    process.stdout.write(`worker-show ok${state ? ` (state ${String(state)})` : ''}\n`);
  } catch (error) {
    // A worker-start may have created a dispatch before failing. Clean it up
    // when the error payload names one.
    if (!started) {
      const found = String(error).match(/"dispatch(?:Id|_id)"\s*:\s*"([^"]+)"/);
      if (found?.[1]) {
        ctx.dispatch = found[1];
        started = true;
        process.stdout.write(`recovered dispatch from worker-start failure: ${ctx.dispatch}\n`);
      }
    }
    errors.push(error);
  } finally {
    // Cleanup always runs, even when a step above failed.
    if (started) {
      try {
        runJson(
          [ctx.orca, 'orchestration', 'worker-stop', '--dispatch', ctx.dispatch, '--json'],
          120_000,
        );
        stopped = true;
        process.stdout.write(`worker stopped: ${ctx.dispatch}\n`);
      } catch (error) {
        errors.push(new Error(`worker-stop failed: ${msg(error)}`));
      }
    }
    if (started) {
      try {
        runJson(
          [ctx.orca, 'orchestration', 'worker-release', '--dispatch', ctx.dispatch, '--json'],
          120_000,
        );
        process.stdout.write(`worker released: ${ctx.dispatch}\n`);
      } catch (error) {
        // A settled worker may already be auto-released.
        if (!/already_released|retained|release_pending/i.test(msg(error))) {
          errors.push(new Error(`worker-release failed: ${msg(error)}`));
        }
      }
    }
    if (worktreeCreated) {
      try {
        runJson(
          [
            ctx.orca,
            'worktree',
            'rm',
            '--worktree',
            `id:${ctx.worktreeId}`,
            '--force',
            '--delete-branch',
            '--json',
          ],
          300_000,
        );
        worktreeCreated = false;
        process.stdout.write(`worktree removed: ${ctx.worktreeId}\n`);
      } catch (error) {
        errors.push(new Error(`worktree rm failed: ${msg(error)}`));
      }
    }
    if (repoAdded && ctx.repoId !== '<repo-id>') {
      try {
        runJson([ctx.orca, 'repo', 'hide', '--repo', `id:${ctx.repoId}`, '--json'], 60_000);
        process.stdout.write(`temporary repo hidden: ${ctx.repoId}\n`);
      } catch {
        // Hiding is best-effort; the directory is still deleted below.
      }
    }
    if (opts.keepTemp) {
      process.stdout.write(`kept temp tree: ${ctx.tmp}\n`);
    } else {
      try {
        safeRemoveTemp(ctx.tmp);
        process.stdout.write(`removed temp tree: ${ctx.tmp}\n`);
      } catch (error) {
        errors.push(error);
      }
    }
  }

  if (errors.length) {
    for (const error of errors) process.stderr.write(`\n[smoke] ${msg(error)}\n`);
    throw new Error(`${errors.length} smoke step(s) failed`);
  }
  if (!stopped) throw new Error('worker was never stopped');
  process.stdout.write('\nOrca smoke passed.\n');
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${msg(error)}\n`);
    process.exitCode = 1;
    return;
  }
  const ctx = newContext(opts);
  if (!opts.live) {
    printPlan(ctx);
    return;
  }
  try {
    live(ctx, opts);
  } catch (error) {
    process.stderr.write(`\n${NAME} failed: ${msg(error)}\n`);
    process.exitCode = 1;
  }
}

main();
