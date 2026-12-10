import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseTodo } from '../src/core/docs.js';
import {
  acceptHandoffDrift,
  expandDeclaredTestFiles,
  isTestPath,
  parseHandoff,
  verifyHandoff,
  writeHandoff,
} from '../src/core/handoff.js';

function fixture() {
  const repoAbs = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-handoff-'));
  fs.mkdirSync(path.join(repoAbs, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoAbs, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(repoAbs, 'src', 'm1.ts'), 'export const m1 = 1;\n');
  fs.writeFileSync(path.join(repoAbs, 'tests', 'm1.test.ts'), 'test("m1", () => {});\n');
  fs.writeFileSync(
    path.join(repoAbs, 'TODO-M1.md'),
    `# TODO-M1: first

> 状态：待实现

## 0. 边界

- **影响文件**：
  - \`src/m1.ts\`
  - \`tests/**\`

## 3. 验收标准

- [ ] m1 works
- [ ] tests pass
`,
  );
  const todo = parseTodo(path.join(repoAbs, 'TODO-M1.md'));
  assert.ok(todo);
  return { repoAbs, todo };
}

test('handoff: test paths are detected and declared globs are expanded', () => {
  const { repoAbs, todo } = fixture();
  assert.equal(isTestPath('tests/m1.test.ts'), true);
  assert.equal(isTestPath('tests/helpers.ts'), true);
  assert.equal(isTestPath('src/m1.ts'), false);
  assert.deepEqual(expandDeclaredTestFiles(repoAbs, todo.allowedFiles), ['tests/m1.test.ts']);
});

test('handoff: pipe and backslash in acceptance text round-trip', () => {
  const { repoAbs } = fixture();
  fs.writeFileSync(
    path.join(repoAbs, 'TODO-M1.md'),
    `# TODO-M1: first

> 状态：待实现

## 0. 边界

- **影响文件**：
  - \`tests/**\`

## 3. 验收标准

- [ ] a | b \\\\ c
`,
  );
  const todo = parseTodo(path.join(repoAbs, 'TODO-M1.md'));
  assert.ok(todo);
  const written = writeHandoff({
    repoAbs,
    milestone: 'M1',
    repo: 'repo-a',
    todo,
    redEvidence: 'E1',
  });
  const parsed = parseHandoff(fs.readFileSync(written.file, 'utf8'));
  assert.ok(parsed);
  assert.equal(parsed.acceptance[0].item, 'a | b \\\\ c');
});

test('handoff: write, parse and verify hashes', () => {
  const { repoAbs, todo } = fixture();
  const written = writeHandoff({
    repoAbs,
    milestone: 'M1',
    repo: 'repo-a',
    todo,
    redEvidence: 'E2',
    verifyCommand: 'npm test',
    openQuestions: ['Q-001 [open]: 需要确认边界'],
  });
  assert.ok(fs.existsSync(written.file));
  assert.equal(written.doc.testFiles.length, 1);
  assert.match(written.doc.testFiles[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(written.doc.acceptance.length, 2);
  assert.equal(written.doc.acceptance[0].testId, 'M1-A1');

  const parsed = parseHandoff(fs.readFileSync(written.file, 'utf8'));
  assert.ok(parsed);
  assert.equal(parsed.milestone, 'M1');
  assert.equal(parsed.redEvidence, 'E2');
  assert.equal(parsed.verifyCommand, 'npm test');
  assert.deepEqual(parsed.testFiles, written.doc.testFiles);
  assert.deepEqual(parsed.acceptance, written.doc.acceptance);
  assert.deepEqual(parsed.openQuestions, ['Q-001 [open]: 需要确认边界']);

  let drift = verifyHandoff(repoAbs, 'M1', todo);
  assert.equal(drift.recorded, true);
  assert.deepEqual([drift.changed, drift.added, drift.missing], [[], [], []]);

  fs.writeFileSync(path.join(repoAbs, 'tests', 'm1.test.ts'), 'test("changed", () => {});\n');
  fs.writeFileSync(path.join(repoAbs, 'tests', 'extra.test.ts'), 'test("extra", () => {});\n');
  drift = verifyHandoff(repoAbs, 'M1', todo);
  assert.deepEqual(drift.changed, ['tests/m1.test.ts']);
  assert.deepEqual(drift.added, ['tests/extra.test.ts']);
  assert.deepEqual(drift.missing, []);

  fs.rmSync(path.join(repoAbs, 'tests', 'extra.test.ts'));
  fs.rmSync(path.join(repoAbs, 'tests', 'm1.test.ts'));
  drift = verifyHandoff(repoAbs, 'M1', todo);
  assert.deepEqual(drift.missing, ['tests/m1.test.ts']);

  const accepted = acceptHandoffDrift({
    repoAbs,
    milestone: 'M1',
    repo: 'repo-a',
    todo,
    redEvidence: 'E2',
    verifyCommand: 'npm test',
    by: 'plan@repo-a',
    note: '测试拆分由 plan 同意',
    drift,
  });
  assert.equal(accepted.doc.accepted.length, 1);
  assert.equal(accepted.doc.accepted[0].by, 'plan@repo-a');
  assert.equal(accepted.doc.accepted[0].note, '测试拆分由 plan 同意');
  assert.deepEqual(accepted.doc.accepted[0].files, ['tests/m1.test.ts']);
  assert.equal(accepted.doc.redEvidence, 'E2', 'red evidence survives a baseline refresh');

  const reparsed = parseHandoff(fs.readFileSync(accepted.file, 'utf8'));
  assert.deepEqual(reparsed?.accepted, accepted.doc.accepted);
  assert.deepEqual(verifyHandoff(repoAbs, 'M1', todo).changed, [], 'baseline now matches');
});
