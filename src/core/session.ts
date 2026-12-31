import crypto from 'node:crypto';
import path from 'node:path';
import { runtimeDir } from './config.js';
import { ensureDir, exists, readText, writeAtomic } from './fsutil.js';
import type { Role } from './types.js';

export interface RoleLease {
  role: Role;
  repo?: string;
  at: string;
  /** Raw session key (Claude Code session id, WF_SESSION, or a generated MCP key). */
  session?: string;
  /** Owner process (diagnostics only). */
  pid?: number;
  source?: 'env' | 'file' | 'legacy';
  /** Milestone lane the session is bound to (e.g. M3). */
  lane?: string;
  /** Absolute lane worktree path. */
  worktree?: string;
  /** Orca mailbox (term_... / orca_session_id:... / dispatch:...). */
  mailbox?: string;
  /** Orca dispatch id when this session is a supervised worker. */
  dispatch?: string;
  /** Orca agent binding kind. */
  kind?: 'terminal' | 'chat' | 'dispatch' | 'manual' | 'bot';
  /** Reservation token issued by agent_spawn. */
  reservation?: string;
  /** Domain id for a domain main (`main@<domain>`). */
  domain?: string;
  /** Repos a domain main may write/approve. */
  repos?: string[];
  /** Bot home directory for a domain main bot (e.g. ~/.orca/bots/<name>). */
  botHome?: string;
}

/**
 * Stable key for agents running inside an Orca terminal (Codex, dsh, ...).
 * Orca exports the pane/terminal env vars to both the agent's MCP process and
 * its shell children, so `bootstrap` and the git pre-commit hook resolve the
 * same per-session lease without relying on Claude Code's session id.
 * Ignored when Orca is explicitly disabled (tests/offline).
 */
export function orcaEnvSessionKey(): string | undefined {
  if (process.env.MPT_NO_ORCA === '1') return undefined;
  const terminal = process.env.ORCA_TERMINAL_HANDLE?.trim();
  if (terminal) return `orca:${terminal}`;
  const pane = (process.env.ORCA_AGENT_PANE || process.env.ORCA_PANE_KEY)?.trim();
  if (pane) return `orca:pane:${pane}`;
  return undefined;
}

/**
 * Candidate session keys for role lease lookup. An explicit key (hook input)
 * is authoritative and never falls back to another session. Otherwise the
 * precedence is WF_SESSION > CLAUDE_CODE_SESSION_ID > Orca pane/terminal.
 */
export function sessionKeys(explicit?: string): string[] {
  const explicitKey = explicit?.trim();
  if (explicitKey) return [explicitKey];
  const keys = [
    process.env.WF_SESSION?.trim(),
    process.env.CLAUDE_CODE_SESSION_ID?.trim(),
    orcaEnvSessionKey(),
  ].filter((k): k is string => Boolean(k));
  return [...new Set(keys)];
}

/**
 * Resolve the session key. Precedence: explicit argument (hook input) >
 * WF_SESSION > CLAUDE_CODE_SESSION_ID (set by Claude Code for MCP servers and
 * hooks) > Orca terminal/pane env. There is deliberately no machine-wide
 * fallback.
 */
export function resolveSessionKey(explicit?: string): string | undefined {
  return sessionKeys(explicit)[0];
}

/**
 * MCP servers may be launched outside Claude Code. Give that process a stable
 * key for its lifetime instead of writing a global lease.
 */
export function ensureSessionKey(): string {
  const existing = resolveSessionKey();
  if (existing) return existing;
  const generated = `mcp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  process.env.WF_SESSION = generated;
  return generated;
}

/** Hashed filename so an arbitrary WF_SESSION cannot escape runtime/sessions. */
export function sessionLeasePath(root: string, key: string): string {
  const name = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
  return path.join(runtimeDir(root), 'sessions', `${name}.json`);
}

/** Legacy machine-wide lease from 0.x/1.0.0; kept only for diagnostics. */
export function legacyLeasePath(root: string): string {
  return path.join(runtimeDir(root), 'role.json');
}

export function setRoleLease(
  root: string,
  lease: Omit<RoleLease, 'at' | 'session' | 'source'> & { at?: string },
  explicit?: string,
): RoleLease {
  const key = resolveSessionKey(explicit);
  if (!key) {
    throw new Error(
      '没有会话 id：请在 Claude Code 会话内调用 bootstrap，或设置 WF_SESSION / WF_ROLE+WF_REPO',
    );
  }
  const record: RoleLease = {
    ...lease,
    at: lease.at ?? new Date().toISOString(),
    session: key,
    pid: process.pid,
  };
  const p = sessionLeasePath(root, key);
  ensureDir(path.dirname(p));
  writeAtomic(p, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

export function readRoleLease(root: string, explicit?: string): RoleLease | null {
  const rawEnvRole = process.env.WF_ROLE?.trim();
  let envRole = rawEnvRole as Role | undefined;
  let envDomain: string | undefined;
  if (rawEnvRole && rawEnvRole.includes('@')) {
    const [base, ...rest] = rawEnvRole.split('@');
    if (base === 'main') {
      envRole = 'main';
      envDomain = rest.join('@') || undefined;
    }
  }
  const envRepo = process.env.WF_REPO;
  // An explicit key (hook input) is authoritative: never fall back to a
  // different environment session, or one hook could read another's role.
  const keys = sessionKeys(explicit);

  if (envRole) {
    return {
      role: envRole,
      repo: envRepo,
      at: new Date().toISOString(),
      session: keys[0],
      source: 'env',
      lane: process.env.WF_LANE?.trim() || undefined,
      worktree: process.env.WF_WORKTREE?.trim() || undefined,
      mailbox: process.env.WF_MAILBOX?.trim() || undefined,
      dispatch: process.env.WF_DISPATCH?.trim() || undefined,
      domain: process.env.WF_DOMAIN?.trim() || envDomain || undefined,
      repos: process.env.WF_REPOS
        ? process.env.WF_REPOS.split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : undefined,
      botHome: process.env.WF_BOT_HOME?.trim() || undefined,
    };
  }
  for (const key of keys) {
    const p = sessionLeasePath(root, key);
    if (!exists(p)) continue;
    try {
      const lease = JSON.parse(readText(p)) as RoleLease;
      return { ...lease, session: key, source: 'file' };
    } catch {
      /* try the next candidate session key */
    }
  }
  // Migration compatibility: an old global lease is still readable, with a
  // warning from the hooks. It is never written anymore.
  const legacy = legacyLeasePath(root);
  if (exists(legacy)) {
    try {
      const lease = JSON.parse(readText(legacy)) as RoleLease;
      return { ...lease, source: 'legacy' };
    } catch {
      /* ignore a corrupt legacy file */
    }
  }
  return null;
}

/** Stable, non-reversible display id for logs/status (never print the raw key). */
export function sessionDisplay(key?: string): string {
  if (!key) return 'env';
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
}

/** Human label for status: `plan@repo-a（abcd1234）`, `todo@repo-a/M3（…）` or `未声明`. */
export function sessionLabel(lease: RoleLease | null, _width = 8): string {
  if (!lease) return '未声明（bootstrap 或 WF_ROLE）';
  const lane = lease.lane ? `/${lease.lane}` : '';
  const scope = lease.domain ? `@${lease.domain}` : lease.repo ? `@${lease.repo}${lane}` : lane;
  return `${lease.role}${scope}（${sessionDisplay(lease.session)}）`;
}
