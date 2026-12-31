import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { normalizeDocLayout } from './doc-layout.js';
import { ensureDir, exists, isDir, readText, realPath, writeAtomic } from './fsutil.js';
import {
  type OrcaConfig,
  type ProgramConfig,
  type RepoConfig,
  SPAWN_AGENT_ROLES,
  type SpawnAgentMap,
  type SpawnAgentRole,
} from './types.js';

export const WORKFLOW_DIR = '.workflow';
export const CONFIG_FILE = 'program.yaml';
export const RUNTIME_DIR = 'runtime';
export const ROOT_POINTER_FILE = '.mpt-root';
export const LANE_POINTER_FILE = '.mpt-lane.json';
/**
 * Sentinel target for umbrella/root commits. It is never added to
 * `program.yaml.repos`, never appears in `repoRefs()`, and does not participate
 * in milestone state.
 */
export const ROOT_REPO_ID = 'root';

/** Current `program.yaml` schema version. See docs/design-1.0-contract.md. */
export const SCHEMA_VERSION = 1;

export function workflowDir(root: string): string {
  return path.join(root, WORKFLOW_DIR);
}
export function configPath(root: string): string {
  return path.join(workflowDir(root), CONFIG_FILE);
}
export function runtimeDir(root: string): string {
  return path.join(workflowDir(root), RUNTIME_DIR);
}
export function eventsPath(root: string): string {
  return path.join(runtimeDir(root), 'events.jsonl');
}
export function approvalsDir(root: string): string {
  return path.join(runtimeDir(root), 'approvals');
}
export function evidenceDir(root: string): string {
  return path.join(runtimeDir(root), 'evidence');
}
export function locksDir(root: string): string {
  return path.join(runtimeDir(root), 'locks');
}

export function loadConfig(root: string): ProgramConfig | null {
  const p = configPath(root);
  if (!exists(p)) return null;
  try {
    const parsed = YAML.parse(readText(p)) as ProgramConfig;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeConfig(parsed, root);
  } catch {
    return null;
  }
}

export function normalizeOrca(cfg: OrcaConfig | undefined): OrcaConfig | undefined {
  if (!cfg || typeof cfg !== 'object') return undefined;
  const spawn = cfg.spawn && typeof cfg.spawn === 'object' ? cfg.spawn : {};
  const mail = cfg.mail && typeof cfg.mail === 'object' ? cfg.mail : {};
  const enabled = cfg.enabled === false ? false : cfg.enabled === true ? true : 'auto';
  const hierarchy = cfg.hierarchy === 'legacy' ? 'legacy' : 'strict';
  const hosts: Record<string, string> = {};
  if (cfg.hosts && typeof cfg.hosts === 'object' && !Array.isArray(cfg.hosts)) {
    for (const [repo, env] of Object.entries(cfg.hosts)) {
      if (typeof env === 'string' && env.trim()) hosts[repo] = env.trim();
    }
  }
  const agents: SpawnAgentMap = {};
  const rawAgents =
    spawn.agents && typeof spawn.agents === 'object' && !Array.isArray(spawn.agents)
      ? (spawn.agents as Record<string, unknown>)
      : {};
  for (const role of SPAWN_AGENT_ROLES) {
    const value = rawAgents[role];
    if (typeof value === 'string' && value.trim()) agents[role] = value.trim();
  }
  const domains: { id: string; mailbox?: string; repos: string[] }[] = [];
  const rawDomains = Array.isArray(cfg.domains) ? cfg.domains : [];
  for (const raw of rawDomains) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as { id?: unknown; mailbox?: unknown; repos?: unknown };
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const repos = Array.isArray(rec.repos)
      ? [...new Set(rec.repos.map((x) => String(x).trim()).filter(Boolean))]
      : [];
    if (!id || !repos.length) continue;
    if (!/^[A-Za-z0-9._-]+$/.test(id)) continue;
    const mailbox =
      typeof rec.mailbox === 'string' && rec.mailbox.trim() ? rec.mailbox.trim() : undefined;
    domains.push({ id, mailbox, repos });
  }
  return {
    domains: domains.length ? domains : undefined,
    enabled,
    cli: typeof cfg.cli === 'string' && cfg.cli.trim() ? cfg.cli.trim() : undefined,
    environment:
      typeof cfg.environment === 'string' && cfg.environment.trim()
        ? cfg.environment.trim()
        : 'local',
    hosts: Object.keys(hosts).length ? hosts : undefined,
    hierarchy,
    lanes: typeof cfg.lanes === 'boolean' ? cfg.lanes : true,
    lanes_for_ops: typeof cfg.lanes_for_ops === 'boolean' ? cfg.lanes_for_ops : false,
    auto_add_repos: typeof cfg.auto_add_repos === 'boolean' ? cfg.auto_add_repos : true,
    tdd: typeof cfg.tdd === 'boolean' ? cfg.tdd : true,
    session_names: typeof cfg.session_names === 'boolean' ? cfg.session_names : true,
    spawn: {
      agent: typeof spawn.agent === 'string' && spawn.agent.trim() ? spawn.agent.trim() : 'claude',
      agents: Object.keys(agents).length ? agents : undefined,
      plan: spawn.plan === 'agent' ? 'agent' : 'worker',
      ops: spawn.ops === 'agent' ? 'agent' : 'worker',
      todo: spawn.todo === 'worker' ? 'worker' : 'lane',
      worktree: spawn.worktree === 'current' ? 'current' : 'lane',
      keep_open: typeof spawn.keep_open === 'boolean' ? spawn.keep_open : undefined,
      timeout_ms:
        typeof spawn.timeout_ms === 'number' && spawn.timeout_ms > 0 ? spawn.timeout_ms : undefined,
    },
    mail: {
      type: mail.type === 'handoff' || mail.type === 'status' ? mail.type : 'question',
      priority_blocking: mail.priority_blocking === 'urgent' ? 'urgent' : 'high',
      timeout_ms:
        typeof mail.timeout_ms === 'number' && mail.timeout_ms > 0 ? mail.timeout_ms : undefined,
    },
    timeout_ms:
      typeof cfg.timeout_ms === 'number' && cfg.timeout_ms > 0 ? cfg.timeout_ms : undefined,
  };
}

/** Pick the Orca agent id for a role: call override > role map > default agent. */
export function resolveSpawnAgent(
  role: SpawnAgentRole,
  explicit: string | undefined,
  cfg?: OrcaConfig,
): string {
  const override = explicit?.trim();
  if (override) return override;
  const mapped = cfg?.spawn?.agents?.[role]?.trim();
  if (mapped) return mapped;
  const fallback = cfg?.spawn?.agent?.trim();
  return fallback || 'claude';
}

export function normalizeConfig(cfg: ProgramConfig, root: string): ProgramConfig {
  const version = Number(cfg.schema_version);
  return {
    schema_version: Number.isFinite(version) && version > 0 ? version : SCHEMA_VERSION,
    program: cfg.program || path.basename(root),
    root,
    repos: (cfg.repos || []).map((r) => {
      const out = { ...r };
      const layout = normalizeDocLayout(out.doc_layout);
      if (layout) out.doc_layout = layout;
      else delete out.doc_layout;
      return out;
    }),
    phases: (cfg.phases || []).map((p) => ({
      ...p,
      id: p.id,
      title: p.title || p.id,
      status: p.status || 'planned',
      repos: p.repos || [],
      exit_criteria: p.exit_criteria || [],
    })),
    contracts: cfg.contracts || [],
    root_commit_allow: Array.isArray(cfg.root_commit_allow)
      ? cfg.root_commit_allow.map((g) => String(g).trim()).filter(Boolean)
      : undefined,
    main_markdown_allow: Array.isArray(cfg.main_markdown_allow)
      ? cfg.main_markdown_allow.map((g) => String(g).trim()).filter(Boolean)
      : undefined,
    governance:
      cfg.governance && typeof cfg.governance === 'object' ? { ...cfg.governance } : undefined,
    orca: normalizeOrca(cfg.orca),
    doc_layout: normalizeDocLayout(cfg.doc_layout),
  };
}

export function saveConfig(root: string, cfg: ProgramConfig): void {
  const version = cfg.schema_version ?? SCHEMA_VERSION;
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `program.yaml schema_version=${version} 高于当前支持（${SCHEMA_VERSION}）；请升级 mpt-workflow`,
    );
  }
  ensureDir(workflowDir(root));
  const p = configPath(root);
  const data = {
    program: cfg.program,
    schema_version: version,
    repos: cfg.repos,
    phases: cfg.phases,
    contracts: cfg.contracts,
    ...(cfg.root_commit_allow !== undefined ? { root_commit_allow: cfg.root_commit_allow } : {}),
    ...(cfg.main_markdown_allow !== undefined
      ? { main_markdown_allow: cfg.main_markdown_allow }
      : {}),
    ...(cfg.governance !== undefined ? { governance: cfg.governance } : {}),
    ...(cfg.orca !== undefined ? { orca: cfg.orca } : {}),
    ...(cfg.doc_layout !== undefined ? { doc_layout: cfg.doc_layout } : {}),
  };

  // Update only the keys that changed, so hand-written comments and unknown
  // keys survive a mutation. `root` is runtime state (the path this process
  // opened) and is deliberately not written back.
  if (exists(p)) {
    let doc: ReturnType<typeof YAML.parseDocument> | null = null;
    try {
      doc = YAML.parseDocument(readText(p));
    } catch {
      doc = null;
    }
    if (doc && doc.errors.length === 0) {
      const current = normalizeConfig((doc.toJS() ?? {}) as ProgramConfig, root);
      // The on-disk document is authoritative: a caller holding a stale cfg
      // must not downgrade a file written by a newer schema.
      if (current.schema_version && current.schema_version > SCHEMA_VERSION) {
        throw new Error(
          `program.yaml schema_version=${current.schema_version} 高于当前支持（${SCHEMA_VERSION}）；请升级 mpt-workflow`,
        );
      }
      for (const [key, value] of Object.entries(data)) {
        const before = (current as unknown as Record<string, unknown>)[key];
        if (JSON.stringify(before ?? null) !== JSON.stringify(value ?? null)) {
          doc.set(key, value);
        }
      }
      // Make the schema version explicit on the next write; a missing value
      // is otherwise indistinguishable from a legacy file.
      doc.set('schema_version', data.schema_version);
      doc.delete('root');
      // active_repo was removed in 1.12; drop it when the file is rewritten.
      doc.delete('active_repo');
      writeAtomic(p, doc.toString({ lineWidth: 0 }));
      return;
    }
  }
  writeAtomic(p, YAML.stringify(data, { lineWidth: 0 }));
}

export function rootPointerPath(dir: string): string {
  return path.join(dir, ROOT_POINTER_FILE);
}

export function lanePointerPath(dir: string): string {
  return path.join(dir, LANE_POINTER_FILE);
}

export interface RootPointerRead {
  /** Absolute path of the pointer file when one exists. */
  pointer?: string;
  /** Resolved umbrella root when the pointer is valid. */
  root?: string;
  error?: string;
}

export interface LanePointer {
  root: string;
  repo: string;
  milestone: string;
  lane_id: string;
  actor: string;
  worktree_id?: string;
  branch?: string;
  environment?: string;
}

/**
 * Read a worktree's `.mpt-root` pointer. A lane worktree must not be mistaken
 * for a separate workspace, so a broken pointer is an error, not a fallback.
 * Both `{"root": "..."}` and a single plain path are accepted.
 */
export function readRootPointer(dir: string): RootPointerRead {
  const p = rootPointerPath(dir);
  if (!exists(p)) return {};
  let raw: string;
  try {
    raw = readText(p).trim();
  } catch (e) {
    return { pointer: p, error: `无法读取 ${ROOT_POINTER_FILE}: ${(e as Error).message}` };
  }
  if (!raw) return { pointer: p, error: `${ROOT_POINTER_FILE} 为空` };
  let target = raw;
  try {
    const parsed = JSON.parse(raw) as { root?: unknown };
    if (parsed && typeof parsed === 'object' && typeof parsed.root === 'string') {
      target = parsed.root.trim();
    }
  } catch {
    /* a plain path is allowed */
  }
  if (!target) return { pointer: p, error: `${ROOT_POINTER_FILE} 缺少 root` };
  const abs = path.resolve(dir, target);
  const real = realPath(abs);
  if (!exists(path.join(real, WORKFLOW_DIR, CONFIG_FILE))) {
    return {
      pointer: p,
      error: `${ROOT_POINTER_FILE} 指向的目录没有 .workflow/program.yaml: ${real}`,
    };
  }
  return { pointer: p, root: real };
}

export function writeRootPointer(dir: string, root: string): string {
  const p = rootPointerPath(dir);
  ensureDir(dir);
  writeAtomic(p, `${JSON.stringify({ root: path.resolve(root), schema: 1 }, null, 2)}\n`);
  return p;
}

export function readLanePointer(dir: string): {
  pointer?: string;
  lane?: LanePointer;
  error?: string;
} {
  const p = lanePointerPath(dir);
  if (!exists(p)) return {};
  try {
    const raw = JSON.parse(readText(p)) as LanePointer;
    if (!raw || typeof raw !== 'object' || !raw.root || !raw.repo || !raw.lane_id) {
      return { pointer: p, error: `${LANE_POINTER_FILE} 缺少 root/repo/lane_id` };
    }
    return { pointer: p, lane: raw };
  } catch (e) {
    return { pointer: p, error: `${LANE_POINTER_FILE} 不是合法 JSON: ${(e as Error).message}` };
  }
}

export function writeLanePointer(
  dir: string,
  lane: Omit<LanePointer, 'root'> & { root: string },
): string {
  const p = lanePointerPath(dir);
  ensureDir(dir);
  writeAtomic(p, `${JSON.stringify(lane, null, 2)}\n`);
  return p;
}

export interface RootDiscovery {
  root: string | null;
  pointer?: string;
  error?: string;
}

/**
 * Discover the umbrella root. A `.mpt-root` pointer wins over a local
 * `.workflow/program.yaml`: a lane worktree is explicitly attached to its
 * umbrella and must not split state. With no pointer, walk upward for the
 * nearest `.workflow/program.yaml`.
 */
export function findRootDetailed(start: string): RootDiscovery {
  const envRoot = process.env.WF_ROOT?.trim();
  if (envRoot) {
    const real = realPath(path.resolve(envRoot));
    if (exists(path.join(real, WORKFLOW_DIR, CONFIG_FILE))) return { root: real };
    return { root: null, error: `WF_ROOT 指向的目录没有 .workflow/program.yaml: ${real}` };
  }
  let cur = path.resolve(start);
  for (;;) {
    const read = readRootPointer(cur);
    if (read.error) return { root: null, pointer: read.pointer, error: read.error };
    if (read.root) return { root: read.root, pointer: read.pointer };
    if (exists(path.join(cur, WORKFLOW_DIR, CONFIG_FILE))) return { root: cur };
    const parent = path.dirname(cur);
    if (parent === cur) return { root: null };
    cur = parent;
  }
}

/** Find the umbrella root by walking up from `start` looking for a pointer or .workflow/program.yaml. */
export function findRoot(start: string): string | null {
  return findRootDetailed(start).root;
}

/** Best-effort detection of git repos directly under the root. */
export function detectRepos(root: string): RepoConfig[] {
  const out: RepoConfig[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const abs = path.join(root, entry.name);
    if (!isDir(abs)) continue;
    if (exists(path.join(abs, '.git'))) {
      out.push({ id: entry.name, path: entry.name });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
