import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeGuardText, shellGuardText } from './command-guard.js';
import { runtimeDir } from './config.js';
import { ensureDir, exists, readText, writeAtomic } from './fsutil.js';
import type { Role } from './types.js';

/** A non-main agent's request to run one otherwise-refused Orca CLI command. */
export interface OrcaRequest {
  id: string;
  /** Exact command shown to the approver. */
  command: string;
  /** Token-normalized key used to match the approved command. */
  command_key: string;
  reason: string;
  repo?: string;
  requested_by: Role;
  created_at: string;
  /** Pending-request deadline. */
  expires_at: string;
  approved_at?: string;
  approved_by?: string;
  /** Approved commands are usable for a short window after approval. */
  grant_expires_at?: string;
  used_at?: string;
  canceled_at?: string;
  cancel_reason?: string;
}

export type OrcaRequestState = 'pending' | 'approved' | 'expired' | 'canceled';

const ID_RE = /^orc-[A-Za-z0-9-]+$/;
const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const GRANT_TTL_MS = 30 * 60 * 1000;

export function orcaRequestsDir(root: string): string {
  return path.join(runtimeDir(root), 'orca-requests');
}

function cleanToken(token: string): string {
  return token.replace(/^['"]|['"]$/g, '');
}

/**
 * Tokenize an Orca command the same way the guard scans it, ignoring quoting
 * and whitespace differences: `orca terminal send --terminal t "hi there"` and
 * `'orca' terminal send --terminal t 'hi there'` compare equal.
 */
export function orcaCommandKey(command: string): string {
  const text = shellGuardText(normalizeGuardText(command)).trim();
  const tokens = (text.match(/(?:[^\s"'`;&|()]+|"[^"]*"|'[^']*')/g) ?? []).map(cleanToken);
  return JSON.stringify(tokens);
}

export function createOrcaRequest(
  root: string,
  input: Omit<OrcaRequest, 'id' | 'created_at' | 'expires_at' | 'approved_at' | 'grant_expires_at'>,
): OrcaRequest {
  const id = `orc-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const now = Date.now();
  const rec: OrcaRequest = {
    ...input,
    id,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + REQUEST_TTL_MS).toISOString(),
  };
  const p = path.join(orcaRequestsDir(root), `${id}.json`);
  ensureDir(path.dirname(p));
  writeAtomic(p, `${JSON.stringify(rec, null, 2)}\n`);
  return rec;
}

export function readOrcaRequest(root: string, id: string): OrcaRequest | null {
  if (!ID_RE.test(id)) return null;
  const p = path.join(orcaRequestsDir(root), `${id}.json`);
  if (!exists(p)) return null;
  try {
    const rec = JSON.parse(readText(p)) as OrcaRequest;
    if (!rec || rec.id !== id || !ID_RE.test(rec.id)) return null;
    return rec;
  } catch {
    return null;
  }
}

export function writeOrcaRequest(root: string, req: OrcaRequest): void {
  if (!ID_RE.test(req.id)) throw new Error(`非法 Orca 例外审批 id: ${req.id}`);
  const p = path.join(orcaRequestsDir(root), `${req.id}.json`);
  writeAtomic(p, `${JSON.stringify(req, null, 2)}\n`);
}

export function listOrcaRequests(root: string): OrcaRequest[] {
  const dir = orcaRequestsDir(root);
  if (!exists(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return JSON.parse(readText(path.join(dir, f))) as OrcaRequest;
      } catch {
        return null;
      }
    })
    .filter((x): x is OrcaRequest => !!x)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function resolveOrcaRequest(root: string, idOrPrefix: string): OrcaRequest | null {
  const key = idOrPrefix.trim();
  const exact = readOrcaRequest(root, key);
  if (exact) return exact;
  if (!key.startsWith('orc-')) return null;
  const matches = listOrcaRequests(root).filter((r) => r.id.startsWith(key));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`Orca 例外审批前缀 ${key} 不唯一：${matches.map((r) => r.id).join(', ')}`);
  }
  return null;
}

export function orcaRequestState(req: OrcaRequest, now = Date.now()): OrcaRequestState {
  if (req.canceled_at) return 'canceled';
  if (req.approved_at) {
    if (req.grant_expires_at && new Date(req.grant_expires_at).getTime() <= now) return 'expired';
    return 'approved';
  }
  return new Date(req.expires_at).getTime() <= now ? 'expired' : 'pending';
}

function keyMatches(req: OrcaRequest, key: string): boolean {
  if (req.command_key) return req.command_key === key;
  // Legacy/partial records: derive the key from the stored command.
  return orcaCommandKey(req.command) === key;
}

/** Approved, unexpired grant for this exact command, if any. */
export function orcaGrantFor(root: string, command: string, now = Date.now()): OrcaRequest | null {
  const key = orcaCommandKey(command);
  if (key === '[]') return null;
  for (const req of listOrcaRequests(root)) {
    if (req.canceled_at || !req.approved_at || !req.grant_expires_at) continue;
    if (new Date(req.grant_expires_at).getTime() <= now) continue;
    if (keyMatches(req, key)) return req;
  }
  return null;
}

/** Record the first use of an exception grant; validity stays time-based. */
export function touchOrcaGrant(root: string, req: OrcaRequest): OrcaRequest {
  if (req.used_at) return req;
  req.used_at = new Date().toISOString();
  writeOrcaRequest(root, req);
  return req;
}

export function orcaGrantWindowMs(): number {
  return GRANT_TTL_MS;
}
