import fs from 'node:fs';
import path from 'node:path';
import { approvalsDir, eventsPath, evidenceDir, locksDir, runtimeDir } from './config.js';
import { exists, writeAtomic } from './fsutil.js';
import { opsApprovalsDir, opsDir } from './ops.js';
import { resolveSessionKey, sessionLeasePath } from './session.js';

export interface GcOptions {
  /** Keep at most this many messages; oldest processed messages are retired. Default 1000. */
  maxMessages?: number;
  /** Processed approvals older than this are eligible. Default 30. */
  olderThanDays?: number;
  /** Delete evidence logs older than this many days. 0 keeps all evidence. */
  evidenceDays?: number;
  /** Without this, only report what would be removed. */
  apply?: boolean;
}

export interface GcGroup {
  removable: string[];
  bytes: number;
}

export interface GcOrca extends GcGroup {
  totalBindings: number;
  totalReservations: number;
  bindings: string[];
  reservations: string[];
  outbox: string[];
  lanes: string[];
}

export interface GcReport {
  root: string;
  cutoff: string;
  apply: boolean;
  runtimeBytesBefore: number;
  runtimeBytesAfter: number;
  messages: GcGroup & { total: number; max: number };
  approvals: GcGroup & { total: number };
  opsApprovals: GcGroup & { total: number };
  opsRuns: GcGroup & { total: number };
  presence: GcGroup;
  locks: GcGroup;
  sessions: GcGroup & { total: number };
  evidence: GcGroup & { files: number; removableBytes: number };
  events: { bytes: number };
  orca: GcOrca;
  failed: string[];
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function dirSize(dir: string): number {
  if (!exists(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    try {
      const st = fs.lstatSync(p);
      if (st.isDirectory()) total += dirSize(p);
      else if (st.isFile()) total += st.size;
    } catch {
      /* ignore unreadable entries */
    }
  }
  return total;
}

function walkFiles(dir: string): string[] {
  if (!exists(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(p));
    else if (entry.isFile()) out.push(p);
  }
  return out;
}

function fileSize(p: string): number {
  try {
    const st = fs.statSync(p);
    return st.isDirectory() ? dirSize(p) : st.size;
  } catch {
    return 0;
  }
}

function readJson<T>(p: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
  } catch {
    return null;
  }
}

function olderThan(ts: string | undefined, cutoffMs: number): boolean {
  if (!ts) return false;
  const t = new Date(ts).getTime();
  return Number.isFinite(t) && t < cutoffMs;
}

/**
 * Reclaim runtime space. The default call is a dry run; `apply: true` deletes
 * processed messages/approvals and stale presence/lock entries. Evidence logs
 * are only touched when `evidenceDays > 0`, because the TODO keeps only a
 * truncated tail.
 */
export function runGc(root: string, opts: GcOptions = {}): GcReport {
  const maxMessages = opts.maxMessages ?? 1000;
  const days = opts.olderThanDays ?? 30;
  const evidenceDays = opts.evidenceDays ?? 0;
  const apply = Boolean(opts.apply);
  const now = Date.now();
  const cutoffMs = now - Math.max(0, days) * 86_400_000;
  const cutoff = new Date(cutoffMs).toISOString();
  const runtime = runtimeDir(root);

  const before = dirSize(runtime);
  const messages: GcReport['messages'] = { total: 0, removable: [], bytes: 0, max: maxMessages };
  const approvals: GcReport['approvals'] = { total: 0, removable: [], bytes: 0 };
  const opsApprovals: GcReport['opsApprovals'] = { total: 0, removable: [], bytes: 0 };
  const opsRuns: GcReport['opsRuns'] = { total: 0, removable: [], bytes: 0 };
  const presence: GcGroup = { removable: [], bytes: 0 };
  const locks: GcGroup = { removable: [], bytes: 0 };
  const sessions: GcReport['sessions'] = { total: 0, removable: [], bytes: 0 };
  const evidence: GcReport['evidence'] = { files: 0, removable: [], bytes: 0, removableBytes: 0 };

  const msgDir = path.join(runtime, 'messages');
  if (exists(msgDir)) {
    const records: { path: string; status?: string; ts?: string }[] = [];
    for (const name of fs.readdirSync(msgDir)) {
      if (!name.endsWith('.json')) continue;
      const p = path.join(msgDir, name);
      const m = readJson<{
        status?: string;
        created_at?: string;
        acked_at?: string;
        canceled_at?: string;
        expires_at?: string;
      }>(p);
      if (!m) continue;
      messages.total++;
      const ts =
        m.status === 'acked'
          ? m.acked_at || m.created_at
          : m.status === 'canceled'
            ? m.canceled_at || m.created_at
            : m.status === 'expired'
              ? m.expires_at || m.created_at
              : m.status === 'failed'
                ? m.created_at
                : undefined;
      records.push({ path: p, status: m.status, ts });
    }
    // Retire by total count, not age: only processed messages are eligible,
    // oldest first, until the active store fits under the cap.
    const overflow = Math.max(0, records.length - maxMessages);
    const processed = records
      .filter((r) => ['acked', 'canceled', 'expired', 'failed'].includes(String(r.status)))
      .sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
    for (const r of processed.slice(0, overflow)) {
      messages.removable.push(r.path);
      messages.bytes += fileSize(r.path);
    }
  }

  const apDir = approvalsDir(root);
  if (exists(apDir)) {
    for (const name of fs.readdirSync(apDir)) {
      if (!name.endsWith('.json')) continue;
      const p = path.join(apDir, name);
      const a = readJson<{
        used_at?: string;
        superseded_at?: string;
        canceled_at?: string;
        created_at?: string;
      }>(p);
      if (!a) continue;
      approvals.total++;
      const done = a.used_at || a.superseded_at || a.canceled_at;
      if (olderThan(done, cutoffMs)) {
        approvals.removable.push(p);
        approvals.bytes += fileSize(p);
      }
    }
  }

  const oaDir = opsApprovalsDir(root);
  if (exists(oaDir)) {
    for (const name of fs.readdirSync(oaDir)) {
      if (!name.endsWith('.json')) continue;
      const p = path.join(oaDir, name);
      const a = readJson<{
        used_at?: string;
        canceled_at?: string;
        expires_at?: string;
        created_at?: string;
      }>(p);
      if (!a) continue;
      opsApprovals.total++;
      const done = a.used_at || a.canceled_at || a.expires_at;
      if (olderThan(done, cutoffMs)) {
        opsApprovals.removable.push(p);
        opsApprovals.bytes += fileSize(p);
      }
    }
  }

  const opsRunDir = opsDir(root);
  if (exists(opsRunDir)) {
    for (const name of fs.readdirSync(opsRunDir)) {
      if (!/\.(?:job\.json|log|log\.exit)$/.test(name)) continue;
      const p = path.join(opsRunDir, name);
      opsRuns.total++;
      if (name.endsWith('.job.json')) {
        const j = readJson<{ state?: string; finished_at?: string; started_at?: string }>(p);
        if (!j || j.state === 'running') continue;
        if (olderThan(j.finished_at || j.started_at, cutoffMs)) {
          opsRuns.removable.push(p);
          opsRuns.bytes += fileSize(p);
        }
      } else {
        // Runtime logs are matched to their approval job; never delete logs of
        // a still-running job.
        const approvalId = name.replace(/-[0-9]+\.log(?:\.exit)?$/, '');
        const jobPath = path.join(opsRunDir, `${approvalId}.job.json`);
        const job = exists(jobPath) ? readJson<{ state?: string }>(jobPath) : null;
        if (job?.state === 'running') continue;
        let mtimeIso = '';
        try {
          mtimeIso = new Date(fs.statSync(p).mtimeMs).toISOString();
        } catch {
          continue;
        }
        if (olderThan(mtimeIso, cutoffMs)) {
          opsRuns.removable.push(p);
          opsRuns.bytes += fileSize(p);
        }
      }
    }
  }

  // Presence is ephemeral: anything older than a day is safe to drop.
  const presenceDir = path.join(msgDir, 'presence');
  if (exists(presenceDir)) {
    for (const name of fs.readdirSync(presenceDir)) {
      if (!name.endsWith('.json')) continue;
      const p = path.join(presenceDir, name);
      const d = readJson<{ last_seen?: string }>(p);
      if (d && olderThan(d.last_seen, now - 86_400_000)) {
        presence.removable.push(p);
        presence.bytes += fileSize(p);
      }
    }
  }

  // A lock held for over an hour is stale; active locks are short-lived.
  const lockDir = locksDir(root);
  if (exists(lockDir)) {
    for (const name of fs.readdirSync(lockDir)) {
      if (!name.endsWith('.lock')) continue;
      const p = path.join(lockDir, name);
      try {
        if (fs.statSync(p).mtimeMs < now - 3_600_000) {
          locks.removable.push(p);
          locks.bytes += fileSize(p);
        }
      } catch {
        /* ignore */
      }
    }
  }

  // Session leases are per-session; keep the calling session's lease even if
  // its file is old, since another live process may still own it.
  const sessionsDir = path.join(runtime, 'sessions');
  if (exists(sessionsDir)) {
    const currentKey = resolveSessionKey();
    const currentPath = currentKey ? sessionLeasePath(root, currentKey) : null;
    for (const name of fs.readdirSync(sessionsDir)) {
      if (!name.endsWith('.json')) continue;
      const p = path.join(sessionsDir, name);
      const s = readJson<{ at?: string }>(p);
      if (!s) continue;
      sessions.total++;
      if (currentPath && p === currentPath) continue;
      if (olderThan(s.at, cutoffMs)) {
        sessions.removable.push(p);
        sessions.bytes += fileSize(p);
      }
    }
  }

  const evDir = evidenceDir(root);
  const evidenceFiles = walkFiles(evDir);
  evidence.files = evidenceFiles.length;
  for (const p of evidenceFiles) {
    const size = fileSize(p);
    evidence.bytes += size;
    if (evidenceDays > 0) {
      try {
        if (fs.statSync(p).mtimeMs < now - evidenceDays * 86_400_000) {
          evidence.removable.push(p);
          evidence.removableBytes += size;
        }
      } catch {
        /* ignore */
      }
    }
  }

  const orca: GcOrca = {
    removable: [],
    bytes: 0,
    totalBindings: 0,
    totalReservations: 0,
    bindings: [],
    reservations: [],
    outbox: [],
    lanes: [],
  };
  const orcaDir = path.join(runtime, 'orca');
  const agentsFile = path.join(orcaDir, 'agents.json');
  let agentsDoc: {
    agents?: Record<string, { last_seen?: string; dispatch?: string; state?: string }>;
    reservations?: Record<string, { created_at?: string; claimed_at?: string }>;
  } | null = null;
  if (exists(agentsFile)) {
    agentsDoc = readJson(agentsFile);
    if (agentsDoc) {
      const agents = agentsDoc.agents || {};
      const reservations = agentsDoc.reservations || {};
      orca.totalBindings = Object.keys(agents).length;
      orca.totalReservations = Object.keys(reservations).length;
      for (const [actor, a] of Object.entries(agents)) {
        // Keep manual terminal bindings: a missing dispatch is not proof that
        // the terminal is dead. Only an explicit terminal state is retirable.
        const terminal = ['stopped', 'done', 'failed', 'handed_off', 'released'].includes(
          String(a.state),
        );
        if (terminal && olderThan(a.last_seen, cutoffMs)) orca.bindings.push(actor);
      }
      for (const [id, r] of Object.entries(reservations)) {
        if (!r.claimed_at && olderThan(r.created_at, cutoffMs)) orca.reservations.push(id);
      }
      if (orca.bindings.length || orca.reservations.length) {
        // The file is rewritten on apply; account for its current size once.
        orca.bytes += fileSize(agentsFile);
      }
    }
  }
  const outboxDir = path.join(orcaDir, 'outbox');
  if (exists(outboxDir)) {
    for (const name of fs.readdirSync(outboxDir)) {
      const p = path.join(outboxDir, name);
      try {
        if (fs.statSync(p).mtimeMs < cutoffMs) {
          orca.outbox.push(p);
          orca.removable.push(p);
          orca.bytes += fileSize(p);
        }
      } catch {
        /* ignore */
      }
    }
  }
  const lanesDir = path.join(runtime, 'lanes');
  if (exists(lanesDir)) {
    for (const name of fs.readdirSync(lanesDir)) {
      if (!name.endsWith('.json')) continue;
      const p = path.join(lanesDir, name);
      const l = readJson<{
        lane_id?: string;
        state?: string;
        updated_at?: string;
        created_at?: string;
      }>(p);
      if (!l) continue;
      if (!['released', 'failed'].includes(String(l.state))) continue;
      if (!olderThan(l.updated_at || l.created_at, cutoffMs)) continue;
      orca.lanes.push(p);
      orca.removable.push(p);
      orca.bytes += fileSize(p);
      const specDir = path.join(lanesDir, String(l.lane_id || name.replace(/\.json$/, '')));
      if (exists(specDir)) {
        orca.removable.push(specDir);
        orca.bytes += dirSize(specDir);
      }
    }
  }

  const failed: string[] = [];
  if (apply) {
    for (const p of [
      ...messages.removable,
      ...approvals.removable,
      ...opsApprovals.removable,
      ...opsRuns.removable,
      ...presence.removable,
      ...locks.removable,
      ...sessions.removable,
      ...evidence.removable,
      ...orca.removable,
    ]) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch (e) {
        failed.push(`${p}: ${(e as Error).message}`);
      }
    }
    if (agentsDoc && (orca.bindings.length || orca.reservations.length)) {
      try {
        const agents = { ...(agentsDoc.agents || {}) };
        const reservations = { ...(agentsDoc.reservations || {}) };
        for (const actor of orca.bindings) delete agents[actor];
        for (const id of orca.reservations) delete reservations[id];
        writeAtomic(
          agentsFile,
          `${JSON.stringify({ ...agentsDoc, agents, reservations }, null, 2)}\n`,
        );
      } catch (e) {
        failed.push(`${agentsFile}: ${(e as Error).message}`);
      }
    }
  }

  return {
    root,
    cutoff,
    apply,
    runtimeBytesBefore: before,
    runtimeBytesAfter: apply ? dirSize(runtime) : before,
    messages,
    approvals,
    opsApprovals,
    opsRuns,
    presence,
    locks,
    sessions,
    evidence,
    events: { bytes: exists(eventsPath(root)) ? fileSize(eventsPath(root)) : 0 },
    orca,
    failed,
  };
}

export function formatGcReport(r: GcReport): string {
  const lines = [
    `GC ${r.apply ? '已执行' : 'dry-run（加 --apply 执行删除）'}`,
    `截止时间: ${r.cutoff}`,
    `runtime: ${formatBytes(r.runtimeBytesBefore)}${r.apply ? ` -> ${formatBytes(r.runtimeBytesAfter)}` : ''}`,
    `消息: ${r.messages.removable.length}/${r.messages.total} 个可退役 (${formatBytes(r.messages.bytes)})，上限 ${r.messages.max}`,
    `审批: ${r.approvals.removable.length}/${r.approvals.total} 个可删除 (${formatBytes(r.approvals.bytes)})`,
    `运维审批: ${r.opsApprovals.removable.length}/${r.opsApprovals.total} 个可删除 (${formatBytes(r.opsApprovals.bytes)})`,
    `运维 job/log: ${r.opsRuns.removable.length}/${r.opsRuns.total} 个可删除 (${formatBytes(r.opsRuns.bytes)})`,
    `在线状态: ${r.presence.removable.length} 个 (${formatBytes(r.presence.bytes)})`,
    `锁: ${r.locks.removable.length} 个 (${formatBytes(r.locks.bytes)})`,
    `Session lease: ${r.sessions.removable.length}/${r.sessions.total} 个可删除 (${formatBytes(r.sessions.bytes)})`,
    `证据: ${r.evidence.files} 个文件, ${formatBytes(r.evidence.bytes)}` +
      (r.evidence.removable.length
        ? `；可删除 ${r.evidence.removable.length} 个 (${formatBytes(r.evidence.removableBytes)})`
        : ''),
    `事件日志: ${formatBytes(r.events.bytes)}（不自动清理）`,
    `Orca: 绑定 ${r.orca.bindings.length}/${r.orca.totalBindings}、reservation ${r.orca.reservations.length}/${r.orca.totalReservations}、outbox ${r.orca.outbox.length}、lane ${r.orca.lanes.length} (${formatBytes(r.orca.bytes)})`,
    '',
    r.failed.length ? `删除失败 ${r.failed.length} 个：\n  ${r.failed.join('\n  ')}` : '',
    r.apply
      ? r.failed.length
        ? '部分文件删除失败；见上方列表。'
        : '已删除符合条件的文件。'
      : '未删除任何文件。确认无误后加 --apply。',
    '注意：证据默认保留；只有显式传 --evidence-days N 才会删除旧证据。',
  ].filter((line) => line !== '');
  return lines.join('\n');
}
