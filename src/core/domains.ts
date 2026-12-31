import { homedir } from 'node:os';
import path from 'node:path';
import { type Actor, actorKey } from './actors.js';
import type { OrcaConfig, OrcaDomainConfig } from './types.js';

export interface ResolvedDomain {
  id: string;
  mailbox?: string;
  repos: string[];
  main: Actor;
}

/** Normalized multi-domain mains from program.yaml `orca.domains`. */
export function resolvedDomains(orca?: OrcaConfig): ResolvedDomain[] {
  return (orca?.domains ?? []).map((d: OrcaDomainConfig) => ({
    id: d.id,
    mailbox: d.mailbox,
    repos: [...d.repos],
    main: { role: 'main', domain: d.id },
  }));
}

/** Resolve a domain by id or by any of its repo ids (alias `main@<repo>`). */
export function domainByToken(orca: OrcaConfig | undefined, token?: string): ResolvedDomain | null {
  const t = String(token ?? '').trim();
  if (!t) return null;
  return resolvedDomains(orca).find((d) => d.id === t || d.repos.includes(t)) ?? null;
}

export function domainForRepo(orca: OrcaConfig | undefined, repo?: string): ResolvedDomain | null {
  if (!repo) return null;
  return domainByToken(orca, repo);
}

export function canonicalMainActor(orca: OrcaConfig | undefined, actor: Actor): Actor {
  if (actor.role !== 'main' || !actor.domain) return actor;
  const d = domainByToken(orca, actor.domain);
  return d ? { role: 'main', domain: d.id } : actor;
}

/** Main actor that owns a repo, or the global main when no domains are configured. */
export function mainActorForRepo(orca: OrcaConfig | undefined, repo?: string): Actor {
  const d = domainForRepo(orca, repo);
  return d ? { role: 'main', domain: d.id } : { role: 'main' };
}

export function domainMainKeyForRepo(orca: OrcaConfig | undefined, repo?: string): string {
  return actorKey(mainActorForRepo(orca, repo));
}

/** Repos a main actor may act on: null = global main (all), [] = unknown domain. */
export function mainScopeRepos(orca: OrcaConfig | undefined, actor: Actor): string[] | null {
  if (actor.role !== 'main' || !actor.domain) return null;
  const d = domainByToken(orca, actor.domain);
  return d ? d.repos : [];
}

export function canMainActOnRepo(
  orca: OrcaConfig | undefined,
  actor: Actor,
  repo?: string,
): boolean {
  if (actor.role === 'user') return true;
  if (actor.role !== 'main') return false;
  if (!actor.domain) return true; // global main
  const d = domainByToken(orca, actor.domain);
  if (!d) return false;
  if (!repo) return false;
  return d.repos.includes(repo);
}

export function domainReposForLease(
  orca: OrcaConfig | undefined,
  domain: string | undefined,
  fallback?: string[],
): string[] | null {
  if (!domain) return fallback ?? null;
  const d = domainByToken(orca, domain);
  return d ? d.repos : [];
}

/** `~/.orca/bots/<name>` for a `bot:<name>` mailbox (undefined otherwise). */
export function botHomeForMailbox(mailbox?: string): string | undefined {
  const m = mailbox?.trim();
  if (!m || !m.startsWith('bot:')) return undefined;
  const name = m.slice('bot:'.length).trim();
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) return undefined;
  return path.join(homedir(), '.orca', 'bots', name);
}

/** Route a `to="main"` target to the domain main that owns `repo`. */
export function mainTargetForRepo(
  orca: OrcaConfig | undefined,
  target: Actor,
  repo?: string,
): Actor {
  if (target.role !== 'main') return target;
  if (target.domain) return canonicalMainActor(orca, target);
  return mainActorForRepo(orca, repo);
}
