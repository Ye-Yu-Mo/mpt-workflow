import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { readLanePointer, runtimeDir, writeLanePointer, writeRootPointer } from './config.js';
import { ensureDir, exists, isoNow, readText, realPath, writeAtomic } from './fsutil.js';
import { withLock } from './state.js';
import type { AgentBinding, OrcaConfig, Role } from './types.js';

export interface OrcaRunResult {
  ok: boolean;
  code: number;
  out: string;
  err: string;
  json?: unknown;
  error?: string;
}

export interface OrcaIdentity {
  mailbox?: string;
  kind: 'terminal' | 'chat' | 'dispatch' | 'manual';
  terminal?: string;
  sessionId?: string;
  paneKey?: string;
  workspace?: string;
  worktree?: string;
  source: 'env' | 'lookup';
}

export interface OrcaWorktree {
  id: string;
  path: string;
  branch?: string;
  head?: string;
  raw?: unknown;
}

export interface OrcaWorkerStart {
  dispatch?: string;
  run?: string;
  handle?: string;
  kind?: string;
  ready?: boolean;
  failedStage?: string;
  next?: unknown;
  raw?: unknown;
}

export interface Reservation {
  id: string;
  role: Role;
  repo?: string;
  milestone?: string;
  parent?: string;
  dispatch?: string;
  mailbox?: string;
  /** Orca environment/host for the worker (default: local). */
  environment?: string;
  created_at: string;
  claimed_at?: string;
}

interface AgentRegistryFile {
  agents: Record<string, AgentBinding>;
  reservations: Record<string, Reservation>;
}

const REGISTRY_LOCK = 'orca-agents';
const DEFAULT_TIMEOUT = 20_000;
const SPAWN_TIMEOUT = 180_000;
const CONFLICT_TTL_MS = 15 * 60 * 1000;
/** A supervised dispatch has no tool chatter; keep it longer, but not forever. */
const DISPATCH_CONFLICT_TTL_MS = 24 * 60 * 60 * 1000;

export function resolveOrcaCli(cfg?: OrcaConfig): string {
  return (
    process.env.ORCA_CLI_COMMAND?.trim() ||
    cfg?.cli?.trim() ||
    // Linux outside an Orca terminal may resolve `orca` to the screen reader;
    // the Orca guide uses `orca-ide` there. macOS uses the normal CLI.
    (process.platform === 'linux' ? 'orca-ide' : 'orca')
  );
}

export function orcaEnabled(cfg?: OrcaConfig): boolean {
  if (process.env.MPT_NO_ORCA === '1') return false;
  if (cfg?.enabled === false) return false;
  if (cfg?.enabled === true) return true;
  return Boolean(
    process.env.ORCA_CLI_COMMAND ||
      process.env.ORCA_TERMINAL_HANDLE ||
      process.env.ORCA_AGENT_PANE ||
      process.env.ORCA_PANE_KEY ||
      process.env.ORCA_WORKSPACE_ID,
  );
}

export function orcaConfigTimeout(cfg?: OrcaConfig): number {
  return cfg?.timeout_ms && cfg.timeout_ms > 0 ? cfg.timeout_ms : DEFAULT_TIMEOUT;
}

function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const candidates = [trimmed];
  const lines = trimmed.split('\n').filter((l) => l.trim());
  if (lines.length > 1) candidates.push(lines[lines.length - 1]);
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

/** Run the Orca CLI without a shell. Never interpolate untrusted text into args. */
export function runOrca(
  args: string[],
  opts: { cfg?: OrcaConfig; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): OrcaRunResult {
  const cli = resolveOrcaCli(opts.cfg);
  const timeout = opts.timeoutMs ?? orcaConfigTimeout(opts.cfg);
  try {
    const out = execFileSync(cli, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, ...(opts.env || {}) },
    });
    return { ok: true, code: 0, out: String(out), err: '', json: parseJson(String(out)) };
  } catch (e) {
    const err = e as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      status?: number;
      message?: string;
      signal?: string;
    };
    const out = String(err.stdout ?? '');
    const stderr = String(err.stderr ?? '');
    const message =
      err.signal === 'SIGTERM'
        ? `orca ${args.join(' ')} 超时（${timeout}ms）`
        : stderr.trim() || err.message || `orca 退出码 ${err.status ?? '?'}`;
    return {
      ok: false,
      code: typeof err.status === 'number' ? err.status : -1,
      out,
      err: stderr,
      json: parseJson(out),
      error: message,
    };
  }
}

function pick<T = unknown>(value: unknown, paths: string[]): T | undefined {
  for (const p of paths) {
    let cur: unknown = value;
    for (const part of p.split('.')) {
      if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[part];
      } else {
        cur = undefined;
        break;
      }
    }
    if (cur !== undefined && cur !== null && cur !== '') return cur as T;
  }
  return undefined;
}

/** Best-effort identity for the current Orca terminal/chat. */
export function detectOrcaIdentity(cfg?: OrcaConfig): OrcaIdentity | null {
  const terminal = process.env.ORCA_TERMINAL_HANDLE?.trim();
  const paneKey = process.env.ORCA_AGENT_PANE?.trim() || process.env.ORCA_PANE_KEY?.trim();
  const workspace = process.env.ORCA_WORKSPACE_ID?.trim();
  const worktree = process.env.ORCA_WORKTREE_ID?.trim();
  if (terminal?.startsWith('term_')) {
    return {
      mailbox: terminal,
      kind: 'terminal',
      terminal,
      paneKey: paneKey || undefined,
      workspace: workspace || undefined,
      worktree: worktree || undefined,
      source: 'env',
    };
  }
  if (!paneKey && !workspace) return null;

  const agents = runOrca(['agent', 'list', '--json'], {
    cfg,
    timeoutMs: Math.min(orcaConfigTimeout(cfg), 8_000),
  });
  const list = pick<unknown[]>(agents.json, ['result.agents', 'agents', 'result']) || [];
  const rows = Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
  const row = paneKey
    ? rows.find((r) => String(r.paneKey || '') === paneKey)
    : rows.find((r) => String(r.worktreeId || '') === worktree);
  if (!row) return null;
  const sessionId = String(row.orcaSessionId || row.sessionId || '') || undefined;
  const kind = String(row.kind || '') === 'chat' ? 'chat' : 'terminal';
  if (kind === 'chat' && sessionId) {
    return {
      mailbox: `orca_session_id:${sessionId}`,
      kind: 'chat',
      sessionId,
      paneKey: paneKey || undefined,
      workspace: workspace || undefined,
      worktree: worktree || undefined,
      source: 'lookup',
    };
  }

  // A terminal's readable mailbox is its term_ handle; agent list has the
  // orcaSessionId but the handle lives in worktree ps.
  const ps = runOrca(['worktree', 'ps', '--json'], {
    cfg,
    timeoutMs: Math.min(orcaConfigTimeout(cfg), 8_000),
  });
  const worktrees = pick<unknown[]>(ps.json, ['result.worktrees', 'worktrees']) || [];
  let address = '';
  if (Array.isArray(worktrees)) {
    for (const wt of worktrees as Record<string, unknown>[]) {
      const agentRows = Array.isArray(wt.agents) ? (wt.agents as Record<string, unknown>[]) : [];
      const hit = agentRows.find(
        (a) =>
          (paneKey && String(a.paneKey || '') === paneKey) ||
          (sessionId && String(a.orcaSessionId || '') === sessionId),
      );
      if (hit?.address) {
        address = String(hit.address);
        break;
      }
    }
  }
  return {
    mailbox: address.startsWith('term_') ? address : undefined,
    kind: 'terminal',
    terminal: address.startsWith('term_') ? address : undefined,
    sessionId,
    paneKey: paneKey || undefined,
    workspace: workspace || undefined,
    worktree: worktree || undefined,
    source: 'lookup',
  };
}

/* ------------------------------- registry ------------------------------- */

function orcaRuntimeDir(root: string): string {
  return path.join(runtimeDir(root), 'orca');
}

export function orcaOutboxDir(root: string): string {
  return path.join(orcaRuntimeDir(root), 'outbox');
}

export class OrcaAgentRegistry {
  root: string;
  file: string;

  constructor(
    root: string,
    private cfg?: OrcaConfig,
  ) {
    this.root = root;
    this.file = path.join(orcaRuntimeDir(root), 'agents.json');
  }

  private read(): AgentRegistryFile {
    if (!exists(this.file)) return { agents: {}, reservations: {} };
    try {
      const parsed = JSON.parse(readText(this.file)) as Partial<AgentRegistryFile>;
      return {
        agents: parsed.agents && typeof parsed.agents === 'object' ? parsed.agents : {},
        reservations:
          parsed.reservations && typeof parsed.reservations === 'object' ? parsed.reservations : {},
      };
    } catch {
      return { agents: {}, reservations: {} };
    }
  }

  private write(data: AgentRegistryFile): void {
    ensureDir(path.dirname(this.file));
    writeAtomic(this.file, JSON.stringify(data, null, 2) + '\n');
  }

  private with<T>(fn: (data: AgentRegistryFile) => T): T {
    return withLock(this.root, REGISTRY_LOCK, () => {
      const data = this.read();
      const out = fn(data);
      this.write(data);
      return out;
    });
  }

  list(): AgentBinding[] {
    return Object.values(this.read().agents);
  }

  get(actor: string): AgentBinding | null {
    return this.read().agents[actor] || null;
  }

  bind(binding: AgentBinding): AgentBinding {
    return this.with((data) => {
      data.agents[binding.actor] = { ...binding, last_seen: binding.last_seen || isoNow() };
      return data.agents[binding.actor];
    });
  }

  unbind(actor: string): void {
    this.with((data) => {
      delete data.agents[actor];
    });
  }

  findByMailbox(mailbox: string): AgentBinding | null {
    if (!mailbox) return null;
    return this.list().find((a) => a.mailbox === mailbox) || null;
  }

  findByDispatch(dispatch: string): AgentBinding | null {
    if (!dispatch) return null;
    return this.list().find((a) => a.dispatch === dispatch) || null;
  }

  /** A different live session already owns this actor. */
  conflict(actor: string, session?: string): AgentBinding | null {
    const existing = this.get(actor);
    if (!existing) return null;
    if (session && existing.session === session) return null;
    if (
      existing.state &&
      ['stopped', 'done', 'failed', 'handed_off', 'released'].includes(existing.state)
    ) {
      return null;
    }
    const seen = new Date(existing.last_seen || '').getTime();
    if (Number.isFinite(seen)) {
      const age = Date.now() - seen;
      if (existing.dispatch) {
        // A supervised worker owns its actor while it is alive. It emits no
        // tool chatter, so a long TTL avoids mistaking a busy worker for an
        // orphan; past the ordinary TTL, ask Orca whether it still exists.
        if (age > DISPATCH_CONFLICT_TTL_MS) return null;
        if (age > CONFLICT_TTL_MS && !this.dispatchIsLive(existing.dispatch)) return null;
      } else if (age > CONFLICT_TTL_MS) {
        return null;
      }
    }
    return existing;
  }

  /** Fail safe: if Orca cannot answer, keep the binding. */
  private dispatchIsLive(dispatch: string): boolean {
    if (!orcaEnabled(this.cfg)) return true;
    const info = showWorker(dispatch, this.cfg);
    if (!info.ok) return true;
    return /"state"\s*:\s*"(working|running|busy|needs_input|waiting|queued)"/i.test(
      JSON.stringify(info.json ?? {}),
    );
  }

  reserve(res: Omit<Reservation, 'id' | 'created_at'>): Reservation {
    const id = `res-${crypto.randomBytes(6).toString('hex')}`;
    return this.with((data) => {
      const record: Reservation = { ...res, id, created_at: isoNow() };
      data.reservations[id] = record;
      return record;
    });
  }

  getReservation(id: string): Reservation | null {
    if (!id) return null;
    return this.read().reservations[id] || null;
  }

  updateReservation(id: string, patch: Partial<Reservation>): Reservation | null {
    return this.with((data) => {
      const res = data.reservations[id];
      if (!res) return null;
      data.reservations[id] = { ...res, ...patch };
      return data.reservations[id];
    });
  }

  claimReservation(id: string, actor: string): Reservation | null {
    return this.with((data) => {
      const res = data.reservations[id];
      if (!res) return null;
      res.claimed_at = isoNow();
      if (data.agents[actor]) data.agents[actor].reservation = id;
      return res;
    });
  }

  reservations(): Reservation[] {
    return Object.values(this.read().reservations);
  }
}

/* --------------------------------- mail --------------------------------- */

export interface OrcaMailInput {
  root: string;
  to: string;
  type: 'question' | 'handoff' | 'status' | 'escalation';
  subject: string;
  body: string;
  priority?: 'normal' | 'high' | 'urgent';
  threadId?: string;
  taskId?: string;
  dispatchId?: string;
  forMessage?: string;
  /** Target Orca environment/host; non-local uses `--on`. */
  environment?: string;
  cfg?: OrcaConfig;
  timeoutMs?: number;
}

export interface OrcaMailResult {
  ok: boolean;
  messageId?: string;
  error?: string;
  raw?: unknown;
}

function writeBodyFile(root: string, prefix: string, body: string): string {
  const dir = orcaOutboxDir(root);
  ensureDir(dir);
  const file = path.join(
    dir,
    `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.md`,
  );
  writeAtomic(file, body);
  return file;
}

export function sendOrcaMail(input: OrcaMailInput): OrcaMailResult {
  const bodyFile = writeBodyFile(input.root, 'mail', input.body);
  const env = input.environment || input.cfg?.environment || 'local';
  const args = ['orchestration', 'send'];
  // Paired servers use `--on` for mail; local keeps the explicit environment.
  if (env && env !== 'local') args.push('--on', env);
  else args.push('--environment', 'local');
  args.push(
    '--to',
    input.to,
    '--type',
    input.type,
    '--subject',
    input.subject.slice(0, 300),
    '--body-file',
    bodyFile,
    '--json',
  );
  if (input.priority) args.push('--priority', input.priority);
  if (input.threadId) args.push('--thread-id', input.threadId);
  if (input.taskId) args.push('--task-id', input.taskId);
  if (input.dispatchId) args.push('--dispatch-id', input.dispatchId);
  if (input.forMessage) args.push('--for', input.forMessage);
  const res = runOrca(args, { cfg: input.cfg, timeoutMs: input.timeoutMs });
  const messageId = pick<string>(res.json, [
    'result.messageId',
    'result.message_id',
    'result.id',
    'messageId',
    'id',
  ]);
  return {
    ok: res.ok,
    messageId: messageId ? String(messageId) : undefined,
    error: res.ok ? undefined : res.error,
    raw: res.json,
  };
}

export function replyOrcaMail(input: {
  root: string;
  id: string;
  body: string;
  cfg?: OrcaConfig;
  timeoutMs?: number;
}): { ok: boolean; error?: string; raw?: unknown } {
  const bodyFile = writeBodyFile(input.root, 'reply', input.body);
  const res = runOrca(
    ['orchestration', 'reply', '--id', input.id, '--body-file', bodyFile, '--json'],
    { cfg: input.cfg, timeoutMs: input.timeoutMs },
  );
  return { ok: res.ok, error: res.ok ? undefined : res.error, raw: res.json };
}

/* ------------------------------- worktrees ------------------------------ */

function reposFrom(json: unknown): Record<string, unknown>[] {
  const list = pick<unknown[]>(json, ['result.repos', 'repos']) || [];
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
}

export function ensureOrcaRepo(input: {
  canonical: string;
  cfg?: OrcaConfig;
  explicitId?: string;
  environment?: string;
  timeoutMs?: number;
}): { id?: string; error?: string; raw?: unknown } {
  if (input.explicitId) return { id: input.explicitId };
  const envArgs =
    input.environment && input.environment !== 'local' ? ['--environment', input.environment] : [];
  const list = runOrca(['repo', 'list', ...envArgs, '--json'], {
    cfg: input.cfg,
    timeoutMs: input.timeoutMs,
  });
  if (!list.ok) return { error: list.error, raw: list.json };
  const want = realPath(input.canonical);
  const row = reposFrom(list.json).find((r) => {
    try {
      return realPath(String(r.path || '')) === want;
    } catch {
      return false;
    }
  });
  if (row?.id) return { id: String(row.id), raw: row };
  if (!(input.cfg?.auto_add_repos ?? true)) {
    return { error: `Orca 未注册仓库 ${input.canonical}；先运行 orca repo add --path ...` };
  }
  const added = runOrca(['repo', 'add', '--path', input.canonical, ...envArgs, '--json'], {
    cfg: input.cfg,
    timeoutMs: input.timeoutMs,
  });
  if (!added.ok) return { error: added.error, raw: added.json };
  const id = pick<string>(added.json, ['result.repo.id', 'result.id', 'repo.id', 'id']);
  return id
    ? { id: String(id), raw: added.json }
    : { error: 'repo add 未返回仓库 id', raw: added.json };
}

export function createLaneWorktree(input: {
  root: string;
  canonical: string;
  repoId?: string;
  name: string;
  baseBranch: string;
  branch: string;
  environment?: string;
  cfg?: OrcaConfig;
  timeoutMs?: number;
}): { worktree?: OrcaWorktree; error?: string; raw?: unknown; failedStage?: string } {
  const environment = input.environment || input.cfg?.environment || 'local';
  const repo = ensureOrcaRepo({
    canonical: input.canonical,
    cfg: input.cfg,
    explicitId: input.repoId,
    environment,
    timeoutMs: input.timeoutMs,
  });
  if (!repo.id) return { error: repo.error || '无法注册 Orca 仓库', raw: repo.raw };
  const res = runOrca(
    [
      'worktree',
      'create',
      '--environment',
      environment,
      '--repo',
      `id:${repo.id}`,
      '--name',
      input.name,
      '--branch',
      input.branch,
      '--base-branch',
      input.baseBranch,
      '--no-parent',
      '--json',
    ],
    { cfg: input.cfg, timeoutMs: input.timeoutMs ?? SPAWN_TIMEOUT },
  );
  if (!res.ok) {
    return {
      error: res.error,
      raw: res.json,
      failedStage: pick<string>(res.json, ['failedStage', 'error.code']) || undefined,
    };
  }
  const id = pick<string>(res.json, [
    'result.worktree.id',
    'result.worktreeId',
    'result.id',
    'worktree.id',
    'id',
  ]);
  const wtPath = pick<string>(res.json, [
    'result.worktree.path',
    'result.path',
    'worktree.path',
    'path',
  ]);
  if (!id || !wtPath) return { error: 'worktree create 未返回 id/path', raw: res.json };
  return {
    worktree: {
      id: String(id),
      path: String(wtPath),
      branch: pick<string>(res.json, ['result.worktree.branch', 'result.branch', 'branch']),
      head: pick<string>(res.json, ['result.worktree.head', 'result.head', 'head']),
      raw: res.json,
    },
    raw: res.json,
  };
}

export function startWorker(input: {
  root: string;
  specFile: string;
  worktree: string;
  agent: string;
  keepOpen?: boolean;
  model?: string;
  effort?: string;
  run?: string;
  task?: string;
  /** Terminal tab title applied after start (creation flags are rejected for
   *  existing worktrees, so this uses `terminal rename`). */
  displayName?: string;
  /** Orca environment/host; non-local uses `--on`. */
  environment?: string;
  cfg?: OrcaConfig;
  timeoutMs?: number;
}): { worker?: OrcaWorkerStart; error?: string; raw?: unknown; failedStage?: string } {
  const env = input.environment || input.cfg?.environment || 'local';
  const args = ['orchestration', 'worker-start'];
  if (env && env !== 'local') args.push('--on', env);
  else args.push('--environment', 'local');
  args.push(
    '--spec-file',
    input.specFile,
    '--worktree',
    input.worktree,
    '--agent',
    input.agent,
    '--json',
  );
  if (input.keepOpen) args.push('--keep-open');
  if (input.model) {
    args.push('--model', input.model);
    if (input.effort) args.push('--effort', input.effort);
  }
  if (input.run) args.push('--run', input.run);
  if (input.task) args.push('--task', input.task);
  const res = runOrca(args, {
    cfg: input.cfg,
    timeoutMs: input.timeoutMs ?? SPAWN_TIMEOUT,
  });
  if (!res.ok) {
    return {
      error: res.error,
      raw: res.json,
      failedStage: pick<string>(res.json, ['failedStage', 'error.code']) || undefined,
    };
  }
  const dispatch = pick<string>(res.json, [
    'result.dispatchId',
    'result.dispatch_id',
    'result.dispatch.id',
    'result.dispatch',
    'dispatchId',
    'dispatch',
  ]);
  const handle = pick<string>(res.json, [
    'result.terminal',
    'result.launch.outcome.handle',
    'result.handle',
    'launch.outcome.handle',
  ]);
  const chatSession = pick<string>(res.json, [
    'result.launch.outcome.sessionId',
    'result.sessionId',
    'launch.outcome.sessionId',
  ]);
  if (input.displayName) {
    if (handle) renameTerminal(handle, input.displayName, input.cfg);
    else if (chatSession) renameChat(chatSession, input.displayName, input.cfg);
  }
  return {
    worker: {
      dispatch: dispatch ? String(dispatch) : undefined,
      run: pick<string>(res.json, [
        'result.runId',
        'result.run_id',
        'result.run.id',
        'runId',
        'run',
      ]),
      handle,
      kind: pick<string>(res.json, [
        'result.mode',
        'result.launch.outcome.kind',
        'result.kind',
        'kind',
      ]),
      ready: true,
      next: pick(res.json, ['result.next', 'next']),
      raw: res.json,
    },
    raw: res.json,
  };
}

/**
 * Set a terminal tab title in Orca. Best effort: naming is cosmetic and must
 * not fail a spawn or bootstrap.
 */
export function renameTerminal(
  handle: string,
  title: string,
  cfg?: OrcaConfig,
): { ok: boolean; error?: string } {
  if (!handle.startsWith('term_') || !title.trim()) return { ok: false };
  const res = runOrca(['terminal', 'rename', '--terminal', handle, '--title', title, '--json'], {
    cfg,
    timeoutMs: Math.min(orcaConfigTimeout(cfg), 8_000),
  });
  return { ok: res.ok, error: res.ok ? undefined : res.error };
}

/** Rename an Orca chat tab. Best effort, like `renameTerminal`. */
export function renameChat(
  sessionId: string,
  name: string,
  cfg?: OrcaConfig,
): { ok: boolean; error?: string } {
  if (!sessionId.trim() || !name.trim()) return { ok: false };
  const res = runOrca(['chat', 'rename', '--session', sessionId, '--name', name, '--json'], {
    cfg,
    timeoutMs: Math.min(orcaConfigTimeout(cfg), 8_000),
  });
  return { ok: res.ok, error: res.ok ? undefined : res.error };
}

function workerEnvArgs(environment?: string): string[] {
  return environment && environment !== 'local' ? ['--on', environment] : [];
}

export function stopWorker(
  _root: string,
  dispatch: string,
  cfg?: OrcaConfig,
  environment?: string,
): { ok: boolean; error?: string; raw?: unknown } {
  const res = runOrca(
    [
      'orchestration',
      'worker-stop',
      '--dispatch',
      dispatch,
      ...workerEnvArgs(environment),
      '--json',
    ],
    {
      cfg,
      timeoutMs: orcaConfigTimeout(cfg),
    },
  );
  return { ok: res.ok, error: res.ok ? undefined : res.error, raw: res.json };
}

export function releaseWorker(
  _root: string,
  dispatch: string,
  cfg?: OrcaConfig,
  environment?: string,
): { ok: boolean; error?: string; raw?: unknown } {
  const res = runOrca(
    [
      'orchestration',
      'worker-release',
      '--dispatch',
      dispatch,
      ...workerEnvArgs(environment),
      '--json',
    ],
    {
      cfg,
      timeoutMs: orcaConfigTimeout(cfg),
    },
  );
  return { ok: res.ok, error: res.ok ? undefined : res.error, raw: res.json };
}

export function showWorker(
  dispatch: string,
  cfg?: OrcaConfig,
  environment?: string,
): { ok: boolean; json?: unknown; error?: string } {
  const res = runOrca(
    [
      'orchestration',
      'worker-show',
      '--dispatch',
      dispatch,
      ...workerEnvArgs(environment),
      '--json',
    ],
    {
      cfg,
      timeoutMs: orcaConfigTimeout(cfg),
    },
  );
  return { ok: res.ok, json: res.json, error: res.ok ? undefined : res.error };
}

export function listWorkers(
  cfg?: OrcaConfig,
  environment?: string,
): { ok: boolean; json?: unknown; error?: string } {
  const res = runOrca(['orchestration', 'worker-list', ...workerEnvArgs(environment), '--json'], {
    cfg,
    timeoutMs: orcaConfigTimeout(cfg),
  });
  return { ok: res.ok, json: res.json, error: res.ok ? undefined : res.error };
}

export function removeWorktree(
  worktree: string,
  opts: { cfg?: OrcaConfig; force?: boolean; deleteBranch?: boolean } = {},
): { ok: boolean; error?: string; raw?: unknown } {
  const args = ['worktree', 'rm', '--worktree', worktree, '--json'];
  if (opts.force) args.push('--force');
  if (opts.deleteBranch) args.push('--delete-branch');
  const res = runOrca(args, { cfg: opts.cfg, timeoutMs: SPAWN_TIMEOUT });
  return { ok: res.ok, error: res.ok ? undefined : res.error, raw: res.json };
}

export function writeLaneIdentity(input: {
  worktreeAbs: string;
  root: string;
  repo: string;
  milestone: string;
  laneId: string;
  actor: string;
  worktreeId?: string;
  branch?: string;
  environment?: string;
}): void {
  writeRootPointer(input.worktreeAbs, input.root);
  writeLanePointer(input.worktreeAbs, {
    root: input.root,
    repo: input.repo,
    milestone: input.milestone,
    lane_id: input.laneId,
    actor: input.actor,
    worktree_id: input.worktreeId,
    branch: input.branch,
    environment: input.environment,
  });
}

export function readLaneIdentity(worktreeAbs: string): ReturnType<typeof readLanePointer> {
  return readLanePointer(worktreeAbs);
}
