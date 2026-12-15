import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { VERSION } from '../version.js';
import {
  AGENT_GUIDE_FILE,
  AGENT_GUIDE_START,
  ensureAgentGuide,
  ensureWorkspaceGuides,
  renderAgentGuide,
  writeAgentSetupArtifacts,
} from './agent-setup.js';
import {
  configPath,
  detectRepos,
  LANE_POINTER_FILE,
  loadConfig,
  ROOT_POINTER_FILE,
  ROOT_REPO_ID,
  runtimeDir,
  saveConfig,
  workflowDir,
  writeLanePointer,
  writeRootPointer,
} from './config.js';
import { resolveRepoDocLayout } from './doc-layout.js';
import { listTodoFiles, parsePlan, parseTodo } from './docs.js';
import { ensureDir, exists, readText, today, writeAtomic, writeIfMissing } from './fsutil.js';
import {
  defaultQuestionsHeader,
  questionsFile,
  questionsIndexFile,
  renderQuestionsIndex,
} from './questions.js';
import type { DocLayout, ProgramConfig, RepoConfig } from './types.js';

export interface InitOptions {
  root: string;
  program?: string;
  repos?: string[];
  adopt?: boolean;
  installHooks?: boolean;
  phase?: string;
}

export interface InitResult {
  root: string;
  created: string[];
  existing: string[];
  updated?: string[];
  repos: RepoConfig[];
  warnings: string[];
}

export function init(options: InitOptions): InitResult {
  const root = path.resolve(options.root);
  ensureDir(root);

  const created: string[] = [];
  const existing: string[] = [];
  const warnings: string[] = [];

  // Running through `npm run dev` (tsx) means there is no dist/cli.js yet; the
  // generated .mcp.json and hooks would point at a file that does not exist.
  if (!exists(resolveCliPath())) {
    warnings.push(
      'dist/cli.js 不存在（可能通过 npm run dev 运行）；.mcp.json 和 hooks 会指向缺失文件，先运行 npm run build',
    );
  } else if (isEphemeralCli(resolveCliPath())) {
    warnings.push(
      `通过 npx 运行：.mcp.json 和 hooks 使用 npx 固定 mpt-workflow@${VERSION}；如需更快的 hook，建议 npm i -g mpt-workflow`,
    );
  }

  const wf = workflowDir(root);
  ensureDir(wf);
  ensureDir(runtimeDir(root));
  ensureDir(path.join(runtimeDir(root), 'approvals'));
  ensureDir(path.join(runtimeDir(root), 'evidence'));

  // Keep runtime state out of the umbrella's git index without touching .gitignore.
  const wfIgnore = path.join(wf, '.gitignore');
  if (writeIfMissing(wfIgnore, 'runtime/\n')) created.push(path.relative(root, wfIgnore));
  else existing.push(path.relative(root, wfIgnore));

  // Machine-specific config written by init: keep it out of git status so the
  // user's diff review stays clean. Uses .git/info/exclude (local, never committed).
  excludeFromGit(root, [
    '.mcp.json',
    '.claude/settings.json',
    '.mpt-root',
    '.mpt-lane.json',
    'AGENTS.md',
  ]);

  let cfg = loadConfig(root);
  if (!cfg) {
    const detected = options.repos?.length
      ? options.repos.map((id) => ({ id, path: id }))
      : detectRepos(root);
    if (detected.some((r) => r.id === ROOT_REPO_ID)) {
      throw new Error(`'${ROOT_REPO_ID}' 是伞仓保留 id，不能作为组件仓库名`);
    }
    if (detected.length === 0) {
      warnings.push('没有发现含 .git 的子目录；请用 --repo <name> 显式指定');
    }
    cfg = {
      program: options.program || path.basename(root),
      root,
      repos: detected,
      phases: [
        {
          id: options.phase || 'P1',
          title: options.phase === 'P1' || !options.phase ? '契约与基线冻结' : '程序阶段',
          status: 'active',
          repos: detected.map((r) => r.id),
          exit_criteria: [],
        },
      ],
      contracts: [],
    };
    saveConfig(root, cfg);
    created.push(path.relative(root, configPath(root)));
  } else {
    existing.push(path.relative(root, configPath(root)));
    if (options.repos?.length) {
      for (const id of options.repos) {
        if (!cfg.repos.some((r) => r.id === id)) cfg.repos.push({ id, path: id });
      }
      saveConfig(root, cfg);
    }
  }

  // Adopt: fill in missing scaffolding, never overwrite.
  if (options.adopt !== false) {
    const cfgSnapshot = JSON.stringify(cfg);
    for (const r of cfg.repos) {
      const abs = path.join(root, r.path);
      if (!exists(abs)) {
        warnings.push(`仓库目录不存在: ${r.path}`);
        continue;
      }
      const layout = resolveRepoDocLayout(cfg.doc_layout, r.doc_layout);
      const qf = layout === 'docs' ? questionsIndexFile(abs, layout) : questionsFile(abs);
      const qContent = layout === 'docs' ? renderQuestionsIndex([]) : defaultQuestionsHeader();
      if (writeIfMissing(qf, qContent)) {
        created.push(path.relative(root, qf));
      } else {
        existing.push(path.relative(root, qf));
      }
      const plan = parsePlan(abs, layout);
      const todos = listTodoFiles(abs, layout)
        .map((f) => parseTodo(path.join(abs, ...f.split('/'))))
        .filter(Boolean);
      if (!plan && todos.length === 0) {
        warnings.push(
          `${r.id}: 没有 ${layout === 'docs' ? 'docs/PLAN.md' : 'PLAN.md'} 也没有 TODO-Mn.md`,
        );
      }
      // make sure the phase lists the repo
      if (!cfg.phases.some((p) => p.repos.includes(r.id))) {
        if (!cfg.phases[0]) {
          cfg.phases.push({
            id: 'P1',
            title: '程序阶段',
            status: 'active',
            repos: [],
            exit_criteria: [],
          });
        }
        cfg.phases[0].repos.push(r.id);
      }
    }
    for (const r of cfg.repos) {
      const abs = path.join(root, r.path);
      if (!exists(abs)) continue;
      excludeFromGit(abs, [
        '.mcp.json',
        '.claude/settings.json',
        '.mpt-root',
        '.mpt-lane.json',
        'AGENTS.md',
      ]);
    }
    // Only rewrite when something actually changed; a no-op init must not drop
    // hand-written YAML comments or unknown keys.
    if (JSON.stringify(cfg) !== cfgSnapshot) saveConfig(root, cfg);
  }

  // Generated machine-specific files must stay out of the diff even with
  // --no-adopt.
  for (const r of cfg.repos) {
    const abs = path.join(root, r.path);
    if (exists(abs))
      excludeFromGit(abs, [
        '.mcp.json',
        '.claude/settings.json',
        '.mpt-root',
        '.mpt-lane.json',
        'AGENTS.md',
      ]);
  }

  if (options.installHooks) {
    const res = installHooks(root, cfg);
    created.push(...res.created);
    existing.push(...res.existing);
    warnings.push(...res.warnings);
  }

  // Vendor-neutral project rules for non-Claude agents (Codex, dsh, ...).
  const guides = ensureWorkspaceGuides(root, cfg);
  created.push(...guides.created);
  existing.push(...guides.existing);

  // Keep machine-specific MCP snippets out of git; `agent-setup` reprints them.
  if (exists(resolveCliPath())) {
    writeAgentSetupArtifacts(root, mcpLaunch(root));
  }

  // Install an MCP entry where Claude Code will find it. Root + each repo,
  // because sessions are usually started inside a repo directory.
  const mcpTargets = [
    root,
    ...cfg.repos.map((r) => path.join(root, r.path)).filter((p) => exists(p)),
  ];
  for (const dir of mcpTargets) {
    const p = path.join(dir, '.mcp.json');
    let conf: { mcpServers?: Record<string, unknown> } = {};
    if (exists(p)) {
      try {
        conf = JSON.parse(fs.readFileSync(p, 'utf8'));
      } catch {
        warnings.push(`${path.relative(root, p)} 不是合法 JSON，跳过 MCP 配置`);
        continue;
      }
      existing.push(path.relative(root, p));
    } else {
      created.push(path.relative(root, p));
    }
    conf.mcpServers = conf.mcpServers || {};
    const existingEntry = conf.mcpServers.workflow;
    if (!existingEntry || entryHasMissingCli(existingEntry)) {
      const launch = mcpLaunch(root);
      conf.mcpServers.workflow = { command: launch.command, args: launch.args };
      writeAtomic(p, JSON.stringify(conf, null, 2) + '\n');
    }
  }

  return {
    root,
    created,
    existing,
    ...(guides.updated.length ? { updated: guides.updated } : {}),
    repos: cfg.repos,
    warnings,
  };
}

function resolveCliPath(): string {
  const here = path.dirname(new URL(import.meta.url).pathname);
  // dist/core/init.js -> dist/cli.js
  const built = path.resolve(here, '..', 'cli.js');
  if (exists(built)) return built;
  // Source layout (tsx): src/core/init.ts -> <project>/dist/cli.js
  const fromSrc = path.resolve(here, '..', '..', 'dist', 'cli.js');
  return exists(fromSrc) ? fromSrc : built;
}

/** npx runs the package from an evictable cache; never bake that path into config. */
function isEphemeralCli(cli: string): boolean {
  return /[/\\]_npx[/\\]/.test(cli);
}

/** MCP launch command that survives npx cache eviction. */
export function mcpLaunch(root: string): { command: string; args: string[] } {
  const cli = resolveCliPath();
  if (isEphemeralCli(cli)) {
    return {
      command: 'npx',
      args: ['-y', `mpt-workflow@${VERSION}`, 'mcp', '--root', root],
    };
  }
  return { command: process.execPath, args: [cli, 'mcp', '--root', root] };
}

/** An existing MCP entry points at a cli.js that no longer exists. */
function entryHasMissingCli(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const args = (entry as { args?: unknown }).args;
  if (!Array.isArray(args)) return false;
  return args.some((a) => typeof a === 'string' && a.endsWith('cli.js') && !exists(a));
}

/** A generated hook entry points at a cli.js that no longer exists. */
function hookEntryStale(entry: unknown): boolean {
  const text = JSON.stringify(entry);
  if (!text.includes('hook pretool') && !text.includes('hook session-start')) return false;
  // The path is inside a JSON-encoded shell string, so quotes are escaped.
  const paths = [...text.matchAll(/(\/[^"\\\s]+?cli\.js)/g)].map((m) => m[1]);
  return paths.some((p) => !exists(p));
}

/** Append patterns to a repo's .git/info/exclude (local, never committed). */
export function excludeFromGit(repoAbs: string, patterns: string[]): void {
  if (!exists(path.join(repoAbs, '.git'))) return;
  let excludePath = path.join(repoAbs, '.git', 'info', 'exclude');
  try {
    const p = execFileSync('git', ['-C', repoAbs, 'rev-parse', '--git-path', 'info/exclude'], {
      encoding: 'utf8',
    }).trim();
    if (p) excludePath = path.isAbsolute(p) ? p : path.join(repoAbs, p);
  } catch {
    /* fall back to the default path */
  }
  ensureDir(path.dirname(excludePath));
  const current = exists(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
  const lines = current.split('\n');
  const missing = patterns.filter((p) => !lines.includes(p));
  if (!missing.length) return;
  const prefix = current && !current.endsWith('\n') ? '\n' : '';
  const block = `# mpt-workflow (machine-specific, not shared)\n${missing.join('\n')}\n`;
  fs.appendFileSync(excludePath, prefix + block);
}

/* ------------------------------- hooks -------------------------------- */

export const PRETOOL_HOOK = () => ({
  matcher: 'Edit|Write|NotebookEdit|Bash',
  hooks: [
    {
      type: 'command',
      command: hookCommand('pretool'),
    },
  ],
});

export const SESSION_HOOK = () => ({
  hooks: [
    {
      type: 'command',
      command: hookCommand('session-start'),
    },
  ],
});

function hookCommand(sub: string): string {
  const cli = resolveCliPath();
  if (isEphemeralCli(cli)) {
    return `npx -y mpt-workflow@${VERSION} hook ${sub}`;
  }
  // Quote both paths so spaces in the project location are safe.
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} hook ${sub}`;
}

/** Install/reapair the Claude Code hooks in one directory. Idempotent. */
export function installClaudeHooks(
  dir: string,
  rootForRelative = dir,
): { created: string[]; existing: string[]; warnings: string[] } {
  const created: string[] = [];
  const existing: string[] = [];
  const warnings: string[] = [];
  if (!exists(resolveCliPath())) {
    warnings.push('跳过 hook 安装：dist/cli.js 不存在，先运行 npm run build');
    return { created, existing, warnings };
  }
  if (!exists(dir)) return { created, existing, warnings };
  const claudeDir = path.join(dir, '.claude');
  ensureDir(claudeDir);
  const settingsPath = path.join(claudeDir, 'settings.json');
  let settings: Record<string, unknown> = {};
  if (exists(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch {
      warnings.push(
        `${path.relative(rootForRelative, settingsPath)} 不是合法 JSON，跳过 hook 安装`,
      );
      return { created, existing, warnings };
    }
    existing.push(path.relative(rootForRelative, settingsPath));
  } else {
    created.push(path.relative(rootForRelative, settingsPath));
  }
  const hooks = (settings.hooks || {}) as Record<string, unknown>;
  const pre = ((hooks.PreToolUse || []) as unknown[]).filter((e) => !hookEntryStale(e));
  const session = ((hooks.SessionStart || []) as unknown[]).filter((e) => !hookEntryStale(e));
  const hasPre = JSON.stringify(pre).includes('hook pretool');
  const hasSession = JSON.stringify(session).includes('hook session-start');
  if (!hasPre) pre.push(PRETOOL_HOOK());
  if (!hasSession) session.push(SESSION_HOOK());
  hooks.PreToolUse = pre;
  hooks.SessionStart = session;
  settings.hooks = hooks;
  writeAtomic(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  return { created, existing, warnings };
}

export function installHooks(
  root: string,
  cfg: ProgramConfig,
): { created: string[]; existing: string[]; warnings: string[] } {
  const created: string[] = [];
  const existing: string[] = [];
  const warnings: string[] = [];

  if (!exists(resolveCliPath())) {
    warnings.push('跳过 hook 安装：dist/cli.js 不存在，先运行 npm run build');
    return { created, existing, warnings };
  }

  const targets = [root, ...cfg.repos.map((r) => path.join(root, r.path))];
  for (const dir of targets) {
    if (!exists(dir)) continue;
    const res = installClaudeHooks(dir, root);
    created.push(...res.created);
    existing.push(...res.existing);
    warnings.push(...res.warnings);
  }

  // git pre-commit scope check
  for (const r of cfg.repos) {
    const abs = path.join(root, r.path);
    const res = ensureGitPreCommit(abs, root);
    created.push(...res.created);
    existing.push(...res.existing);
    warnings.push(...res.warnings);
  }

  return { created, existing, warnings };
}

/** Ensure the shared git pre-commit hook exists for a repo/worktree. */
export function ensureGitPreCommit(
  repoAbs: string,
  rootForRelative = repoAbs,
): { created: string[]; existing: string[]; warnings: string[] } {
  const created: string[] = [];
  const existing: string[] = [];
  const warnings: string[] = [];
  if (!exists(path.join(repoAbs, '.git'))) return { created, existing, warnings };
  try {
    const hooksPath = execFileSync('git', ['-C', repoAbs, 'rev-parse', '--git-path', 'hooks'], {
      encoding: 'utf8',
    }).trim();
    const dir = path.isAbsolute(hooksPath) ? hooksPath : path.join(repoAbs, hooksPath);
    ensureDir(dir);
    const file = path.join(dir, 'pre-commit');
    const script = preCommitScript();
    if (!exists(file)) {
      writeIfMissing(file, script);
      created.push(path.relative(rootForRelative, file));
    } else {
      const current = fs.readFileSync(file, 'utf8');
      const stale =
        current.includes('hook pre-commit') &&
        [...current.matchAll(/(\/[^"\\\s]+?cli\.js)/g)].some((m) => !exists(m[1]));
      const managedOld =
        current.includes('Installed by mpt-workflow') && !current.includes('mpt-workflow-hook v2');
      if (stale || managedOld) {
        fs.writeFileSync(file, script, 'utf8');
        warnings.push(
          `${path.basename(repoAbs)}: 已${stale ? '修复 stale' : '更新 managed'} pre-commit hook`,
        );
      } else {
        existing.push(path.relative(rootForRelative, file));
      }
    }
    fs.chmodSync(file, 0o755);
  } catch (e) {
    warnings.push(`${path.basename(repoAbs)}: 安装 git hook 失败: ${(e as Error).message}`);
  }
  return { created, existing, warnings };
}

function preCommitScript(): string {
  return `#!/usr/bin/env bash
# mpt-workflow-hook v2
# Installed by mpt-workflow. Scope check only; approval gating lives in the MCP commit tool.
# WF_ALLOW_COMMIT / WF_ALLOW_PATHS are handled by the CLI hook so it can report them.
set -euo pipefail
${hookCommand('pre-commit')} || exit $?
exit 0
`;
}

function isTracked(repoAbs: string, rel: string): boolean {
  try {
    execFileSync('git', ['-C', repoAbs, 'ls-files', '--error-unmatch', rel], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Prepare an Orca-created lane worktree:
 * - attach it to the umbrella root (`.mpt-root`, `.mpt-lane.json`);
 * - give Claude Code the workflow MCP entry and enforcement hooks;
 * - ensure the shared git pre-commit hook;
 * - keep generated files out of git status.
 */
export function prepareWorktree(input: {
  root: string;
  worktreeAbs: string;
  repo: string;
  milestone: string;
  laneId: string;
  actor: string;
  worktreeId?: string;
  branch?: string;
  environment?: string;
  layout?: DocLayout;
}): { created: string[]; existing: string[]; warnings: string[] } {
  const created: string[] = [];
  const existing: string[] = [];
  const warnings: string[] = [];
  const abs = path.resolve(input.worktreeAbs);
  ensureDir(abs);

  writeRootPointer(abs, input.root);
  created.push(path.relative(input.root, path.join(abs, ROOT_POINTER_FILE)));
  writeLanePointer(abs, {
    root: path.resolve(input.root),
    repo: input.repo,
    milestone: input.milestone,
    lane_id: input.laneId,
    actor: input.actor,
    worktree_id: input.worktreeId,
    branch: input.branch,
    environment: input.environment,
  });
  created.push(path.relative(input.root, path.join(abs, LANE_POINTER_FILE)));

  const mcpPath = path.join(abs, '.mcp.json');
  let conf: { mcpServers?: Record<string, unknown> } = {};
  if (exists(mcpPath)) {
    try {
      conf = JSON.parse(fs.readFileSync(mcpPath, 'utf8')) as {
        mcpServers?: Record<string, unknown>;
      };
      existing.push(path.relative(input.root, mcpPath));
    } catch {
      warnings.push(`${path.relative(input.root, mcpPath)} 不是合法 JSON，跳过 MCP 配置`);
      conf = {};
    }
  } else {
    created.push(path.relative(input.root, mcpPath));
  }
  conf.mcpServers = conf.mcpServers || {};
  conf.mcpServers.workflow = mcpLaunch(input.root);
  writeAtomic(mcpPath, JSON.stringify(conf, null, 2) + '\n');

  const hooks = installClaudeHooks(abs, input.root);
  created.push(...hooks.created);
  existing.push(...hooks.existing);
  warnings.push(...hooks.warnings);

  const gitHook = ensureGitPreCommit(abs, input.root);
  created.push(...gitHook.created);
  existing.push(...gitHook.existing);
  warnings.push(...gitHook.warnings);

  // Non-Claude workers (Codex, dsh) read AGENTS.md from the worktree root.
  // A committed guide already exists on the base branch; an uncommitted one
  // only lives in canonical, so create it here and keep it out of git status.
  const guideFile = path.join(abs, AGENT_GUIDE_FILE);
  const hadGuide = exists(guideFile);
  const hadManaged = hadGuide && readText(guideFile).includes(AGENT_GUIDE_START);
  const guide = ensureAgentGuide(
    abs,
    renderAgentGuide({ root: input.root, repo: input.repo, layout: input.layout ?? 'flat' }),
    { appendToExisting: false },
  );
  if (guide.created) created.push(path.relative(input.root, guide.file));
  else if (guide.updated) existing.push(path.relative(input.root, guide.file));
  else existing.push(path.relative(input.root, guide.file));
  if (hadGuide && !hadManaged) {
    warnings.push(
      `${input.repo}: ${AGENT_GUIDE_FILE} 已存在但没有 mpt-workflow managed block；lane 中未修改，请把规则提交到 canonical`,
    );
  }

  excludeFromGit(abs, [
    ROOT_POINTER_FILE,
    LANE_POINTER_FILE,
    '.mcp.json',
    '.claude/settings.json',
    AGENT_GUIDE_FILE,
  ]);

  for (const rel of ['.mcp.json', '.claude/settings.json']) {
    if (isTracked(abs, rel)) {
      warnings.push(
        `${input.repo}: ${rel} 已被 git 跟踪，lane 中的生成内容会出现在 diff；请把它加入 .gitignore 或改用 user-scope MCP 配置`,
      );
    }
  }

  return { created, existing, warnings };
}

/** Human-readable init report. */ export function formatInitResult(r: InitResult): string {
  const lines: string[] = [];
  lines.push(`程序根目录: ${r.root}`);
  lines.push(`仓库: ${r.repos.map((x) => x.id).join(', ') || '(none)'}`);
  if (r.created.length) {
    lines.push('');
    lines.push('新建:');
    for (const f of r.created) lines.push(`  + ${f}`);
  }
  if (r.existing.length) {
    lines.push('');
    lines.push('已存在（未覆盖）:');
    for (const f of r.existing) lines.push(`  = ${f}`);
  }
  if (r.updated?.length) {
    lines.push('');
    lines.push('已更新:');
    for (const f of r.updated) lines.push(`  ~ ${f}`);
  }
  if (r.warnings.length) {
    lines.push('');
    lines.push('注意:');
    for (const w of r.warnings) lines.push(`  ! ${w}`);
  }
  lines.push('');
  lines.push('下一步:');
  lines.push(`  1. 在 Claude Code 里确认 MCP server "workflow" 已加载（.mcp.json 已写入）；`);
  lines.push(
    `  2. 会话开始先调用 bootstrap 声明角色，例如 bootstrap(role="plan", repo="<repo>")；`,
  );
  lines.push(`  3. 或用环境变量固定：WF_ROLE=plan WF_REPO=<repo> claude`);
  lines.push(
    `  4. Codex / dsh 等非 Claude agent：运行 mpt-workflow agent-setup --root ${r.root}，按提示手工注册 MCP（AGENTS.md 已生成）`,
  );
  lines.push(`  5. 看板: mpt-workflow web --root ${r.root}`);
  return lines.join('\n');
}

export function starterPlanTemplate(repo: string): string {
  return `# PLAN: ${repo} — <阶段>

> 版本：v0.1　日期：${today()}　作者：<PLAN agent>
> 所属程序阶段：<P1>
> 状态：草稿
> 事实基准：${today()}

## 0. 程序阶段与依赖

- 所属程序阶段：
- 前置依赖：
- 本仓不做：

## 1. 背景与目标

## 2. 范围与非目标

## 3. 关键约束（不可违反）

## 5. 里程碑总览

| M | 名称 | 目标 | 主要交付物 | 验收标准 | 依赖 |
|---|---|---|---|---|---|
| M1 | | | | | |

## 6. 里程碑详情

### M1 — <名称>

- **目标**：
- **交付物**：
- **验收标准（可执行）**：
  - [ ] ...
- **证据要求**：

## 8. 风险与未决问题
`;
}
