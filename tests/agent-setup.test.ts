import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  AGENT_GUIDE_END,
  AGENT_GUIDE_START,
  agentSetupReport,
  codexMcpAddCommand,
  codexMcpToml,
  dshMcpPatchYaml,
  ensureAgentGuide,
  renderAgentGuide,
} from '../src/core/agent-setup.js';
import { loadConfig, normalizeOrca, resolveSpawnAgent, saveConfig } from '../src/core/config.js';
import { init, prepareWorktree } from '../src/core/init.js';

function git(cwd: string, args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-agents-'));
  const repoAbs = path.join(root, 'repo-a');
  fs.mkdirSync(path.join(repoAbs, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(repoAbs, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(repoAbs, 'PLAN.md'),
    '# PLAN: repo-a\n\n| M | 名称 |\n|---|---|\n| M1 | first |\n',
  );
  fs.writeFileSync(path.join(repoAbs, 'src/lib.rs'), 'fn f() {}\n');
  git(repoAbs, ['init', '-q']);
  git(repoAbs, ['config', 'user.email', 't@example.com']);
  git(repoAbs, ['config', 'user.name', 't']);
  git(repoAbs, ['add', '-A']);
  git(repoAbs, ['commit', '-qm', 'init']);
  init({ root, program: 'agents-test', repos: ['repo-a'], adopt: true });
  return { root, repoAbs };
}

test('orca.spawn.agents normalizes per-role agent ids and override order', () => {
  const cfg = normalizeOrca({
    enabled: true,
    spawn: {
      agent: 'claude',
      agents: {
        main: ' codex ',
        todo: 'dsh',
        test: '',
        bogus: 'x',
        plan: 42,
      } as unknown as Record<string, string>,
    },
  });
  assert.deepEqual(cfg?.spawn?.agents, { main: 'codex', todo: 'dsh' });
  assert.equal(resolveSpawnAgent('main', undefined, cfg), 'codex');
  assert.equal(resolveSpawnAgent('todo', undefined, cfg), 'dsh');
  assert.equal(resolveSpawnAgent('plan', undefined, cfg), 'claude');
  assert.equal(resolveSpawnAgent('todo', 'claude', cfg), 'claude');

  const { root } = workspace();
  const loaded = loadConfig(root);
  assert.ok(loaded);
  loaded.orca = cfg;
  saveConfig(root, loaded);
  const again = loadConfig(root);
  assert.deepEqual(again?.orca?.spawn?.agents, { main: 'codex', todo: 'dsh' });
});

test('init writes a managed AGENTS.md guide in root and repos without dirtying git', () => {
  const { root, repoAbs } = workspace();
  const rootGuide = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const repoGuide = fs.readFileSync(path.join(repoAbs, 'AGENTS.md'), 'utf8');
  for (const text of [rootGuide, repoGuide]) {
    assert.ok(text.includes(AGENT_GUIDE_START));
    assert.ok(text.includes(AGENT_GUIDE_END));
    assert.match(text, /bootstrap\(role=/);
    assert.match(text, /commit_request/);
    assert.match(text, /orca orchestration send/);
    assert.match(text, /Codex\/dsh/);
  }
  assert.match(repoGuide, /Repo: repo-a/);
  assert.match(repoGuide, /PLAN: PLAN\.md/);
  const status = git(repoAbs, ['status', '--porcelain']);
  assert.doesNotMatch(status, /AGENTS\.md/, 'generated AGENTS.md stays out of git status');
});

test('existing AGENTS.md content is preserved and the managed block is idempotent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-guide-'));
  const file = path.join(dir, 'AGENTS.md');
  fs.writeFileSync(file, '# Project rules\n\nKeep this line.\n');
  const content = renderAgentGuide({ root: dir });
  const first = ensureAgentGuide(dir, content);
  assert.equal(first.updated, true);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /# Project rules/);
  assert.match(text, /Keep this line\./);
  assert.ok(text.includes(AGENT_GUIDE_START));
  const second = ensureAgentGuide(dir, content);
  assert.equal(second.updated, false);
  assert.equal(second.created, false);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('worktree preparation adds a guide but leaves an unmanaged tracked file alone', () => {
  const { root, repoAbs } = workspace();
  const laneAbs = path.join(root, 'lane-m1');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'lane-m1', laneAbs, 'HEAD']);
  const prepared = prepareWorktree({
    root,
    worktreeAbs: laneAbs,
    repo: 'repo-a',
    milestone: 'M1',
    laneId: 'repo-a-M1-test',
    actor: 'todo@repo-a/M1',
    layout: 'docs',
  });
  const guide = fs.readFileSync(path.join(laneAbs, 'AGENTS.md'), 'utf8');
  assert.match(guide, /PLAN: docs\/PLAN\.md/);
  assert.match(guide, /TODO-Mn\.md/);
  assert.ok(prepared.created.some((f) => f.endsWith('AGENTS.md')));

  const customLane = path.join(root, 'lane-custom');
  git(repoAbs, ['worktree', 'add', '-q', '-b', 'lane-custom', customLane, 'HEAD']);
  fs.writeFileSync(path.join(customLane, 'AGENTS.md'), '# custom\n');
  const res = prepareWorktree({
    root,
    worktreeAbs: customLane,
    repo: 'repo-a',
    milestone: 'M1',
    laneId: 'repo-a-M1-custom',
    actor: 'todo@repo-a/M1',
  });
  assert.equal(fs.readFileSync(path.join(customLane, 'AGENTS.md'), 'utf8'), '# custom\n');
  assert.ok(res.warnings.some((w) => w.includes('managed block')));
});

test('agent setup prints Codex and dsh registration snippets with role mapping', () => {
  const { root } = workspace();
  const cfg = loadConfig(root);
  assert.ok(cfg);
  cfg.orca = {
    enabled: true,
    tdd: true,
    spawn: { agent: 'claude', agents: { main: 'codex', todo: 'dsh' } },
  };
  saveConfig(root, cfg);
  const launch = { command: '/usr/bin/node', args: ['/opt/mpt/cli.js', 'mcp', '--root', root] };
  assert.match(codexMcpAddCommand(launch), /^codex mcp add workflow -- \/usr\/bin\/node /);
  assert.match(
    codexMcpToml(launch),
    /\[mcp_servers\.workflow\][\s\S]*command = "\/usr\/bin\/node"/,
  );
  assert.match(dshMcpPatchYaml(launch), /@deepseek-ai\/dsh-mcp-client/);
  assert.match(dshMcpPatchYaml(launch), /serverName: workflow/);
  assert.match(dshMcpPatchYaml(launch), /transport: stdio/);

  const report = agentSetupReport({ root, cfg: loadConfig(root)!, launch });
  assert.match(report.text, /main → codex/);
  assert.match(report.text, /todo → dsh/);
  assert.match(report.text, /plan → claude/);
  assert.match(report.text, /codex mcp add workflow/);
  assert.match(report.text, /dsh-mcp-client/);
  assert.ok(fs.existsSync(path.join(root, '.workflow/runtime/agent-setup/codex-mcp.toml')));
  assert.ok(fs.existsSync(path.join(root, '.workflow/runtime/agent-setup/dsh-mcp.patch.yml')));
});
