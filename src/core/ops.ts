import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
