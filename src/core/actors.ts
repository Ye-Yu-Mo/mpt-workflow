import type { Role } from './types.js';

/** A message/lease actor. Lanes are milestone ids on `todo` (e.g. repo/M3). */
export type MsgRole = Role | 'system';

export interface Actor {
  role: MsgRole;
  repo?: string;
  /** Milestone lane, only meaningful for `todo`. */
  lane?: string;
  /** Domain id for a domain main (`main@<domain>`). */
  domain?: string;
}

const LANE_RE = /^M\d+$/;

export function actorKey(a: Actor): string {
  if (a.role === 'main') return a.domain ? `main@${a.domain}` : 'main';
  if (a.role === 'user' || a.role === 'system') return a.role;
  if (!a.repo) return a.role;
  return a.lane ? `${a.role}@${a.repo}/${a.lane}` : `${a.role}@${a.repo}`;
}

/** Human/Orca-facing title for a session tab: `repo · role · progress`. */
export function sessionTitle(a: Actor, progress?: string): string {
  if (a.role === 'user') return 'user';
  if (a.role === 'system') return 'system';
  const repo = a.repo ?? a.domain ?? 'root';
  const role = a.role === 'main' && a.domain ? `main@${a.domain}` : a.role;
  return [repo, role, progress?.trim()].filter(Boolean).join(' · ');
}

/** Parse `role`, `role@repo`, or `role@repo/M3`. */
export function parseActor(s: string): Actor {
  const text = String(s || '').trim();
  const at = text.indexOf('@');
  if (at < 0) return { role: text as MsgRole };
  const role = text.slice(0, at) as MsgRole;
  let rest = text.slice(at + 1);
  let lane: string | undefined;
  const slash = rest.lastIndexOf('/');
  if (slash >= 0) {
    const candidate = rest.slice(slash + 1);
    if (LANE_RE.test(candidate)) {
      lane = candidate;
      rest = rest.slice(0, slash);
    }
  }
  if (role === 'main') return { role, domain: rest || undefined };
  return { role, repo: rest || undefined, lane };
}

export function sameActor(a: Actor, b: Actor): boolean {
  return actorKey(a) === actorKey(b);
}

/**
 * Does `actor` receive mail addressed to `recipient`? A repo-level recipient
 * (e.g. todo@repo) reaches every lane of that actor; lane recipients are exact.
 */
export function actorMatches(recipient: Actor, actor: Actor): boolean {
  if (actorKey(recipient) === actorKey(actor)) return true;
  if (recipient.role === 'main' || actor.role === 'main') return false;
  if (recipient.role === 'user' || actor.role === 'user') return false;
  if (recipient.role === 'system' || actor.role === 'system') return false;
  if (recipient.lane) return false;
  if (recipient.role !== actor.role) return false;
  if (recipient.domain !== actor.domain) return false;
  if (recipient.repo && recipient.repo !== actor.repo) return false;
  if (!recipient.repo && actor.repo) return false;
  return actor.lane !== undefined;
}

/** Map a question's `from`/`to` label onto an addressable actor. */
export function actorFromRole(label: string, repo?: string, lane?: string): Actor {
  const raw = String(label).toLowerCase().trim();
  const at = raw.indexOf('@');
  const r = at >= 0 ? raw.slice(0, at) : raw;
  const domain = r === 'main' && at >= 0 ? raw.slice(at + 1) : undefined;
  if (r === 'plan' || r === 'todo' || r === 'ops' || r === 'test') {
    return {
      role: r,
      repo,
      lane: r === 'todo' || r === 'test' || r === 'ops' ? lane : undefined,
    };
  }
  if (r === 'user') return { role: 'user' };
  if (r === 'system') return { role: 'system' };
  if (r === 'main' && domain) return { role: 'main', domain };
  return { role: 'main' };
}
