import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type Actor, actorKey, actorMatches, sameActor } from './actors.js';
import { runtimeDir } from './config.js';
import { ensureDir, exists, isoNow, readText, writeAtomic } from './fsutil.js';
import type { Role } from './types.js';

export type TimeboxStatus = 'active' | 'done' | 'canceled';
export type TimeboxState = 'scheduled' | 'active' | 'at_risk' | 'overdue' | 'done' | 'canceled';

export interface TimeboxExtensionRequest {
  minutes: number;
  reason: string;
  requested_at: string;
  requested_by: Actor;
}

export interface TimeboxExtension {
  minutes: number;
  reason?: string;
  at: string;
  by: Actor;
  source: 'direct' | 'approval';
}

export interface TimeboxPush {
  at: string;
  kind:
    | 'assigned'
    | 'checkpoint'
    | 'near_deadline'
    | 'overdue'
    | 'manual'
    | 'extension_request'
    | 'extension_approved'
    | 'extension_denied'
    | 'extended'
    | 'checkin'
    | 'done'
    | 'canceled';
  text: string;
  by?: Actor;
  message_id?: string;
  escalation_message_id?: string;
}

export interface TimeboxCheckin {
  at: string;
  by: Actor;
  note: string;
  eta_min?: number;
}

/** Runtime state for one assigned time window. */
export interface Timebox {
  id: string;
  title: string;
  description?: string;
  assigner: Actor;
  owner: Actor;
  created_at: string;
  start_at: string;
  due_at: string;
  window_sec: number;
  checkpoints_sec: number[];
  checkpoint_notified_at: (string | null)[];
  near_notified_at?: string;
  overdue_notified_at?: string;
  status: TimeboxStatus;
  extension_request?: TimeboxExtensionRequest | null;
  extensions: TimeboxExtension[];
  pushes: TimeboxPush[];
  checkins: TimeboxCheckin[];
  last_checkin?: TimeboxCheckin | null;
  completed_at?: string;
  used_sec?: number;
  early_sec?: number;
  outcome?: 'done' | 'canceled';
  on_miss?: 'push_then_escalate' | 'none';
  updated_at?: string;
}

export type TimeboxView = Timebox & {
  /** Derived (not stored) state at now. */
  state: TimeboxState;
  remaining_ms: number;
  elapsed_ms: number;
  near_threshold_ms: number;
};

const TIMEBOX_ID_RE = /^tb-[A-Za-z0-9-]+$/;
const MS = 1000;
export const DEFAULT_NEAR_MS = 5 * 60 * MS;

export function timeboxesDir(root: string): string {
  return path.join(runtimeDir(root), 'timeboxes');
}

export function newTimeboxId(): string {
  return `tb-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function timeboxNearThresholdMs(tb: Pick<Timebox, 'window_sec'>): number {
  const windowMs = Math.max(1, tb.window_sec) * MS;
  return Math.min(DEFAULT_NEAR_MS, Math.max(1, Math.round(windowMs * 0.2)));
}

export function timeboxState(tb: Timebox, now = Date.now()): TimeboxState {
  if (tb.status === 'done') return 'done';
  if (tb.status === 'canceled') return 'canceled';
  const start = Date.parse(tb.start_at);
  const due = Date.parse(tb.due_at);
  if (Number.isFinite(start) && now < start) return 'scheduled';
  if (Number.isFinite(due) && now >= due) return 'overdue';
  const remaining = Number.isFinite(due) ? due - now : 0;
  if (remaining <= timeboxNearThresholdMs(tb)) return 'at_risk';
  return 'active';
}

export function timeboxView(tb: Timebox, now = Date.now()): TimeboxView {
  const start = Date.parse(tb.start_at);
  const due = Date.parse(tb.due_at);
  const elapsed = Number.isFinite(start) ? Math.max(0, now - start) : 0;
  const remaining = Number.isFinite(due) ? due - now : -elapsed;
  return {
    ...tb,
    state: timeboxState(tb, now),
    remaining_ms: remaining,
    elapsed_ms: elapsed,
    near_threshold_ms: timeboxNearThresholdMs(tb),
  };
}

export function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.round(Math.abs(ms) / MS));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function timeboxActorLabel(a?: Actor | null): string {
  return a ? actorKey(a) : '?';
}

const TIMEBOX_STATUSES: TimeboxStatus[] = ['active', 'done', 'canceled'];

/** Validate and normalize a persisted timebox record (skip corrupt/unsupported files). */
function parseTimeboxRecord(raw: unknown): Timebox | null {
  if (!raw || typeof raw !== 'object') return null;
  const tb = raw as Partial<Timebox> & Record<string, unknown>;
  if (typeof tb.id !== 'string' || !TIMEBOX_ID_RE.test(tb.id)) return null;
  if (typeof tb.title !== 'string') return null;
  for (const key of ['assigner', 'owner'] as const) {
    const a = tb[key] as Partial<Actor> | undefined;
    if (!a || typeof a !== 'object' || typeof a.role !== 'string') return null;
  }
  if (typeof tb.created_at !== 'string') return null;
  if (typeof tb.start_at !== 'string' || !Number.isFinite(Date.parse(tb.start_at))) return null;
  if (typeof tb.due_at !== 'string' || !Number.isFinite(Date.parse(tb.due_at))) return null;
  if (typeof tb.window_sec !== 'number' || !Number.isFinite(tb.window_sec) || tb.window_sec <= 0) {
    return null;
  }
  if (!TIMEBOX_STATUSES.includes(tb.status as TimeboxStatus)) return null;
  const checkpoints = Array.isArray(tb.checkpoints_sec)
    ? tb.checkpoints_sec.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
    : [];
  return {
    ...(tb as Timebox),
    checkpoints_sec: checkpoints,
    checkpoint_notified_at: Array.isArray(tb.checkpoint_notified_at)
      ? (tb.checkpoint_notified_at as (string | null)[])
      : checkpoints.map(() => null),
    extensions: Array.isArray(tb.extensions) ? tb.extensions : [],
    pushes: Array.isArray(tb.pushes) ? tb.pushes : [],
    checkins: Array.isArray(tb.checkins) ? tb.checkins : [],
    last_checkin: tb.last_checkin ?? null,
    extension_request: tb.extension_request ?? null,
  };
}

const ROLE_RANK: Record<string, number> = {
  system: 0,
  todo: 1,
  test: 1,
  plan: 2,
  ops: 2,
  main: 3,
  user: 4,
};

/** Can `caller` assign a timebox to `target`? Strictly superior → subordinate. */
export function canAssignTimebox(caller: Actor, target: Actor): { ok: boolean; reason?: string } {
  if (target.role === 'user' || target.role === 'system') {
    return {
      ok: false,
      reason: '时间盒只能指派给 agent（main/plan/ops/todo/test），不能指派给 user/system',
    };
  }
  if (caller.role === 'user') return { ok: true };
  if (caller.role === 'main') {
    if (target.role === 'plan' || target.role === 'ops') return { ok: true };
    return {
      ok: false,
      reason: `main 只能给直接下属 plan/ops 指派时间盒；${target.role} 由 plan 指派`,
    };
  }
  if (caller.role === 'plan') {
    if (
      (target.role === 'todo' || target.role === 'test') &&
      caller.repo &&
      caller.repo === target.repo
    ) {
      return { ok: true };
    }
    return { ok: false, reason: 'plan 只能给同仓的 todo/test 指派时间盒' };
  }
  return { ok: false, reason: `角色 ${caller.role} 不能指派时间盒；由上级 agent/user 指派` };
}

/** Is `caller` the assigner or an ancestor/更高层 of the assigner? */
export function canManageTimebox(caller: Actor, tb: Timebox): boolean {
  // plan is a repo-level identity; tolerate legacy 1.20.0 records whose
  // assigner was saved from a lane worktree as plan@repo/Mn.
  const callerNorm = caller.role === 'plan' ? { role: 'plan' as const, repo: caller.repo } : caller;
  const assignerNorm =
    tb.assigner.role === 'plan' ? { role: 'plan' as const, repo: tb.assigner.repo } : tb.assigner;
  if (sameActor(callerNorm, assignerNorm)) return true;
  if (caller.role === 'user') return true;
  if (caller.role === 'system') return true;
  const cr = ROLE_RANK[caller.role] ?? 0;
  const ar = ROLE_RANK[tb.assigner.role] ?? 0;
  if (cr <= ar) return false;
  // A different plan/ops in another repo is not an ancestor of this owner.
  if (caller.role === 'plan' && tb.assigner.role !== 'plan') {
    return Boolean(caller.repo && tb.owner.repo && caller.repo === tb.owner.repo);
  }
  if (caller.role === 'ops') return Boolean(caller.repo && caller.repo === tb.owner.repo);
  return true;
}

/**
 * Does `caller` own this timebox? Repo-level owners (e.g. todo@repo) accept
 * any lane-bound session in that repo, matching message routing semantics;
 * lane-bound owners require the exact lane.
 */
export function sameTimeboxOwner(caller: Actor, owner: Actor): boolean {
  return actorMatches(owner, caller);
}

/** Owner or assigner/higher can mark a timebox done. */
export function canCloseTimebox(caller: Actor, tb: Timebox): boolean {
  return sameTimeboxOwner(caller, tb.owner) || canManageTimebox(caller, tb);
}

/** Only a superior/assigner/user can cancel a timebox; owners cannot self-cancel. */
export function canCancelTimebox(caller: Actor, tb: Timebox): boolean {
  return canManageTimebox(caller, tb);
}

/** Owner (including repo-level lanes) or user/system reports progress. */
export function canCheckinTimebox(caller: Actor, tb: Timebox): boolean {
  return sameTimeboxOwner(caller, tb.owner) || caller.role === 'user' || caller.role === 'system';
}

export class TimeboxStore {
  root: string;
  dir: string;

  constructor(root: string) {
    this.root = root;
    this.dir = timeboxesDir(root);
    ensureDir(this.dir);
  }

  private file(id: string): string | null {
    if (!TIMEBOX_ID_RE.test(id)) return null;
    return path.join(this.dir, `${id}.json`);
  }

  list(): Timebox[] {
    if (!exists(this.dir)) return [];
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json') && !n.startsWith('.'));
    } catch {
      return [];
    }
    const out: Timebox[] = [];
    for (const n of names) {
      try {
        const tb = parseTimeboxRecord(JSON.parse(readText(path.join(this.dir, n))));
        if (tb) out.push(tb);
      } catch {
        /* skip malformed record */
      }
    }
    return out.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  get(idOrPrefix: string): Timebox | null {
    const key = idOrPrefix.trim();
    const direct = this.file(key);
    if (direct && exists(direct)) {
      try {
        return parseTimeboxRecord(JSON.parse(readText(direct)));
      } catch {
        return null;
      }
    }
    if (!key.startsWith('tb-')) return null;
    const matches = this.list().filter((t) => t.id.startsWith(key));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(`时间盒前缀 ${key} 不唯一：${matches.map((t) => t.id).join(', ')}`);
    }
    return null;
  }

  save(tb: Timebox): Timebox {
    const p = this.file(tb.id);
    if (!p) throw new Error(`非法 timebox id: ${tb.id}`);
    const record: Timebox = { ...tb, updated_at: isoNow() };
    ensureDir(this.dir);
    writeAtomic(p, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  }
}

export function timeboxTickFile(root: string): string {
  return path.join(timeboxesDir(root), '.tick.json');
}

export interface TimeboxTickHeartbeat {
  at: string;
  pid: number;
  version?: string;
}

export function writeTimeboxTickHeartbeat(root: string, now = Date.now(), version?: string): void {
  try {
    ensureDir(timeboxesDir(root));
    const hb: TimeboxTickHeartbeat = {
      at: new Date(now).toISOString(),
      pid: process.pid,
      ...(version ? { version } : {}),
    };
    writeAtomic(timeboxTickFile(root), `${JSON.stringify(hb, null, 2)}\n`);
  } catch {
    /* heartbeat is best-effort */
  }
}

export function readTimeboxTickHeartbeat(root: string): TimeboxTickHeartbeat | null {
  const file = timeboxTickFile(root);
  if (!exists(file)) return null;
  try {
    const raw = JSON.parse(readText(file)) as Partial<TimeboxTickHeartbeat>;
    if (!raw || typeof raw.at !== 'string') return null;
    return {
      at: raw.at,
      pid: typeof raw.pid === 'number' ? raw.pid : 0,
      ...(typeof raw.version === 'string' ? { version: raw.version } : {}),
    };
  } catch {
    return null;
  }
}

export function timeboxStateLabel(state: TimeboxState): string {
  switch (state) {
    case 'scheduled':
      return '未开始';
    case 'active':
      return '推进中';
    case 'at_risk':
      return '临近截止';
    case 'overdue':
      return '已超时';
    case 'done':
      return '已完成';
    case 'canceled':
      return '已取消';
  }
}

export function timeboxRemainingText(v: TimeboxView): string {
  if (v.state === 'scheduled') return `开始于 ${v.start_at}`;
  if (v.state === 'done')
    return `用时 ${formatDurationMs((v.used_sec ?? 0) * 1000)} / 窗口 ${formatDurationMs(v.window_sec * 1000)}`;
  if (v.state === 'canceled') return '已取消';
  if (v.state === 'overdue')
    return `超时 ${formatDurationMs(-v.remaining_ms)} / 窗口 ${formatDurationMs(v.window_sec * 1000)}`;
  return `剩余 ${formatDurationMs(v.remaining_ms)} / 窗口 ${formatDurationMs(v.window_sec * 1000)}`;
}

/** One-line CLI/MCP summary for a timebox. */
export function formatTimeboxLine(v: TimeboxView): string {
  const oneLine = (s: string) =>
    String(s ?? '')
      .replace(/\s*[\r\n]+\s*/g, ' ')
      .trim();
  const ext = v.extension_request
    ? ` · 延期待批 +${v.extension_request.minutes} 分钟（${oneLine(v.extension_request.reason)}）`
    : '';
  const assigner = timeboxActorLabel(v.assigner);
  const owner = timeboxActorLabel(v.owner);
  const title = oneLine(v.title) || '(untitled)';
  return `${v.id} [${timeboxStateLabel(v.state)}] ${title} · ${assigner} → ${owner} · ${timeboxRemainingText(v)}${ext}`;
}

/** Multi-line detail for timebox_status(id=...). */
export function formatTimeboxDetail(v: TimeboxView): string {
  const lines = [
    formatTimeboxLine(v),
    `  start: ${v.start_at}  due: ${v.due_at}`,
    `  checkpoints: ${v.checkpoints_sec.length ? v.checkpoints_sec.map((s) => formatDurationMs(s * 1000)).join(', ') : '(none)'}`,
  ];
  if (v.description) lines.push(`  description: ${v.description}`);
  if (v.last_checkin) {
    lines.push(
      `  last_checkin: ${v.last_checkin.at} · ${timeboxActorLabel(v.last_checkin.by)} · ${v.last_checkin.note}` +
        (v.last_checkin.eta_min !== undefined ? `（预计还需 ${v.last_checkin.eta_min} 分钟）` : ''),
    );
  }
  if (v.extension_request) {
    lines.push(
      `  extension_request: +${v.extension_request.minutes} 分钟 · ${v.extension_request.reason} · ${v.extension_request.requested_at}`,
    );
  }
  if (v.pushes.length) {
    const last = v.pushes[v.pushes.length - 1];
    lines.push(`  pushes: ${v.pushes.length}（最近: ${last.kind} · ${last.text}）`);
  }
  return lines.join('\n');
}

/** Validate and normalize a target actor string. */
export function parseTimeboxTarget(to: string): Actor {
  const text = String(to || '').trim();
  if (!text) throw new Error('timebox 需要指定 to（例如 main / plan@repo / todo@repo/M3）');
  const at = text.indexOf('@');
  const role = (at < 0 ? text : text.slice(0, at)) as Role;
  const valid: Role[] = ['main', 'plan', 'ops', 'todo', 'test'];
  if (!valid.includes(role)) {
    throw new Error(`无效的 timebox owner 角色 ${role}；允许 main/plan/ops/todo/test`);
  }
  let repo: string | undefined;
  let lane: string | undefined;
  if (at >= 0) {
    let rest = text.slice(at + 1);
    const slash = rest.lastIndexOf('/');
    if (slash >= 0) {
      const candidate = rest.slice(slash + 1);
      if (!/^M\d+$/.test(candidate)) throw new Error(`无效的 milestone/lane ${candidate}`);
      lane = candidate;
      rest = rest.slice(0, slash);
    }
    repo = rest || undefined;
    if (!repo) throw new Error(`timebox owner ${text} 缺少仓库 id`);
  }
  if (role === 'main' && (repo || lane)) throw new Error('main 没有仓库/lane');
  if (role !== 'main' && !repo)
    throw new Error(
      `${role} 需要仓库 id（例如 ${role}@repo${role === 'todo' || role === 'test' ? '/M3' : ''}）`,
    );
  if (role === 'plan' && lane) throw new Error('plan 不能绑定 lane');
  return lane ? { role, repo, lane } : { role, repo };
}
