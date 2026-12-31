import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gitMutationReason, opsMutationReason } from './command-guard.js';
import { runtimeDir } from './config.js';
import { ensureDir, exists, readText, writeAtomic } from './fsutil.js';
import type { Role } from './types.js';

/** One-shot approval for an irreversible ops action (deploy/restart/rollback). */
export interface OpsApproval {
  id: string;
  repo: string;
  target: string;
  command: string;
  reason: string;
  /** Plain-language description of what the command does / its impact. */
  summary?: string;
  /** SHA-256 of the approved fields, to detect edits between review and apply. */
  content_hash?: string;
  /** Set when main auto-approved this action during an active incident. */
  incident_id?: string;
  artifact?: string;
  rollback?: string;
  timeout_ms?: number;
  /** Resource keys this action touches (defaults to [target]). */
  resources?: string[];
  /** Auto-approved read-only diagnostic/verify command (no mutations). */
  read_only?: boolean;
  /** Set when main/user explicitly confirmed a resource overlap (parallel ops). */
  parallel_confirmed_at?: string;
  parallel_confirmed_by?: string;
  parallel_confirm_reason?: string;
  /** Active approval ids the confirmation covered. */
  parallel_confirmed_with?: string[];
  requested_by: Role;
  created_at: string;
  expires_at: string;
  approved_at?: string;
  approved_by?: string;
  canceled_at?: string;
  cancel_reason?: string;
  /** Set immediately before the command runs; a second apply must refuse. */
  started_at?: string;
  used_at?: string;
  exit_code?: number;
  head?: string;
  tree?: string;
}

export type OpsApprovalState = 'pending' | 'approved' | 'used' | 'canceled' | 'expired';

const OPS_ID_RE = /^op-[A-Za-z0-9-]+$/;
const TTL_MS = 60 * 60 * 1000;

type OpsContentFields = Pick<
  OpsApproval,
  | 'repo'
  | 'target'
  | 'command'
  | 'reason'
  | 'summary'
  | 'artifact'
  | 'rollback'
  | 'timeout_ms'
  | 'requested_by'
  | 'resources'
>;

/** Stable fingerprint of the fields a user reviews before approving. */
export function opsContentHash(input: OpsContentFields): string {
  const canonical = {
    repo: input.repo,
    target: input.target,
    command: input.command,
    reason: input.reason,
    summary: input.summary ?? null,
    artifact: input.artifact ?? null,
    rollback: input.rollback ?? null,
    timeout_ms: input.timeout_ms ?? null,
    requested_by: input.requested_by,
    // Legacy approvals have no resources field; keep their hash stable.
    ...(input.resources ? { resources: input.resources } : {}),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** Legacy records without a hash are left readable; new ones are checked. */
export function opsContentIntact(a: OpsApproval): boolean {
  return !a.content_hash || a.content_hash === opsContentHash(a);
}

export function opsApprovalsDir(root: string): string {
  return path.join(runtimeDir(root), 'ops-approvals');
}

export function createOpsApproval(
  root: string,
  input: Omit<OpsApproval, 'id' | 'created_at' | 'expires_at' | 'approved_at' | 'used_at'>,
): OpsApproval {
  const id = `op-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const now = Date.now();
  const rec: OpsApproval = {
    ...input,
    id,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + TTL_MS).toISOString(),
  };
  rec.content_hash = opsContentHash(rec);
  const p = path.join(opsApprovalsDir(root), `${id}.json`);
  ensureDir(path.dirname(p));
  writeAtomic(p, `${JSON.stringify(rec, null, 2)}\n`);
  return rec;
}

export function readOpsApproval(root: string, id: string): OpsApproval | null {
  if (!OPS_ID_RE.test(id)) return null;
  const p = path.join(opsApprovalsDir(root), `${id}.json`);
  if (!exists(p)) return null;
  try {
    const rec = JSON.parse(readText(p)) as OpsApproval;
    if (!rec || rec.id !== id || !OPS_ID_RE.test(rec.id)) return null;
    return rec;
  } catch {
    return null;
  }
}

export function writeOpsApproval(root: string, approval: OpsApproval): void {
  if (!OPS_ID_RE.test(approval.id)) throw new Error(`非法运维审批 id: ${approval.id}`);
  const p = path.join(opsApprovalsDir(root), `${approval.id}.json`);
  writeAtomic(p, `${JSON.stringify(approval, null, 2)}\n`);
}

export function listOpsApprovals(root: string): OpsApproval[] {
  const dir = opsApprovalsDir(root);
  if (!exists(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return JSON.parse(readText(path.join(dir, f))) as OpsApproval;
      } catch {
        return null;
      }
    })
    .filter((x): x is OpsApproval => !!x)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Exact id or a unique prefix (e.g. `op-m3k9`). */
export function resolveOpsApproval(root: string, idOrPrefix: string): OpsApproval | null {
  const key = idOrPrefix.trim();
  const exact = readOpsApproval(root, key);
  if (exact) return exact;
  if (!key.startsWith('op-')) return null;
  const matches = listOpsApprovals(root).filter((a) => a.id.startsWith(key));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`运维审批前缀 ${key} 不唯一：${matches.map((a) => a.id).join(', ')}`);
  }
  return null;
}

/** Normalize resource keys: target is always included; extra keys are trimmed/deduped. */
export function normalizeOpsResources(target: string, resources?: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const value = String(raw).trim();
    if (!value) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(value);
  };
  add(target);
  for (const r of resources ?? []) add(r);
  return out;
}

/** Resource keys an approval touches (legacy records fall back to target). */
export function opsResourcesOf(a: Pick<OpsApproval, 'target' | 'resources'>): string[] {
  return a.resources?.length ? a.resources : [a.target];
}

/** Overlapping resource keys (case-insensitive). Read-only ops never conflict. */
export function opsResourceOverlap(
  a: Pick<OpsApproval, 'target' | 'resources'>,
  b: Pick<OpsApproval, 'target' | 'resources'>,
): string[] {
  const map = new Map(opsResourcesOf(a).map((r) => [r.toLowerCase(), r]));
  const out: string[] = [];
  for (const r of opsResourcesOf(b)) {
    const hit = map.get(r.toLowerCase());
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/**
 * Conservative static check for `ops_request(read_only=true)`: returns a
 * refusal reason when the command may mutate state, or null when it looks
 * read-only. This is a guardrail for auto-approval, not a sandbox: scripts
 * must carry an explicit read-only marker (--dry-run/--check/precheck/只读).
 */
export function opsReadOnlyViolation(command: string): string | null {
  const cmd = command.trim();
  if (!cmd) return '命令为空';
  const opsMut = opsMutationReason(cmd);
  if (opsMut) return opsMut.reason;
  const gitMut = gitMutationReason(cmd);
  if (gitMut) return `git ${gitMut}`;
  if (/(^|\s)--apply\b/i.test(cmd)) return '包含 --apply 写入开关';
  if (/(^|[^<>=!-])>{1,2}(?!&)/.test(cmd)) return '包含 shell 输出重定向';
  if (
    /\b(?:rm|rmdir|mv|cp|install|touch|mkdir|chmod|chown|chgrp|ln|truncate|dd|tee|kill|pkill|killall|systemctl|service|crontab|ufw|iptables|nft|mount|umount|reboot|shutdown|docker|podman|kubectl|helm|scp|rsync|sftp)\b/i.test(
      cmd,
    )
  ) {
    return '包含写文件/进程/服务/容器等变更命令';
  }
  if (/\b(?:sed|perl)\s+-i\b/i.test(cmd)) return '包含原地编辑（sed/perl -i）';
  if (
    /\b(?:python3?|node|bash|sh|zsh|ruby|perl)\b/i.test(cmd) &&
    !/(--dry-run|--check|--precheck|--verify|--read-only|--readonly|--plan\b|dry[-_]?run|precheck|read[-_]?only|只读|PHASE=(?:precheck|dry|verify|readonly))/i.test(
      cmd,
    )
  ) {
    return '脚本命令缺少只读标记（--dry-run / --check / --precheck / --read-only / 只读）';
  }
  return null;
}

/** Short resource-key hints (advisory): prose keys make parallel conflicts noisy. */
export function opsResourceAdvisory(target: string, resources?: string[]): string[] {
  const out: string[] = [];
  const extras = (resources ?? []).filter((r) => r !== target);
  for (const r of extras) {
    if (/[\r\n]/.test(r) || r.length > 64 || /\s/.test(r)) {
      out.push(
        `resource 看起来是说明而不是短资源键（${r.length} 字符，含空格/换行）：请用 host:leaf / path:/... / dataset:cn / svc:name 这类短 key；当前值: "${r.slice(0, 60)}"`,
      );
    }
  }
  if (extras.length > 8) out.push(`额外 resources 数量 ${extras.length} 过多（建议 ≤ 8 个短 key）`);
  return [...new Set(out)];
}

/** True while an ops approval is executing (started, not finished, within timeout+grace). */
export function opsInFlight(a: OpsApproval, now = Date.now()): boolean {
  if (a.used_at || a.canceled_at || !a.started_at) return false;
  const started = Date.parse(a.started_at);
  if (!Number.isFinite(started)) return false;
  const ttl = (a.timeout_ms ?? 600_000) + 300_000;
  return now - started < ttl;
}

/**
 * Active for parallel conflict purposes: approved and still pending execution,
 * or currently executing. Unapproved pending requests are not blocking until
 * main approves them.
 */
export function opsApprovalConflictActive(a: OpsApproval, now = Date.now()): boolean {
  if (a.canceled_at || a.used_at) return false;
  if (a.started_at) return opsInFlight(a, now);
  if (!a.approved_at) return false;
  if (new Date(a.expires_at).getTime() <= now) return false;
  return true;
}

/** Pending or active (used for display/request-time warnings). */
export function opsApprovalPendingOrActive(a: OpsApproval, now = Date.now()): boolean {
  if (a.canceled_at || a.used_at) return false;
  if (a.started_at) return opsInFlight(a, now);
  if (new Date(a.expires_at).getTime() <= now) return false;
  return true;
}

export interface OpsConflict {
  id: string;
  resources: string[];
}

/** Other approvals overlapping this one's resources. */
export function opsConflicts(
  a: OpsApproval,
  others: OpsApproval[],
  opts: { now?: number; includePending?: boolean } = {},
): OpsConflict[] {
  const now = opts.now ?? Date.now();
  const out: OpsConflict[] = [];
  if (a.read_only) return out;
  for (const o of others) {
    if (o.id === a.id || o.read_only) continue;
    if (opts.includePending) {
      if (!opsApprovalPendingOrActive(o, now)) continue;
    } else if (!opsApprovalConflictActive(o, now)) {
      continue;
    }
    const resources = opsResourceOverlap(a, o);
    if (resources.length) out.push({ id: o.id, resources });
  }
  return out;
}

/** Did main confirm these two approvals may run in parallel with each other? */
export function opsParallelConfirmed(a: OpsApproval, b: OpsApproval): boolean {
  return Boolean(
    a.parallel_confirmed_with?.includes(b.id) || b.parallel_confirmed_with?.includes(a.id),
  );
}

export function opsApprovalState(a: OpsApproval, now = Date.now()): OpsApprovalState {
  if (a.used_at) return 'used';
  if (a.started_at) return 'used'; // in-flight or crashed; never execute twice
  if (a.canceled_at) return 'canceled';
  if (new Date(a.expires_at).getTime() <= now) return 'expired';
  return a.approved_at ? 'approved' : 'pending';
}

export interface OpsEvidenceRecord {
  id: string;
  at: string;
  target: string;
  command: string;
  artifact?: string;
  rollback?: string;
  incident_id?: string;
  exit: number;
  head: string;
  tree: string;
  dirty: boolean;
  output: string;
}

/** Tracked evidence log for ops actions. */
export function opsEvidencePath(repoAbs: string): string {
  return path.join(repoAbs, 'docs', 'evidence', 'OPS.jsonl');
}

export function appendOpsEvidence(repoAbs: string, record: OpsEvidenceRecord): string {
  const file = opsEvidencePath(repoAbs);
  ensureDir(path.dirname(file));
  const prev = exists(file) ? readText(file).replace(/\s*$/, '\n') : '';
  writeAtomic(file, `${prev}${JSON.stringify(record)}\n`);
  return file;
}

export function opsApprovalSummary(a: OpsApproval, now = Date.now()): string {
  const state = opsApprovalState(a, now);
  return `${a.id} [${state}] ${a.target} — ${a.command.split('\n')[0].slice(0, 120)}`;
}

/** Background execution record for one ops approval (runtime-only). */
export interface OpsJob {
  approval_id: string;
  state: 'running' | 'succeeded' | 'failed' | 'timeout';
  started_at: string;
  finished_at?: string;
  exit_code?: number;
  pid?: number;
  timeout_ms?: number;
  /** Path relative to the program root. */
  log_file: string;
  evidence_file?: string;
  head?: string;
  tree?: string;
  dirty?: boolean;
}

export function opsDir(root: string): string {
  return path.join(runtimeDir(root), 'ops');
}

export function opsJobPath(root: string, id: string): string {
  if (!OPS_ID_RE.test(id)) throw new Error(`非法运维审批 id: ${id}`);
  return path.join(opsDir(root), `${id}.job.json`);
}

export function readOpsJob(root: string, id: string): OpsJob | null {
  if (!OPS_ID_RE.test(id)) return null;
  const p = opsJobPath(root, id);
  if (!exists(p)) return null;
  try {
    return JSON.parse(readText(p)) as OpsJob;
  } catch {
    return null;
  }
}

export function writeOpsJob(root: string, job: OpsJob): void {
  const p = opsJobPath(root, job.approval_id);
  ensureDir(path.dirname(p));
  writeAtomic(p, `${JSON.stringify(job, null, 2)}\n`);
}

/** Best-effort audit hints for ops commands (advisory, never blocks). */
export function opsCommandAdvisory(command: string): string[] {
  const out: string[] = [];
  if (command.length > 800) {
    out.push(
      `命令长度 ${command.length} 字符；建议改成仓库内短 wrapper 脚本（如 /abs/path/scripts/start.sh）再由命令调用`,
    );
  }
  if (/\n/.test(command.trim()) || /<<\s*['"]?[A-Za-z_]/.test(command)) {
    out.push('命令包含多行内联或 heredoc；线上操作请用固定脚本（start.sh/stop.sh），日志写到文件');
  }
  if (/\bpkill\b|\bkillall\b/.test(command)) {
    out.push('检测到 pkill/killall；请用 PID 文件精准启停脚本，避免误杀其他进程');
  }
  if (/(^|[\s;|&])(?:\.\/|bash\s+\.\/|sh\s+\.\/)[^\s]+/.test(command)) {
    out.push('检测到相对路径脚本（./...）；线上脚本请使用绝对路径');
  }
  if (/\bssh\b/.test(command) && command.length > 300) {
    out.push('长 ssh 内联命令难以审阅与复现；建议把动作固化为 infra 脚本并只传少量参数');
  }
  if (
    /\b(cp\s+-[A-Za-z]*[ar][A-Za-z]*|rsync\s+-[A-Za-z]*a[A-Za-z]*)\b/.test(command) &&
    /(\.bak|bak-|backup)/i.test(command)
  ) {
    out.push(
      '检测到整目录/备份复制：必须带轮转策略（默认保留当前 + 最近 3 份或明确关键版本），禁止无上限累积 .bak 目录；优先 release 目录/current symlink 或 rsync --link-dest 硬链接快照',
    );
  }
  const deletesTree = /\brm\s+-[A-Za-z]*r[A-Za-z]*f|\brm\s+-[A-Za-z]*f[A-Za-z]*r/.test(command);
  if (deletesTree && (/\*/.test(command) || /(\.bak|backup|apps|data|logs)/i.test(command))) {
    out.push(
      '检测到递归删除/清理：先 dry-run 输出精确清单+大小+保留列表，禁止通配删除生产/备份目录；走 ops_request 批准后执行，并在完成后验证服务健康与回收空间',
    );
  }
  if (/\/tmp\//.test(command)) {
    out.push(
      '检测到 /tmp 路径：临时文件请集中到 /tmp/<task>/ 并用 trap 清理；执行后不要遗留一次性脚本、日志或 pid 文件',
    );
  }
  return out;
}

/**
 * Additional review hints for an ops_request that depend on its summary as
 * well as the command (retention / cleanup planning).
 */
export function opsRequestAdvisory(input: {
  command: string;
  summary?: string;
  reason?: string;
  rollback?: string;
}): string[] {
  const out = opsCommandAdvisory(input.command);
  const text = `${input.command}\n${input.summary ?? ''}\n${input.reason ?? ''}\n${input.rollback ?? ''}`;
  const isBackup = /(\.bak|bak-|backup)/i.test(text);
  const isCleanup = /(清理|cleanup|delete|删除|prune|rotate|轮转)/i.test(text);
  if (isBackup && !/(轮转|保留|retention|keep\s+\d|保留当前)/i.test(text)) {
    out.push(
      '请求涉及备份但未说明保留/轮转策略；请写明保留当前 + 最近 3 份或关键版本，并在部署脚本中实现自动轮转',
    );
  }
  if (isCleanup && !/(dry.?run|保留|keep|精确清单|清单)/i.test(text)) {
    out.push(
      '请求涉及清理但未说明 dry-run/保留清单；请先 dry-run 列出精确删除清单、大小和保留项，再提 ops_request',
    );
  }
  return out;
}
