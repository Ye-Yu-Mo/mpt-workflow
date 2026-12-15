import path from 'node:path';
import type { DocLayout, ProgramConfig } from './types.js';

export type { DocLayout };

export const DOC_LAYOUTS: readonly DocLayout[] = ['flat', 'docs'];

export function isDocLayout(v: unknown): v is DocLayout {
  return v === 'flat' || v === 'docs';
}

/** Invalid or absent values stay undefined; callers default to `flat`. */
export function normalizeDocLayout(v: unknown): DocLayout | undefined {
  return isDocLayout(v) ? v : undefined;
}

/** Repo override > program layout > `flat`. */
export function resolveRepoDocLayout(
  program: DocLayout | undefined,
  repo: DocLayout | undefined,
): DocLayout {
  return normalizeDocLayout(repo) ?? normalizeDocLayout(program) ?? 'flat';
}

export function resolveRootDocLayout(program: DocLayout | undefined): DocLayout {
  return normalizeDocLayout(program) ?? 'flat';
}

/** Repo-relative POSIX path safety: no absolute paths, `..`, NUL or `\`. */
export function isSafeRel(rel: string): boolean {
  if (!rel || rel.includes('\0') || rel.includes('\\')) return false;
  if (path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return false;
  const norm = path.posix.normalize(rel);
  return norm !== '.' && norm !== '..' && !norm.startsWith('../') && norm === rel;
}

export function assertSafeRel(rel: string, label = '路径'): string {
  if (!isSafeRel(rel)) throw new Error(`非法${label}: ${rel}`);
  return rel;
}

export function isSafeMilestone(milestone: string): boolean {
  return /^M\d+$/.test(milestone);
}

export function isSafeQuestionId(id: string): boolean {
  return /^Q-[A-Za-z0-9_-]+$/.test(id);
}

function toPosixRel(rel: string): string {
  return path.posix.normalize(rel.replace(/\\/g, '/'));
}

export interface DocPaths {
  readonly layout: DocLayout;
  readonly planRel: string;
  readonly questionsIndexRel: string;
  readonly questionsDirRel: string;
  readonly perQuestionFiles: boolean;
  todoRel(milestone: string): string;
  questionRel(id: string): string;
  classify(rel: string): 'plan' | 'todo' | null;
  isPlanRel(rel: string): boolean;
  isTodoRel(rel: string): boolean;
  isQuestionsManagedRel(rel: string): boolean;
  /** Map docs-layout paths onto the frozen ACL names; matching only. */
  canonicalRel(rel: string): string;
}

const PLAN_RE = /^PLAN\.md$/i;
const TODO_RE = /^TODO-(M\d+)\.md$/i;
const DOCS_TODO_RE = /^docs\/todo-(m\d+)\.md$/;
const QUESTIONS_INDEX_REL = 'docs/agent-questions.md';

function flatPaths(): DocPaths {
  return {
    layout: 'flat',
    planRel: 'PLAN.md',
    questionsIndexRel: QUESTIONS_INDEX_REL,
    questionsDirRel: 'docs',
    perQuestionFiles: false,
    todoRel(milestone) {
      if (!isSafeMilestone(milestone)) throw new Error(`非法里程碑编号: ${milestone}`);
      return `TODO-${milestone}.md`;
    },
    questionRel() {
      return QUESTIONS_INDEX_REL;
    },
    classify(rel) {
      const p = toPosixRel(rel).toLowerCase();
      if (PLAN_RE.test(p) || p === 'docs/plan.md') return 'plan';
      if (TODO_RE.test(p) || /^docs\/todo-m\d+\.md$/.test(p)) return 'todo';
      return null;
    },
    isPlanRel(rel) {
      const p = toPosixRel(rel).toLowerCase();
      return PLAN_RE.test(p) || p === 'docs/plan.md';
    },
    isTodoRel(rel) {
      const p = toPosixRel(rel).toLowerCase();
      return TODO_RE.test(p) || /^docs\/todo-m\d+\.md$/.test(p);
    },
    isQuestionsManagedRel(rel) {
      const p = toPosixRel(rel).toLowerCase();
      return p === QUESTIONS_INDEX_REL || p.startsWith('docs/questions/');
    },
    canonicalRel(rel) {
      // Case-folded so a case-insensitive filesystem cannot spell around the
      // ACL rules. In flat mode `docs/PLAN.md` and `docs/TODO-Mn.md` are
      // discovery fallbacks, so they map onto the root state names too.
      const p = toPosixRel(rel).toLowerCase();
      if (p === 'docs/plan.md') return 'plan.md';
      const todo = /^docs\/todo-(m\d+)\.md$/.exec(p);
      if (todo) return `todo-${todo[1]}.md`;
      if (p === 'docs/agent-questions.md' || p.startsWith('docs/questions/')) {
        return 'docs/agent-questions.md';
      }
      return p;
    },
  };
}

function docsPaths(): DocPaths {
  return {
    layout: 'docs',
    planRel: 'docs/PLAN.md',
    questionsIndexRel: QUESTIONS_INDEX_REL,
    questionsDirRel: 'docs/questions',
    perQuestionFiles: true,
    todoRel(milestone) {
      if (!isSafeMilestone(milestone)) throw new Error(`非法里程碑编号: ${milestone}`);
      return `docs/TODO-${milestone}.md`;
    },
    questionRel(id) {
      if (!isSafeQuestionId(id)) throw new Error(`非法问题编号: ${id}`);
      return `docs/questions/${id}.md`;
    },
    classify(rel) {
      const p = toPosixRel(rel).toLowerCase();
      if (p === 'docs/plan.md') return 'plan';
      if (DOCS_TODO_RE.test(p)) return 'todo';
      return null;
    },
    isPlanRel(rel) {
      return toPosixRel(rel).toLowerCase() === 'docs/plan.md';
    },
    isTodoRel(rel) {
      return DOCS_TODO_RE.test(toPosixRel(rel).toLowerCase());
    },
    isQuestionsManagedRel(rel) {
      const p = toPosixRel(rel).toLowerCase();
      return p === QUESTIONS_INDEX_REL || /^docs\/questions\/[^/]+$/.test(p);
    },
    canonicalRel(rel) {
      // Case-folded before matching; the returned names are the frozen ACL
      // spellings (ACL lowercases them again).
      const p = toPosixRel(rel).toLowerCase();
      if (p === 'docs/plan.md') return 'PLAN.md';
      const todo = DOCS_TODO_RE.exec(p);
      if (todo) return `TODO-${todo[1].toUpperCase()}.md`;
      if (p === QUESTIONS_INDEX_REL || p.startsWith('docs/questions/')) {
        return QUESTIONS_INDEX_REL;
      }
      return p;
    },
  };
}

const CACHE: Record<DocLayout, DocPaths> = { flat: flatPaths(), docs: docsPaths() };

export function docPaths(layout: DocLayout | undefined = 'flat'): DocPaths {
  return CACHE[normalizeDocLayout(layout) ?? 'flat'];
}

/** The other layout, for read-only discovery fallbacks. */
export function alternateDocPaths(layout: DocLayout | undefined): DocPaths {
  return docPaths((normalizeDocLayout(layout) ?? 'flat') === 'flat' ? 'docs' : 'flat');
}

export function repoDocPaths(
  cfg: Pick<ProgramConfig, 'doc_layout' | 'repos'>,
  repoId: string,
): DocPaths {
  const repo = cfg.repos.find((r) => r.id === repoId);
  return docPaths(resolveRepoDocLayout(cfg.doc_layout, repo?.doc_layout));
}

export function rootDocPaths(cfg: Pick<ProgramConfig, 'doc_layout'>): DocPaths {
  return docPaths(resolveRootDocLayout(cfg.doc_layout));
}
