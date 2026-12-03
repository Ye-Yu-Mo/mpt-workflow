import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runtimeDir } from './config.js';
import { ensureDir, exists, readText, writeAtomic } from './fsutil.js';
import type { Role } from './types.js';

export type IncidentKind = 'dev' | 'ops';
export type IncidentState = 'open' | 'closed' | 'aborted' | 'expired';

export interface Incident {
  id: string;
  kind: IncidentKind;
  summary: string;
  severity?: string;
  opened_by: Role;
  opened_at: string;
  expires_at: string;
  doc_path: string;
  closed_at?: string;
  close_summary?: string;
  aborted_at?: string;
  abort_reason?: string;
}

const ID_RE = /^inc-[A-Za-z0-9-]+$/;
const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;

export const INCIDENT_SECTIONS = [
  '## 时间线',
  '## 根因',
  '## 操作',
  '## 证据',
  '## 回滚',
  '## 后续',
] as const;

export function incidentsDir(root: string): string {
  return path.join(runtimeDir(root), 'incidents');
}

export function incidentsDocDir(root: string): string {
  return path.join(root, 'docs', 'incidents');
}

export function incidentState(inc: Incident, now = Date.now()): IncidentState {
  if (inc.aborted_at) return 'aborted';
  if (inc.closed_at) return 'closed';
  const expires = Date.parse(inc.expires_at);
  return !Number.isFinite(expires) || expires <= now ? 'expired' : 'open';
}

export function activeIncident(root: string, now = Date.now()): Incident | null {
  return listIncidents(root).find((i) => incidentState(i, now) === 'open') ?? null;
}

export function createIncident(
  root: string,
  input: {
    kind: IncidentKind;
    summary: string;
    severity?: string;
    opened_by: Role;
    ttlMs?: number;
  },
): Incident {
  if (activeIncident(root))
    throw new Error('已有未关闭的事故；先 incident_close 或 incident_abort');
  const now = Date.now();
  const id = `inc-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const docRel = `docs/incidents/${id}.md`;
  const rec: Incident = {
    id,
    kind: input.kind,
    summary: input.summary,
    severity: input.severity,
    opened_by: input.opened_by,
    opened_at: new Date(now).toISOString(),
    expires_at: new Date(now + (input.ttlMs ?? DEFAULT_TTL_MS)).toISOString(),
    doc_path: docRel,
  };
  const p = path.join(incidentsDir(root), `${id}.json`);
  ensureDir(path.dirname(p));
  writeAtomic(p, `${JSON.stringify(rec, null, 2)}\n`);
  const docAbs = path.join(root, docRel);
  ensureDir(path.dirname(docAbs));
  if (!exists(docAbs)) {
    writeAtomic(
      docAbs,
      [
        `# ${id} — ${input.summary}`,
        '',
        `> 类型：${input.kind}　开始：${rec.opened_at}　状态：open`,
        '',
        ...INCIDENT_SECTIONS.flatMap((s) => [s, '', '']),
      ].join('\n'),
    );
  }
  return rec;
}

export function readIncident(root: string, id: string): Incident | null {
  if (!ID_RE.test(id)) return null;
  const p = path.join(incidentsDir(root), `${id}.json`);
  if (!exists(p)) return null;
  try {
    const rec = JSON.parse(readText(p)) as Incident;
    return rec?.id === id && ID_RE.test(rec.id) ? rec : null;
  } catch {
    return null;
  }
}

export function writeIncident(root: string, inc: Incident): void {
  if (!ID_RE.test(inc.id)) throw new Error(`非法事故 id: ${inc.id}`);
  writeAtomic(path.join(incidentsDir(root), `${inc.id}.json`), `${JSON.stringify(inc, null, 2)}\n`);
}

export function listIncidents(root: string): Incident[] {
  const dir = incidentsDir(root);
  if (!exists(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        return JSON.parse(readText(path.join(dir, f))) as Incident;
      } catch {
        return null;
      }
    })
    .filter((x): x is Incident => !!x)
    .sort((a, b) => String(b.opened_at ?? '').localeCompare(String(a.opened_at ?? '')));
}

export function resolveIncident(root: string, idOrPrefix: string): Incident | null {
  const key = idOrPrefix.trim();
  const exact = readIncident(root, key);
  if (exact) return exact;
  if (!key.startsWith('inc-')) return null;
  const matches = listIncidents(root).filter((i) => i.id.startsWith(key));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(`事故前缀 ${key} 不唯一：${matches.map((i) => i.id).join(', ')}`);
  }
  return null;
}

/** Validate the post-incident note; every required section needs content. */
export function validateIncidentDoc(text: string): string[] {
  const errors: string[] = [];
  for (const section of INCIDENT_SECTIONS) {
    const start = text.indexOf(section);
    if (start === -1) {
      errors.push(`缺少 ${section}`);
      continue;
    }
    const after = text.slice(start + section.length);
    const next = after.search(/^##\s+/m);
    const body = (next === -1 ? after : after.slice(0, next)).trim();
    if (!body) errors.push(`${section} 下没有内容`);
  }
  return errors;
}
