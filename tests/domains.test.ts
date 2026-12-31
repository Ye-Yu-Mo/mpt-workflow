import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkAcl } from '../src/core/acl.js';
import { actorKey, parseActor } from '../src/core/actors.js';
import { loadConfig, normalizeOrca, saveConfig } from '../src/core/config.js';
import {
  canMainActOnRepo,
  domainByToken,
  mainActorForRepo,
  resolvedDomains,
} from '../src/core/domains.js';
import { init } from '../src/core/init.js';
import { Workflow } from '../src/core/workflow.js';
import { buildTools, invokeTool } from '../src/mcp/server.js';

const CLI = path.resolve(process.cwd(), 'dist/cli.js');

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function fixture(options: { domains?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-domains-'));
  for (const id of ['repo-a', 'repo-b']) {
    const abs = path.join(root, id);
    fs.mkdirSync(path.join(abs, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(abs, 'PLAN.md'),
      `# PLAN: ${id}\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n`,
    );
    fs.writeFileSync(
      path.join(abs, 'TODO-M1.md'),
      `# TODO-M1: first\n\n> 状态：待实现\n\n- **影响文件**：\n  - \`src/lib.rs\`\n\n## 验收标准\n\n- [ ] test\n`,
    );
    fs.writeFileSync(path.join(abs, 'src/lib.rs'), `// ${id}\n`);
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
  init({ root, program: 'domains-test', repos: ['repo-a', 'repo-b'], adopt: true });
  if (options.domains !== false) {
    const cfg = loadConfig(root);
    assert.ok(cfg);
    cfg.orca = normalizeOrca({
      enabled: 'auto',
      domains: [
        { id: 'data', mailbox: 'bot:data-main', repos: ['repo-a'] },
        { id: 'ft', mailbox: 'bot:ft-main', repos: ['repo-b'] },
      ],
    });
    saveConfig(root, cfg);
  }
  return {
    root,
    a: path.join(root, 'repo-a'),
    b: path.join(root, 'repo-b'),
    wf: new Workflow(root),
  };
}

type McpCtx = Parameters<typeof invokeTool>[3];

async function call(
  wf: Workflow,
  ctx: McpCtx,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ text: string; isError: boolean }> {
  const tools = buildTools({ root: wf.root });
  const out = await invokeTool(tools, name, args, ctx);
  if (typeof out === 'string') return { text: out, isError: false };
  return { text: out.content.map((c) => c.text).join('\n'), isError: out.isError };
}

test('orca.domains normalizes and resolves main@domain / main@repo', () => {
  const { wf } = fixture();
  const domains = resolvedDomains(wf.cfg.orca);
  assert.deepEqual(
    domains.map((d) => [d.id, d.mailbox, d.repos]),
    [
      ['data', 'bot:data-main', ['repo-a']],
      ['ft', 'bot:ft-main', ['repo-b']],
    ],
  );
  assert.equal(actorKey({ role: 'main', domain: 'data' }), 'main@data');
  assert.deepEqual(parseActor('main@data'), { role: 'main', domain: 'data' });
  assert.equal(actorKey(mainActorForRepo(wf.cfg.orca, 'repo-a')), 'main@data');
  assert.equal(actorKey(mainActorForRepo(wf.cfg.orca, 'repo-b')), 'main@ft');
  assert.equal(actorKey(mainActorForRepo(wf.cfg.orca, 'unknown-repo')), 'main');
  assert.equal(domainByToken(wf.cfg.orca, 'repo-b')?.id, 'ft');
  assert.equal(canMainActOnRepo(wf.cfg.orca, { role: 'main', domain: 'data' }, 'repo-a'), true);
  assert.equal(canMainActOnRepo(wf.cfg.orca, { role: 'main', domain: 'data' }, 'repo-b'), false);
  assert.equal(canMainActOnRepo(wf.cfg.orca, { role: 'main' }, 'repo-b'), true);
});

test('bootstrap binds a domain main to main@domain with a bot mailbox', async () => {
  const { wf } = fixture();
  const prevSession = process.env.WF_SESSION;
  const prevRole = process.env.WF_ROLE;
  try {
    process.env.WF_SESSION = 'domains-bootstrap-main';
    delete process.env.WF_ROLE;
    const out = await call(wf, { wf, role: 'user', repo: null }, 'bootstrap', {
      role: 'main',
      domain: 'data',
      mailbox: 'bot:data-main',
    });
    assert.equal(out.isError, false, out.text);
    assert.match(out.text, /main@data/);
    assert.match(out.text, /repo-a/);
    const binding = wf.orcaAgents.get('main@data');
    assert.ok(binding);
    assert.equal(binding?.mailbox, 'bot:data-main');
    assert.equal(binding?.kind, 'bot');
    assert.deepEqual(binding?.repos, ['repo-a']);
    const unknown = await call(wf, { wf, role: 'user', repo: null }, 'bootstrap', {
      role: 'main',
      domain: 'nope',
    });
    assert.equal(unknown.isError, true);
  } finally {
    if (prevSession === undefined) delete process.env.WF_SESSION;
    else process.env.WF_SESSION = prevSession;
    if (prevRole === undefined) delete process.env.WF_ROLE;
    else process.env.WF_ROLE = prevRole;
  }
});

test('messages and questions route to the domain main that owns the repo', async () => {
  const { wf } = fixture();
  const planA: McpCtx = { wf, role: 'plan', repo: 'repo-a' };
  const planB: McpCtx = { wf, role: 'plan', repo: 'repo-b' };
  const sentA = await call(wf, planA, 'send_message', {
    to: 'main',
    kind: 'alert',
    subject: 'A needs review',
    body: 'repo-a report',
  });
  assert.equal(sentA.isError, false, sentA.text);
  assert.match(sentA.text, /main@data/);
  const sentB = await call(wf, planB, 'send_message', {
    to: 'main',
    kind: 'alert',
    subject: 'B needs review',
  });
  assert.match(sentB.text, /main@ft/);

  const dataInbox = await call(wf, { wf, role: 'main', repo: null, domain: 'data' }, 'inbox', {});
  assert.match(dataInbox.text, /A needs review/);
  assert.doesNotMatch(dataInbox.text, /B needs review/);
  const globalInbox = await call(wf, { wf, role: 'main', repo: null }, 'inbox', {});
  assert.doesNotMatch(globalInbox.text, /A needs review|B needs review/);

  // Domain main cannot message another domain's plan.
  const cross = await call(wf, { wf, role: 'main', repo: null, domain: 'data' }, 'send_message', {
    to: 'plan',
    to_repo: 'repo-b',
    kind: 'alert',
    subject: 'cross',
  });
  assert.equal(cross.isError, true);

  const asked = await call(wf, planA, 'ask', {
    to: 'main',
    context: 'need decision for A',
    repo: 'repo-a',
  });
  assert.equal(asked.isError, false, asked.text);
  assert.match(asked.text, /main@data/);
  const question = wf.allQuestions().find((q) => q.to === 'main@data');
  assert.ok(question, 'question routed to main@data');
  const answered = await call(wf, { wf, role: 'main', repo: null, domain: 'data' }, 'answer', {
    id: question!.id,
    answer: 'approved',
  });
  assert.equal(answered.isError, false, answered.text);
  const foreign = await call(wf, { wf, role: 'main', repo: null, domain: 'ft' }, 'answer', {
    id: question!.id,
    answer: 'no',
  });
  assert.equal(foreign.isError, true);
});

test('domain main ACL is scoped to its repos and its bot home', () => {
  const { root, a, b } = fixture();
  const botHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-bot-home-'));
  const opts = { mainRepos: ['repo-a'], botHome };
  const repos = [
    { id: 'repo-a', abs: a },
    { id: 'repo-b', abs: b },
  ];
  assert.equal(
    checkAcl('main', path.join(a, 'src/lib.rs'), root, 'repo-a', a, repos, [], opts).allowed,
    true,
  );
  assert.equal(
    checkAcl('main', path.join(a, 'PLAN.md'), root, 'repo-a', a, repos, [], opts).allowed,
    true,
  );
  assert.equal(
    checkAcl('main', path.join(b, 'src/lib.rs'), root, 'repo-b', b, repos, [], opts).allowed,
    false,
  );
  assert.equal(
    checkAcl('main', path.join(root, '.workflow/program.yaml'), root, '', root, repos, [], opts)
      .allowed,
    false,
  );
  assert.equal(
    checkAcl('main', path.join(botHome, 'memory/note.md'), root, '', root, repos, [], opts).allowed,
    true,
  );
});

test('domain main hook guard allows own repo/bot home and blocks root/other repo', {
  skip: !fs.existsSync(CLI),
}, () => {
  const { root, a, b } = fixture();
  const botHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-bot-home-'));
  const hook = (file: string, command?: string) => {
    const env = { ...process.env } as Record<string, string>;
    delete env.WF_ROLE;
    delete env.WF_REPO;
    delete env.WF_LANE;
    env.WF_SESSION = 'domains-hook-session';
    env.WF_ROLE = 'main@data';
    env.WF_MAILBOX = 'bot:data-main';
    env.WF_BOT_HOME = botHome;
    try {
      execFileSync(process.execPath, [CLI, 'hook', 'pretool'], {
        input: JSON.stringify({
          cwd: a,
          tool_name: command ? 'Bash' : 'Write',
          tool_input: command ? { command } : { file_path: file, content: 'x\n' },
        }),
        cwd: a,
        env,
        encoding: 'utf8',
      });
      return 0;
    } catch (e) {
      const err = e as { status?: number; stderr?: string };
      return err.status ?? -1;
    }
  };
  assert.equal(hook(path.join(a, 'docs/note.md')), 0);
  assert.equal(hook(path.join(b, 'docs/note.md')), 2);
  assert.equal(hook(path.join(root, '.workflow/program.yaml')), 2);
  assert.equal(hook(path.join(botHome, 'memory/note.md')), 0);
  // Domain main is not global main: git push and ops CLI are refused.
  assert.equal(hook('', 'git push origin main'), 2);
  assert.equal(
    hook(path.join(a, 'docs/note.md'), `mpt-workflow ops-approve op-1 --root ${root}`),
    2,
  );
});

test('domain main can spawn only its repos and cannot spawn ops', () => {
  const { wf } = fixture();
  const caller = { role: 'main' as const, domain: 'data' };
  assert.throws(
    () =>
      wf.spawnAgent({
        caller,
        role: 'plan',
        repoId: 'repo-b',
        objective: 'x',
        dryRun: true,
      }),
    /只能 spawn 本域/,
  );
  assert.throws(
    () =>
      wf.spawnAgent({
        caller,
        role: 'ops',
        repoId: 'repo-a',
        objective: 'x',
        dryRun: true,
      }),
    /不能 spawn ops/,
  );
});

test('lane_sync copies canonical PLAN/TODO into the lane worktree', () => {
  const { root, a, wf } = fixture();
  const laneAbs = path.join(root, 'lane-m1');
  git(a, ['worktree', 'add', '-q', '-b', 'mpt/lane-sync-M1', laneAbs, 'HEAD']);
  const lane = wf.lanes.create({
    lane_id: 'repo-a-M1-sync',
    repo: 'repo-a',
    milestone: 'M1',
    actor: 'todo@repo-a/M1',
    worktree_abs: laneAbs,
    branch: 'mpt/lane-sync-M1',
    base_head: git(a, ['rev-parse', 'HEAD']).trim(),
    state: 'active',
  });
  const expanded = `${fs.readFileSync(path.join(a, 'TODO-M1.md'), 'utf8')}\n## 展开\n- extra\n`;
  fs.writeFileSync(path.join(a, 'TODO-M1.md'), expanded);
  assert.throws(
    () =>
      wf.laneSync({
        caller: { role: 'main', domain: 'ft' },
        laneId: lane.lane_id,
      }),
    /不能同步/,
  );
  const synced = wf.laneSync({
    caller: { role: 'main', domain: 'data' },
    laneId: lane.lane_id,
  });
  assert.deepEqual(synced.copied, ['TODO-M1.md']);
  assert.equal(fs.readFileSync(path.join(laneAbs, 'TODO-M1.md'), 'utf8'), expanded);
});

test('commit approvals are scoped to the domain main and ops is refused', async () => {
  const { wf, a, b } = fixture();
  fs.appendFileSync(path.join(a, 'PLAN.md'), '\n<!-- a change -->\n');
  fs.appendFileSync(path.join(b, 'PLAN.md'), '\n<!-- b change -->\n');
  const reqA = wf.requestCommit({
    repoId: 'repo-a',
    message: 'docs: a change',
    role: 'plan',
    files: ['PLAN.md'],
  });
  const reqB = wf.requestCommit({
    repoId: 'repo-b',
    message: 'docs: b change',
    role: 'plan',
    files: ['PLAN.md'],
  });
  const dataCtx: McpCtx = { wf, role: 'main', repo: null, domain: 'data' };
  const list = await call(wf, dataCtx, 'commit_approvals');
  assert.match(list.text, new RegExp(reqA.approval.id));
  assert.doesNotMatch(list.text, new RegExp(reqB.approval.id));
  const denied = await call(wf, dataCtx, 'approve_commit', { approval: reqB.approval.id });
  assert.equal(denied.isError, true);
  const ok = await call(wf, dataCtx, 'approve_commit', { approval: reqA.approval.id });
  assert.equal(ok.isError, false, ok.text);
  const opsDenied = await call(wf, dataCtx, 'ops_request', {
    target: 'prod',
    command: 'echo hi',
    reason: 'test',
    repo: 'repo-a',
  });
  assert.equal(opsDenied.isError, true);
});

test('without orca.domains the single-main routing is unchanged', async () => {
  const { wf } = fixture({ domains: false });
  assert.deepEqual(resolvedDomains(wf.cfg.orca), []);
  assert.equal(actorKey(mainActorForRepo(wf.cfg.orca, 'repo-a')), 'main');
  const sent = await call(wf, { wf, role: 'plan', repo: 'repo-a' }, 'send_message', {
    to: 'main',
    kind: 'alert',
    subject: 'legacy route',
  });
  assert.equal(sent.isError, false, sent.text);
  assert.match(sent.text, /→ main/);
  const inbox = await call(wf, { wf, role: 'main', repo: null }, 'inbox', {});
  assert.match(inbox.text, /legacy route/);
});
