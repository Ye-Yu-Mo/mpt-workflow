import fs from 'node:fs';
import path from 'node:path';
import { configPath, loadConfig, runtimeDir } from './config.js';
import type { DocLayout } from './doc-layout.js';
import { ensureDir, exists, readText, writeAtomic } from './fsutil.js';
import { allChangedFiles, git, gitInfo } from './git.js';
import { LaneStore } from './lanes.js';
import {
  applyConfigPreviewUnlocked,
  previewConfigMigration,
  setProgramDocLayoutUnlocked,
} from './migrate.js';
import {
  isGeneratedQuestionsIndex,
  parseRepoQuestions,
  questionsIndexFile,
  regenerateQuestionsIndex,
  renderQuestionsIndex,
  splitLegacyQuestionBlocks,
} from './questions.js';
import { withLock } from './state.js';

export type DocMigrationActionKind =
  | 'mkdir'
  | 'move'
  | 'split-question'
  | 'write-index'
  | 'set-config'
  | 'noop'
  | 'warn'
  | 'conflict';

export interface DocMigrationAction {
  repo: string;
  kind: DocMigrationActionKind;
  from?: string;
  to?: string;
  detail?: string;
}

export interface DocMigrationPreview {
  actions: DocMigrationAction[];
  conflicts: string[];
  warnings: string[];
  configChanges: string[];
  idempotent: boolean;
}

interface MovePlan {
  repo: string;
  repoAbs: string;
  fromRel: string;
  toRel: string;
  /** Target already has identical content; only the stale source is removed. */
  dedupe: boolean;
}

interface SplitPlan {
  repo: string;
  repoAbs: string;
  id: string;
  fromRel: string;
  toRel: string;
  block: string;
}

interface IndexPlan {
  repo: string;
  repoAbs: string;
  label?: string;
}

interface Plan {
  moves: MovePlan[];
  splits: SplitPlan[];
  indexes: IndexPlan[];
  actions: DocMigrationAction[];
  conflicts: string[];
  warnings: string[];
}

function posix(rel: string): string {
  return rel.split(path.sep).join('/');
}

function sameContent(a: string, b: string): boolean {
  return a.replace(/\s*$/, '') === b.replace(/\s*$/, '');
}

/** Would git ignore this destination? Migrating into it would lose the file. */
function gitIgnored(repoAbs: string, rel: string): boolean {
  if (!gitInfo(repoAbs).available) return false;
  return git(repoAbs, ['check-ignore', '-q', rel]).ok;
}

function planMove(plan: Plan, repo: string, repoAbs: string, fromRel: string): void {
  const fromAbs = path.join(repoAbs, ...fromRel.split('/'));
  const toRel = `docs/${path.posix.basename(fromRel)}`;
  const toAbs = path.join(repoAbs, ...toRel.split('/'));
  if (!exists(fromAbs)) return;
  if (gitIgnored(repoAbs, toRel)) {
    plan.conflicts.push(
      `${repo}: ${toRel} 被 .gitignore 忽略；迁移会丢失 ${fromRel}，先调整 .gitignore`,
    );
    plan.actions.push({ repo, kind: 'conflict', from: fromRel, to: toRel });
    return;
  }
  if (exists(toAbs)) {
    if (sameContent(readText(fromAbs), readText(toAbs))) {
      plan.moves.push({ repo, repoAbs, fromRel, toRel, dedupe: true });
      plan.actions.push({
        repo,
        kind: 'move',
        from: fromRel,
        to: toRel,
        detail: '目标已存在且内容一致，删除旧文件',
      });
    } else {
      plan.conflicts.push(`${repo}: ${fromRel} 与 ${toRel} 都存在且内容不同；先手工合并再迁移`);
      plan.actions.push({ repo, kind: 'conflict', from: fromRel, to: toRel });
    }
    return;
  }
  plan.moves.push({ repo, repoAbs, fromRel, toRel, dedupe: false });
  plan.actions.push({ repo, kind: 'move', from: fromRel, to: toRel });
}

function planQuestions(plan: Plan, repo: string, repoAbs: string, repoLabel?: string): void {
  const indexAbs = questionsIndexFile(repoAbs, 'docs');
  const indexRel = posix(path.relative(repoAbs, indexAbs));
  const text = exists(indexAbs) ? readText(indexAbs) : '';
  let needsIndex = false;
  const seen = new Set<string>();

  if (text && !isGeneratedQuestionsIndex(text)) {
    for (const { id, block } of splitLegacyQuestionBlocks(text)) {
      if (seen.has(id)) {
        plan.conflicts.push(`${repo}: 索引里问题 id ${id} 重复；先手工合并再迁移`);
        plan.actions.push({ repo, kind: 'conflict', detail: id });
        continue;
      }
      seen.add(id);
      const toRel = `docs/questions/${id}.md`;
      const toAbs = path.join(repoAbs, ...toRel.split('/'));
      if (gitIgnored(repoAbs, toRel)) {
        plan.conflicts.push(`${repo}: ${toRel} 被 .gitignore 忽略，无法保存问题 ${id}`);
        plan.actions.push({ repo, kind: 'conflict', to: toRel, detail: id });
        continue;
      }
      if (exists(toAbs)) {
        if (!sameContent(readText(toAbs), block)) {
          plan.conflicts.push(`${repo}: 问题 ${id} 在索引与 ${toRel} 中内容不同；先手工合并`);
          plan.actions.push({ repo, kind: 'conflict', to: toRel, detail: id });
        }
        continue;
      }
      plan.splits.push({ repo, repoAbs, id, fromRel: indexRel, toRel, block });
      plan.actions.push({ repo, kind: 'split-question', from: indexRel, to: toRel, detail: id });
      needsIndex = true;
    }
    // A legacy board must become the generated index even when every block
    // already has an identical file.
    needsIndex = true;
  }

  if (!needsIndex && text && isGeneratedQuestionsIndex(text)) {
    const expected = renderQuestionsIndex(parseRepoQuestions(repoAbs, 'docs', repoLabel));
    needsIndex = !sameContent(expected, text);
  }
  if (!needsIndex && !text && exists(path.join(repoAbs, 'docs', 'questions'))) {
    const expected = renderQuestionsIndex(parseRepoQuestions(repoAbs, 'docs', repoLabel));
    needsIndex = true;
    if (exists(indexAbs) && sameContent(expected, readText(indexAbs))) needsIndex = false;
  }
  // A repo without any board still gets the generated index that `init` would
  // create, so a later doctor run does not warn about a missing board.
  if (!needsIndex && !text && repoLabel) needsIndex = true;
  if (needsIndex && gitIgnored(repoAbs, indexRel)) {
    plan.conflicts.push(`${repo}: ${indexRel} 被 .gitignore 忽略，无法生成索引`);
    needsIndex = false;
  }

  if (needsIndex) {
    plan.indexes.push({ repo, repoAbs, label: repoLabel });
    plan.actions.push({ repo, kind: 'write-index', to: indexRel });
  }
}

function planRepo(plan: Plan, repo: string, repoAbs: string, label?: string): void {
  planMove(plan, repo, repoAbs, 'PLAN.md');
  let names: string[] = [];
  try {
    names = fs.readdirSync(repoAbs);
  } catch {
    names = [];
  }
  for (const name of names.sort()) {
    if (/^TODO-M\d+\.md$/.test(name)) planMove(plan, repo, repoAbs, name);
  }
  planQuestions(plan, repo, repoAbs, label);
}

function dirtyViolations(repoAbs: string, rels: string[]): string[] {
  if (!gitInfo(repoAbs).available) return [];
  const changed = new Set(allChangedFiles(repoAbs));
  return rels.filter((r) => changed.has(r));
}

/** Build the migration plan; read-only. */
export function previewDocsMigration(root: string): DocMigrationPreview {
  const cfg = loadConfig(root);
  if (!cfg) throw new Error(`缺少 ${configPath(root)}`);
  const plan: Plan = {
    moves: [],
    splits: [],
    indexes: [],
    actions: [],
    conflicts: [],
    warnings: [],
  };
  const lanes = new LaneStore(root).open();
  if (lanes.length) {
    plan.conflicts.push(
      `仍有活动 lane（${lanes.map((l) => l.lane_id).join(', ')}）；先合并/释放再迁移`,
    );
  }

  for (const r of cfg.repos) {
    if (r.doc_layout === 'flat') {
      plan.warnings.push(`${r.id}: 显式 doc_layout: flat，跳过`);
      continue;
    }
    const abs = path.isAbsolute(r.path) ? r.path : path.join(root, r.path);
    if (!exists(abs)) {
      plan.warnings.push(`${r.id}: 仓库目录不存在，跳过`);
      continue;
    }
    const before = plan.actions.length;
    planRepo(plan, r.id, abs, r.id);
    const touched = plan.actions
      .slice(before)
      .flatMap((a) => [a.from, a.to])
      .filter((x): x is string => Boolean(x));
    const dirty = dirtyViolations(abs, touched);
    if (dirty.length) {
      plan.conflicts.push(`${r.id}: 迁移路径有未提交改动: ${dirty.slice(0, 5).join(', ')}`);
    }
    if (!gitInfo(abs).available) {
      plan.warnings.push(`${r.id}: 不是 git 仓库；迁移无法用 git 回滚，只能依赖 journal`);
    }
  }

  // The umbrella always follows the program layout.
  const beforeRoot = plan.actions.length;
  planRepo(plan, 'root', root);
  const rootTouched = plan.actions
    .slice(beforeRoot)
    .flatMap((a) => [a.from, a.to])
    .filter((x): x is string => Boolean(x));
  const rootDirty = dirtyViolations(root, rootTouched);
  if (rootDirty.length) {
    plan.conflicts.push(`root: 迁移路径有未提交改动: ${rootDirty.slice(0, 5).join(', ')}`);
  }

  const configChanges = previewConfigMigration(root).changes.slice();
  const programLayout: DocLayout = cfg.doc_layout === 'docs' ? 'docs' : 'flat';
  if (programLayout !== 'docs') configChanges.push('设置 program.yaml doc_layout: docs');
  if (configChanges.length) {
    plan.actions.push({ repo: 'root', kind: 'set-config', detail: 'doc_layout: docs' });
  }

  const hasWork = plan.actions.some((a) => a.kind !== 'warn' && a.kind !== 'noop');
  const idempotent = !hasWork && plan.conflicts.length === 0;

  return {
    actions: plan.actions,
    conflicts: plan.conflicts,
    warnings: plan.warnings,
    configChanges,
    idempotent,
  };
}

interface JournalStep {
  kind: 'move' | 'copy' | 'created' | 'index';
  from?: string;
  to?: string;
  file?: string;
  original?: string;
}

/** Apply the migration. No commit is created; files are only moved/rewritten. */
export function migrateDocs(
  root: string,
  apply: boolean,
): DocMigrationPreview & { applied: boolean } {
  const preview = previewDocsMigration(root);
  if (!apply) return { ...preview, applied: false };
  return withLock(root, 'doc-migrate', () => {
    const p = previewDocsMigration(root);
    if (p.conflicts.length) {
      throw new Error(`不能迁移：\n- ${p.conflicts.join('\n- ')}`);
    }
    if (p.idempotent) return { ...p, applied: false };

    const journal: JournalStep[] = [];
    const journalFile = path.join(
      runtimeDir(root),
      'doc-migrate',
      `${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
    );
    try {
      // Rebuild the internal plan (previewDocsMigration exposes only actions).
      const plan = buildPlan(root);
      for (const move of plan.moves) {
        const from = path.join(move.repoAbs, ...move.fromRel.split('/'));
        const to = path.join(move.repoAbs, ...move.toRel.split('/'));
        ensureDir(path.dirname(to));
        if (move.dedupe) {
          fs.unlinkSync(from);
          journal.push({ kind: 'copy', from: to, to: from });
        } else {
          fs.renameSync(from, to);
          journal.push({ kind: 'move', from, to });
        }
      }
      for (const split of plan.splits) {
        const to = path.join(split.repoAbs, ...split.toRel.split('/'));
        ensureDir(path.dirname(to));
        writeAtomic(to, split.block);
        journal.push({ kind: 'created', file: to });
      }
      if (plan.indexes.length) {
        withLock(root, 'questions', () => {
          for (const idx of plan.indexes) {
            const indexFile = questionsIndexFile(idx.repoAbs, 'docs');
            journal.push({
              kind: 'index',
              file: indexFile,
              original: exists(indexFile) ? readText(indexFile) : undefined,
            });
            regenerateQuestionsIndex(idx.repoAbs, 'docs', idx.label);
          }
        });
      }
      withLock(root, 'program', () => {
        applyConfigPreviewUnlocked(root, previewConfigMigration(root));
        setProgramDocLayoutUnlocked(root, 'docs');
      });
    } catch (e) {
      for (const step of [...journal].reverse()) {
        try {
          if (step.kind === 'move' && step.from && step.to) fs.renameSync(step.to, step.from);
          else if (step.kind === 'copy' && step.from && step.to)
            fs.copyFileSync(step.from, step.to);
          else if (step.kind === 'created' && step.file && exists(step.file))
            fs.unlinkSync(step.file);
          else if (step.kind === 'index' && step.file) {
            if (step.original !== undefined) writeAtomic(step.file, step.original);
            else if (exists(step.file)) fs.unlinkSync(step.file);
          }
        } catch {
          /* best effort */
        }
      }
      ensureDir(path.dirname(journalFile));
      writeAtomic(
        journalFile,
        `${JSON.stringify({ at: new Date().toISOString(), steps: journal }, null, 2)}\n`,
      );
      const err = e as Error;
      throw new Error(`迁移失败并已尽力回滚；journal: ${journalFile}\n${err.message}`);
    }
    return { ...p, applied: true };
  });
}

/** Internal plan reused by preview and apply. */
function buildPlan(root: string): Plan {
  const cfg = loadConfig(root);
  if (!cfg) throw new Error(`缺少 ${configPath(root)}`);
  const plan: Plan = {
    moves: [],
    splits: [],
    indexes: [],
    actions: [],
    conflicts: [],
    warnings: [],
  };
  for (const r of cfg.repos) {
    if (r.doc_layout === 'flat') continue;
    const abs = path.isAbsolute(r.path) ? r.path : path.join(root, r.path);
    if (!exists(abs)) continue;
    planRepo(plan, r.id, abs, r.id);
  }
  planRepo(plan, 'root', root);
  return plan;
}
