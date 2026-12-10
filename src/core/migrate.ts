import YAML from 'yaml';
import { configPath, SCHEMA_VERSION } from './config.js';
import type { DocLayout } from './doc-layout.js';
import { exists, readText, writeAtomic } from './fsutil.js';
import { withLock } from './state.js';

export { SCHEMA_VERSION };

export interface ConfigMigration {
  changes: string[];
  before: string;
  after: string;
}

/**
 * Preview the 0.x → 1.0 configuration migration. Idempotent: a current file
 * returns no changes. Comments and unknown keys are preserved.
 */
export function previewConfigMigration(root: string): ConfigMigration {
  const p = configPath(root);
  if (!exists(p)) throw new Error(`缺少 ${p}`);
  const before = readText(p);
  const doc = YAML.parseDocument(before);
  if (doc.errors.length > 0) {
    throw new Error(`program.yaml 不是合法 YAML: ${doc.errors[0].message}`);
  }
  if (!doc.contents || !YAML.isMap(doc.contents)) {
    throw new Error('program.yaml 顶层必须是映射（key: value），无法迁移');
  }
  const data = (doc.toJS() ?? {}) as Record<string, unknown>;
  const raw = data.schema_version;
  const version = Number(raw ?? SCHEMA_VERSION);
  if (Number.isFinite(version) && version > SCHEMA_VERSION) {
    throw new Error(
      `program.yaml schema_version=${version} 高于当前支持（${SCHEMA_VERSION}）；请升级 mpt-workflow`,
    );
  }

  const changes: string[] = [];
  if (raw === undefined || raw === null) {
    changes.push(`添加 schema_version: ${SCHEMA_VERSION}`);
  } else if (!Number.isFinite(version) || version < 1) {
    changes.push(`修正非法 schema_version=${String(raw)} → ${SCHEMA_VERSION}`);
  }
  if ('root' in data) changes.push('删除机器相关的 root 字段');

  if (changes.length === 0) return { changes, before, after: before };
  doc.set('schema_version', SCHEMA_VERSION);
  doc.delete('root');
  return { changes, before, after: doc.toString({ lineWidth: 0 }) };
}

/** Apply the preview under no lock; callers already hold `program`. */
export function applyConfigPreviewUnlocked(root: string, preview: ConfigMigration): boolean {
  if (preview.changes.length === 0) return false;
  writeAtomic(configPath(root), preview.after);
  return true;
}

/**
 * Set `doc_layout` on the YAML document, preserving comments and unrelated
 * keys. No lock; callers hold `program`. Returns true when the file changed.
 */
export function setProgramDocLayoutUnlocked(root: string, layout: DocLayout): boolean {
  const p = configPath(root);
  if (!exists(p)) throw new Error(`缺少 ${p}`);
  const doc = YAML.parseDocument(readText(p));
  if (doc.errors.length > 0) {
    throw new Error(`program.yaml 不是合法 YAML: ${doc.errors[0].message}`);
  }
  if (doc.get('doc_layout') === layout) return false;
  doc.set('doc_layout', layout);
  writeAtomic(p, doc.toString({ lineWidth: 0 }));
  return true;
}

/** Apply the preview when `apply` is true; returns what happened. */
export function migrateConfig(
  root: string,
  apply: boolean,
): ConfigMigration & { applied: boolean } {
  if (!apply) return { ...previewConfigMigration(root), applied: false };
  // Re-read and write under the config lock so a concurrent activate/updatePhase
  // cannot be overwritten by a stale preview.
  return withLock(root, 'program', () => {
    const preview = previewConfigMigration(root);
    const applied = preview.changes.length > 0;
    if (applied) writeAtomic(configPath(root), preview.after);
    return { ...preview, applied };
  });
}
