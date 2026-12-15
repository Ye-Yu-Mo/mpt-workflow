import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runtimeDir } from './config.js';
import { ensureDir, exists, readText, writeAtomic } from './fsutil.js';
import { matchGlob } from './glob.js';
import type { Role } from './types.js';

/** A main-agent request to write Markdown, or to change the Markdown whitelist. */
export type MarkdownRequestKind = 'write' | 'whitelist';
export type MarkdownWhitelistAction = 'add' | 'remove' | 'set';

export interface MarkdownRequest {
  id: string;
  kind: MarkdownRequestKind;
  /** Component repo for `write`; undefined for the global whitelist. */
  repo?: string;
  /** Exact repo-relative paths for `write`; globs for `whitelist`. */
  paths: string[];
  /** Only for `whitelist`. */
  whitelist_action?: MarkdownWhitelistAction;
  reason: string;
  requested_by: Role;
  created_at: string;
  /** Pending-request deadline. */
  expires_at: string;
  approved_at?: string;
  approved_by?: string;
  /** Write grants are valid for a short window after approval. */
  grant_expires_at?: string;
  used_at?: string;
  canceled_at?: string;
  cancel_reason?: string;
}

export type MarkdownRequestState = 'pending' | 'approved' | 'expired' | 'canceled';

const ID_RE = /^md-[A-Za-z0-9-]+$/;
const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const GRANT_TTL_MS = 30 * 60 * 1000;

export function markdownRequestsDir(root: string): string {
  return path.join(runtimeDir(root), 'markdown-requests');
}

export function isMarkdownPath(rel: string): boolean {
  return /\.mdx?$/i.test(rel);
}

function normalizeRel(rel: string): string {
  const posix = String(rel).replace(/\\/g, '/');
  const norm = path.posix.normalize(posix).replace(/^\.\//, '');
  return norm === '.' ? '' : norm;
}

/** Paths that stay refused even when a grant/whitelist would match. */
export function isProtectedMarkdownRel(rel: string): boolean {
  const p = normalizeRel(rel);
  return (
    p === '.mcp.json' ||
    p === 'docs/agent-questions.md' ||
    p.startsWith('docs/questions/') ||
    p.startsWith('docs/evidence/') ||
    p === '.git' ||
    p.startsWith('.git/') ||
    p === '.claude' ||
    p.startsWith('.claude/') ||
    p === '.workflow' ||
    p.startsWith('.workflow/')
  );
}

/** Validate repo-relative globs for the main Markdown whitelist. */
export function validateMarkdownGlobs(paths: string[]): string[] {
  const out = [...new Set(paths.map((p) => normalizeRel(String(p).trim())).filter(Boolean))];
  for (const glob of out) {
    if (glob.startsWith('/') || glob.includes('\\') || glob.split('/').includes('..')) {
      throw new Error(`Markdown 白名单必须是仓库相对 glob，不能包含 .. 或反斜杠: ${glob}`);
    }
  }
  return out;
}

/** Validate exact repo-relative Markdown paths for a write grant. */
export function validateMarkdownWritePaths(paths: string[]): string[] {
  const out = [...new Set(paths.map((p) => normalizeRel(String(p).trim())).filter(Boolean))];
  if (!out.length) throw new Error('至少需要一个 Markdown 路径');
  for (const rel of out) {
    if (rel.startsWith('/') || rel.includes('\\') || rel.split('/').includes('..')) {
      throw new Error(`Markdown 路径必须是仓库相对路径: ${rel}`);
    }
    if (!isMarkdownPath(rel)) throw new Error(`只允许 Markdown 文件: ${rel}`);
    if (isProtectedMarkdownRel(rel)) throw new Error(`受保护路径不能申请 Markdown 写权限: ${rel}`);
  }
  return out;
}

export function markdownAllowedBy(globs: string[], rel: string): boolean {
  const target = normalizeRel(rel).toLowerCase();
  if (!target || isProtectedMarkdownRel(target)) return false;
  return globs.some((g) => matchGlob(target, normalizeRel(g).toLowerCase()));
}

export function createMarkdownRequest(
  root: string,
  input: Omit<
    MarkdownRequest,
    'id' | 'created_at' | 'expires_at' | 'approved_at' | 'grant_expires_at'
  >,
): MarkdownRequest {
  const id = `md-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const now = Date.now();
  const rec: MarkdownRequest = {
    ...input,
    id,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + REQUEST_TTL_MS).toISOString(),
  };
  const p = path.join(markdownRequestsDir(root), `${id}.json`);
  ensureDir(path.dirname(p));
  writeAtomic(p, `${JSON.stringify(rec, null, 2)}\n`);
  return rec;
}

export function readMarkdownRequest(root: string, id: string): MarkdownRequest | null {
  if (!ID_RE.test(id)) return null;
  const p = path.join(markdownRequestsDir(root), `${id}.json`);
  if (!exists(p)) return null;
  try {
    const rec = JSON.parse(readText(p)) as MarkdownRequest;
    if (!rec || rec.id !== id || !ID_RE.test(rec.id)) return null;
    return rec;
  } catch {
    return null;
  }
}

export function writeMarkdownRequest(root: string, req: MarkdownRequest): void {
  if (!ID_RE.test(req.id)) throw new Error(`非法 Markdown 审批 id: ${req.id}`);
  const p = path.join(markdownRequestsDir(root), `${req.id}.json`);
  writeAtomic(p, `${JSON.stringify(req, null, 2)}\n`);
}

export function listMarkdownRequests(root: string): MarkdownRequest[] {
  const dir = markdownRequestsDir(root);
  if (!exists(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return JSON.parse(readText(path.join(dir, f))) as MarkdownRequest;
      } catch {
        return null;
      }
    })
    .filter((x): x is MarkdownRequest => !!x)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function resolveMarkdownRequest(root: string, idOrPrefix: string): MarkdownRequest | null {
  const key = idOrPrefix.trim();
  const exact = readMarkdownRequest(root, key);
  if (exact) return exact;
  if (!key.startsWith('md-')) return null;
  const matches = listMarkdownRequests(root).filter((r) => r.id.startsWith(key));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`Markdown 审批前缀 ${key} 不唯一：${matches.map((r) => r.id).join(', ')}`);
  }
  return null;
}

export function markdownRequestState(req: MarkdownRequest, now = Date.now()): MarkdownRequestState {
  if (req.canceled_at) return 'canceled';
  if (req.approved_at) {
    if (req.kind === 'write' && req.grant_expires_at) {
      return new Date(req.grant_expires_at).getTime() <= now ? 'expired' : 'approved';
    }
    return 'approved';
  }
  return new Date(req.expires_at).getTime() <= now ? 'expired' : 'pending';
}

/** Approved write grant for this exact repo-relative path, if still valid. */
export function markdownGrantFor(
  root: string,
  repo: string,
  rel: string,
  now = Date.now(),
): MarkdownRequest | null {
  for (const req of listMarkdownRequests(root)) {
    if (req.kind !== 'write' || req.repo !== repo || req.canceled_at || !req.approved_at) continue;
    if (!req.grant_expires_at) continue;
    if (new Date(req.grant_expires_at).getTime() <= now) continue;
    const target = normalizeRel(rel);
    if (!target || isProtectedMarkdownRel(target)) return null;
    if (req.paths.map(normalizeRel).includes(target)) return req;
  }
  return null;
}

/** Mark the first use of a write grant; expiry is time-based, not one-shot. */
export function touchMarkdownGrant(root: string, req: MarkdownRequest): MarkdownRequest {
  if (req.used_at) return req;
  req.used_at = new Date().toISOString();
  writeMarkdownRequest(root, req);
  return req;
}

export function grantWindowMs(): number {
  return GRANT_TTL_MS;
}
