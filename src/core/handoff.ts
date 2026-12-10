/**
 * TDD handoff records.
 *
 * At the red phase the `test` worker declares the tests it wrote. The handoff
 * pins their sha256 so the green (`todo`) and verify (`test`) workers cannot
 * silently rewrite the tests they are supposed to satisfy. The record is plain
 * Markdown under `docs/milestones/<M>/handoff.md` so it is reviewable in a diff
 * and travels with the lane commit.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, exists, readText, writeAtomic } from './fsutil.js';
import { matchGlob } from './glob.js';
import type { TodoDoc } from './types.js';

/** Paths that count as tests or test data (repo-relative). */
export const TEST_FILE_GLOBS = [
  'tests/**',
  'test/**',
  'spec/**',
  '__tests__/**',
  'e2e/**',
  'integration/**',
  'testdata/**',
  'fixtures/**',
  'benches/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/*_test.*',
  '**/test_*.py',
  '**/*_test.go',
];

/** Directories never walked when expanding declared test paths. */
const SKIP_DIRS = new Set([
  '.git',
  '.workflow',
  'node_modules',
  'dist',
  'build',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
]);

export interface HandoffTestFile {
  path: string;
  sha256: string;
}

export interface HandoffAcceptance {
  item: string;
  testId: string;
  tests: string[];
}

export interface HandoffAcceptedChange {
  at: string;
  by: string;
  note: string;
  files: string[];
}

export interface HandoffDoc {
  milestone: string;
  repo?: string;
  redEvidence: string;
  verifyCommand: string;
  created: string;
  updated: string;
  testFiles: HandoffTestFile[];
  acceptance: HandoffAcceptance[];
  openQuestions: string[];
  accepted: HandoffAcceptedChange[];
}

export interface HandoffDrift {
  recorded: boolean;
  missing: string[];
  changed: string[];
  added: string[];
  handoffFile: string;
}

export function handoffPath(repoAbs: string, milestone: string): string {
  return path.join(repoAbs, 'docs', 'milestones', milestone, 'handoff.md');
}

export function isTestPath(rel: string): boolean {
  const p = rel.replace(/^\.\//, '');
  return TEST_FILE_GLOBS.some((g) => matchGlob(p, g));
}

/** Recursively list regular files below `dir`, as repo-relative posix paths. */
function walkFiles(repoAbs: string, dirAbs: string): string[] {
  const out: string[] = [];
  const visit = (abs: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = path.join(abs, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        visit(child);
      } else if (entry.isFile()) {
        out.push(path.relative(repoAbs, child).split(path.sep).join('/'));
      }
    }
  };
  visit(dirAbs);
  return out.sort();
}

/**
 * Expand the TODO's declared impact files into the concrete test files they
 * cover. Directories and globs are walked; bare source paths are ignored.
 */
export function expandDeclaredTestFiles(repoAbs: string, declared: string[]): string[] {
  const found = new Set<string>();
  for (const raw of declared) {
    const entry = String(raw).trim().replace(/^\.\//, '').replace(/^\/+/, '');
    if (!entry || entry.split('/').includes('..')) continue;
    if (!/[*?]/.test(entry)) {
      const abs = path.join(repoAbs, entry);
      if (!exists(abs)) continue;
      if (fs.statSync(abs).isDirectory()) {
        for (const rel of walkFiles(repoAbs, abs)) if (isTestPath(rel)) found.add(rel);
      } else if (isTestPath(entry)) {
        found.add(entry);
      }
      continue;
    }
    const prefix = entry.slice(0, entry.search(/[*?]/));
    const baseRel = prefix.includes('/') ? prefix.slice(0, prefix.lastIndexOf('/')) : '';
    const baseAbs = path.join(repoAbs, baseRel);
    if (!exists(baseAbs) || !fs.statSync(baseAbs).isDirectory()) continue;
    for (const rel of walkFiles(repoAbs, baseAbs)) {
      if (isTestPath(rel) && matchGlob(rel, entry)) found.add(rel);
    }
  }
  return [...found].sort();
}

export function sha256File(abs: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
}

function cell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

/** Split a Markdown table row without treating an escaped `\|` as a column. */
function splitTableRow(raw: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      cur += ch;
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === '|') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

function render(doc: HandoffDoc): string {
  const lines: string[] = [
    `# TDD Handoff — ${doc.milestone}`,
    '',
    '> 机器生成：mpt-workflow。red 阶段固定测试文件 hash；green/verify 交接时校验。',
    '',
    `- milestone: ${doc.milestone}`,
    `- repo: ${doc.repo ?? ''}`,
    `- red evidence: ${doc.redEvidence}`,
    `- verify command: \`${doc.verifyCommand.replace(/`/g, "'")}\``,
    `- created: ${doc.created}`,
    `- updated: ${doc.updated}`,
    '',
    '## 验收项 → 测试',
    '',
    '| 验收项 | test id | 测试文件 |',
    '|---|---|---|',
  ];
  for (const a of doc.acceptance) {
    lines.push(`| ${cell(a.item)} | ${cell(a.testId)} | ${cell(a.tests.join(', '))} |`);
  }
  lines.push('', '## 测试文件', '', '| 路径 | sha256 |', '|---|---|');
  for (const f of doc.testFiles) lines.push(`| ${cell(f.path)} | ${f.sha256} |`);
  lines.push('', '## 未决问题', '');
  if (doc.openQuestions.length) {
    for (const q of doc.openQuestions) lines.push(`- ${q.replace(/\r?\n/g, ' ')}`);
  } else {
    lines.push('- (none)');
  }
  lines.push('', '## 已接受的变更', '');
  if (!doc.accepted.length) {
    lines.push('- (none)');
  } else {
    for (const a of doc.accepted) {
      lines.push(`### ${a.at} by ${a.by}`, `- 原因: ${a.note.replace(/\r?\n/g, ' ')}`);
      lines.push(`- 文件: ${a.files.join(', ') || '(none)'}`, '');
    }
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

function parseTable(lines: string[], header: string): string[][] {
  let i = lines.findIndex((l) => l.trim() === header);
  if (i < 0) return [];
  i += 1;
  while (i < lines.length && !/^\|/.test(lines[i].trim())) i++;
  if (i < lines.length) i++; // separator
  const rows: string[][] = [];
  while (i < lines.length && /^\|/.test(lines[i].trim())) {
    const line = lines[i].trim();
    const inner = line.startsWith('|') ? line.slice(1) : line;
    const raw = inner.endsWith('|') ? inner.slice(0, -1) : inner;
    rows.push(splitTableRow(raw));
    i++;
  }
  return rows;
}

function sectionLines(lines: string[], heading: string): string[] {
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    // Stop at the next top-level section; `###` entries inside a section (the
    // accepted-change log) stay in the slice.
    if (/^#{1,2}\s+/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out;
}

function field(lines: string[], key: string): string {
  const m = new RegExp(`^-\\s+${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*(.*)$`, 'm').exec(
    lines.join('\n'),
  );
  return m ? m[1].trim() : '';
}

export function parseHandoff(text: string): HandoffDoc | null {
  const lines = text.split('\n');
  const heading = /^#\s+TDD Handoff\s+—\s+(\S+)\s*$/m.exec(text);
  const milestone = heading?.[1] || field(lines, 'milestone');
  if (!milestone) return null;

  const testFiles: HandoffTestFile[] = [];
  for (const row of parseTable(lines, '| 路径 | sha256 |')) {
    if (row.length < 2 || !row[0] || !/^[0-9a-f]{64}$/i.test(row[1])) continue;
    testFiles.push({ path: row[0], sha256: row[1].toLowerCase() });
  }

  const acceptance: HandoffAcceptance[] = [];
  for (const row of parseTable(lines, '| 验收项 | test id | 测试文件 |')) {
    if (row.length < 2) continue;
    acceptance.push({
      item: row[0],
      testId: row[1],
      tests: (row[2] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    });
  }

  const openQuestions: string[] = [];
  for (const line of sectionLines(lines, '## 未决问题')) {
    const m = /^-\s+(.*)$/.exec(line.trim());
    if (m && m[1] !== '(none)') openQuestions.push(m[1]);
  }

  const accepted: HandoffAcceptedChange[] = [];
  let current: HandoffAcceptedChange | null = null;
  for (const line of sectionLines(lines, '## 已接受的变更')) {
    const head = /^###\s+(\S+)\s+by\s+(\S+)\s*$/.exec(line.trim());
    if (head) {
      current = { at: head[1], by: head[2], note: '', files: [] };
      accepted.push(current);
      continue;
    }
    if (!current) continue;
    const note = /^-\s+原因:\s*(.*)$/.exec(line.trim());
    if (note) {
      current.note = note[1].trim();
      continue;
    }
    const files = /^-\s+文件:\s*(.*)$/.exec(line.trim());
    if (files) {
      current.files = files[1]
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== '(none)');
    }
  }

  return {
    milestone,
    repo: field(lines, 'repo') || undefined,
    redEvidence: field(lines, 'red evidence'),
    verifyCommand: field(lines, 'verify command').replace(/^`|`$/g, ''),
    created: field(lines, 'created'),
    updated: field(lines, 'updated'),
    testFiles,
    acceptance,
    openQuestions,
    accepted,
  };
}

export function readHandoff(repoAbs: string, milestone: string): HandoffDoc | null {
  const file = handoffPath(repoAbs, milestone);
  if (!exists(file)) return null;
  return parseHandoff(readText(file));
}

export interface HandoffInput {
  repoAbs: string;
  milestone: string;
  repo?: string;
  todo: TodoDoc;
  redEvidence: string;
  verifyCommand?: string;
  openQuestions?: string[];
  createdAt?: string;
  accepted?: HandoffAcceptedChange[];
}

export interface HandoffWriteResult {
  file: string;
  doc: HandoffDoc;
  warnings: string[];
}

/** Build the test-file table from the TODO's declared impact files. */
export function collectTestFiles(
  repoAbs: string,
  todo: TodoDoc,
): { files: HandoffTestFile[]; warnings: string[] } {
  const warnings: string[] = [];
  const declared = todo.allowedFiles;
  const testPaths = expandDeclaredTestFiles(repoAbs, declared);
  const files: HandoffTestFile[] = [];
  for (const rel of testPaths) {
    const abs = path.join(repoAbs, rel);
    if (!exists(abs)) {
      warnings.push(`handoff: 测试文件不存在: ${rel}`);
      continue;
    }
    files.push({ path: rel, sha256: sha256File(abs) });
  }
  for (const raw of declared) {
    const entry = String(raw).trim().replace(/^\.\//, '');
    if (!isTestPath(entry) || /[*?]/.test(entry)) continue;
    if (!exists(path.join(repoAbs, entry)))
      warnings.push(`handoff: 声明的测试路径不存在: ${entry}`);
  }
  return { files, warnings };
}

function acceptanceFor(todo: TodoDoc, testFiles: HandoffTestFile[]): HandoffAcceptance[] {
  const tests = testFiles.map((f) => f.path);
  return todo.acceptance.map((item, i) => ({
    item,
    testId: `${todo.id}-A${i + 1}`,
    tests,
  }));
}

export function writeHandoff(input: HandoffInput): HandoffWriteResult {
  const { files, warnings } = collectTestFiles(input.repoAbs, input.todo);
  const now = new Date().toISOString();
  const doc: HandoffDoc = {
    milestone: input.milestone,
    repo: input.repo,
    redEvidence: input.redEvidence,
    verifyCommand: input.verifyCommand ?? '',
    created: input.createdAt || now,
    updated: now,
    testFiles: files,
    acceptance: acceptanceFor(input.todo, files),
    openQuestions: input.openQuestions ?? [],
    accepted: input.accepted ?? [],
  };
  const file = handoffPath(input.repoAbs, input.milestone);
  ensureDir(path.dirname(file));
  writeAtomic(file, render(doc));
  return { file, doc, warnings };
}

/** Compare the recorded hashes with the files currently declared by the TODO. */
export function verifyHandoff(repoAbs: string, milestone: string, todo: TodoDoc): HandoffDrift {
  const file = handoffPath(repoAbs, milestone);
  const doc = readHandoff(repoAbs, milestone);
  if (!doc) return { recorded: false, missing: [], changed: [], added: [], handoffFile: file };
  const recorded = new Map(doc.testFiles.map((f) => [f.path, f.sha256]));
  const current = expandDeclaredTestFiles(repoAbs, todo.allowedFiles);
  const currentSet = new Set(current);
  const missing: string[] = [];
  const changed: string[] = [];
  const added: string[] = [];
  for (const rel of current) {
    const abs = path.join(repoAbs, rel);
    if (!recorded.has(rel)) {
      added.push(rel);
      continue;
    }
    try {
      if (sha256File(abs) !== recorded.get(rel)) changed.push(rel);
    } catch {
      missing.push(rel);
    }
  }
  for (const rel of recorded.keys()) {
    if (!currentSet.has(rel)) missing.push(rel);
  }
  return {
    recorded: true,
    missing: [...new Set(missing)].sort(),
    changed: [...new Set(changed)].sort(),
    added: [...new Set(added)].sort(),
    handoffFile: file,
  };
}

export function driftFiles(drift: HandoffDrift): string[] {
  return [...new Set([...drift.missing, ...drift.changed, ...drift.added])].sort();
}

/**
 * Explicitly accept current test files as the new baseline. The reason is kept
 * in the handoff so a later reviewer can see who allowed the change.
 */
export function acceptHandoffDrift(
  input: HandoffInput & { by: string; note: string; drift: HandoffDrift },
): HandoffWriteResult {
  const previous = readHandoff(input.repoAbs, input.milestone);
  const accepted: HandoffAcceptedChange[] = [
    ...(previous?.accepted ?? []),
    {
      at: new Date().toISOString(),
      by: input.by,
      note: input.note,
      files: driftFiles(input.drift),
    },
  ];
  return writeHandoff({
    ...input,
    createdAt: previous?.created || input.createdAt,
    redEvidence: previous?.redEvidence || input.redEvidence,
    verifyCommand: previous?.verifyCommand || input.verifyCommand,
    accepted,
  });
}
