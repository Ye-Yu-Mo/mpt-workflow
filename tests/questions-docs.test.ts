import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  appendQuestion,
  appendRepoQuestion,
  importLegacyQuestions,
  isGeneratedQuestionsIndex,
  nextQuestionIdForRepo,
  parseRepoQuestions,
  QUESTIONS_INDEX_MARKER,
  questionFilePath,
  questionsIndexFile,
  renderQuestionsIndex,
  updateRepoQuestion,
} from '../src/core/questions.js';

function repo() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wf-qdocs-'));
}

test('docs layout writes one file per question and a deterministic index', () => {
  const abs = repo();
  const q = {
    id: 'Q-repo-a-001',
    to: 'PLAN',
    from: 'todo',
    blocking: true,
    context: '需要选择 A | B',
    options: [{ id: 'A', text: 'one' }],
  };
  const file = appendRepoQuestion(abs, 'docs', q);
  assert.equal(file, questionFilePath(abs, 'docs', q.id));
  assert.match(fs.readFileSync(file, 'utf8'), /^## Q-repo-a-001 \[open\] to: PLAN/);

  const index = questionsIndexFile(abs, 'docs');
  const text = fs.readFileSync(index, 'utf8');
  assert.ok(isGeneratedQuestionsIndex(text));
  assert.match(text, /Q-repo-a-001/);
  assert.match(text, /A \\\| B/);
  assert.ok(!text.includes('## Q-'));

  const parsed = parseRepoQuestions(abs, 'docs', 'repo-a');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, q.id);
  assert.equal(parsed[0].blocking, true);

  // Repeated regeneration is byte-identical.
  const before = fs.readFileSync(index, 'utf8');
  updateRepoQuestion(abs, 'docs', q.id, { status: 'answered', answer: 'A' });
  const answered = parseRepoQuestions(abs, 'docs', 'repo-a');
  assert.equal(answered[0].status, 'answered');
  assert.equal(answered[0].answer, 'A');
  const after = fs.readFileSync(index, 'utf8');
  assert.notEqual(before, after);
  const settled = fs.readFileSync(index, 'utf8');
  updateRepoQuestion(abs, 'docs', q.id, { status: 'answered' });
  assert.equal(fs.readFileSync(index, 'utf8'), settled);
});

test('docs layout allocates ids without colliding with existing files', () => {
  const abs = repo();
  const existing = [{ id: 'Q-repo-a-001' }, { id: 'Q-repo-a-002' }];
  assert.equal(nextQuestionIdForRepo(abs, 'docs', existing, 'repo-a'), 'Q-repo-a-003');
  // A stray file with no parseable heading still blocks the id.
  fs.mkdirSync(path.join(abs, 'docs', 'questions'), { recursive: true });
  fs.writeFileSync(questionFilePath(abs, 'docs', 'Q-repo-a-003'), 'corrupt\n');
  assert.equal(nextQuestionIdForRepo(abs, 'docs', existing, 'repo-a'), 'Q-repo-a-004');
});

test('legacy question blocks are imported without losing content', () => {
  const abs = repo();
  fs.mkdirSync(path.join(abs, 'docs'), { recursive: true });
  const legacy = `# Agent Questions

## Q-repo-a-001 [open] to: PLAN
- from: todo
- blocking: yes
- context: legacy question
- answer:
- resolution:
`;
  fs.writeFileSync(questionsIndexFile(abs, 'docs'), legacy);
  const ids = importLegacyQuestions(abs, 'docs');
  assert.deepEqual(ids, ['Q-repo-a-001']);
  assert.ok(fs.existsSync(questionFilePath(abs, 'docs', 'Q-repo-a-001')));
  const parsed = parseRepoQuestions(abs, 'docs', 'repo-a');
  assert.equal(parsed.length, 1);
  assert.match(parsed[0].context, /legacy question/);
  // A second import is a no-op.
  assert.deepEqual(importLegacyQuestions(abs, 'docs'), []);

  fs.writeFileSync(questionFilePath(abs, 'docs', 'Q-repo-a-001'), 'different\n');
  assert.throws(() => importLegacyQuestions(abs, 'docs'), /内容不一致/);
});

test('flat append refuses a generated index', () => {
  const abs = repo();
  appendRepoQuestion(abs, 'docs', {
    id: 'Q-repo-a-001',
    to: 'PLAN',
    from: 'todo',
    blocking: false,
    context: 'x',
  });
  assert.throws(
    () =>
      appendQuestion(questionsIndexFile(abs, 'docs'), {
        id: 'Q-repo-a-002',
        to: 'PLAN',
        from: 'todo',
        blocking: false,
        context: 'y',
      }),
    /生成索引/,
  );
});

test('index rendering escapes table cells and sorts by id', () => {
  const text = renderQuestionsIndex([
    {
      id: 'Q-b-2',
      status: 'open',
      to: 'PLAN',
      from: 'todo',
      blocking: false,
      blockingRaw: 'no',
      context: 'second',
      options: [],
      file: '',
      lineStart: 1,
      lineEnd: 2,
    },
    {
      id: 'Q-b-1',
      status: 'closed',
      to: 'PLAN',
      from: 'todo',
      blocking: true,
      blockingRaw: 'yes',
      context: 'first\nline | pipe\\path',
      options: [],
      file: '',
      lineStart: 1,
      lineEnd: 2,
    },
  ]);
  assert.ok(text.startsWith(QUESTIONS_INDEX_MARKER));
  assert.ok(text.indexOf('Q-b-1') < text.indexOf('Q-b-2'));
  assert.match(text, /first line \\\| pipe/);
  assert.ok(text.includes('pipe\\\\path'), 'backslashes are doubled');
});

test('flat mode reads and updates per-question files from a generated index', () => {
  const abs = repo();
  appendRepoQuestion(abs, 'docs', {
    id: 'Q-repo-a-001',
    to: 'PLAN',
    from: 'todo',
    blocking: true,
    context: 'half-migrated',
  });
  // Config still says flat, but the board is a generated index.
  const seen = parseRepoQuestions(abs, 'flat', 'repo-a');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].blocking, true);
  assert.equal(updateRepoQuestion(abs, 'flat', seen[0].id, { status: 'closed' }), true);
  assert.equal(parseRepoQuestions(abs, 'flat')[0].status, 'closed');

  appendRepoQuestion(abs, 'flat', {
    id: 'Q-repo-a-002',
    to: 'PLAN',
    from: 'todo',
    blocking: false,
    context: 'second',
  });
  const all = parseRepoQuestions(abs, 'flat', 'repo-a');
  assert.deepEqual(
    all.map((q) => q.id),
    ['Q-repo-a-001', 'Q-repo-a-002'],
  );
});

test('flat mode keeps per-question files when the board is missing', () => {
  const abs = repo();
  appendRepoQuestion(abs, 'docs', {
    id: 'Q-repo-a-001',
    to: 'PLAN',
    from: 'todo',
    blocking: true,
    context: 'first',
  });
  fs.rmSync(questionsIndexFile(abs, 'docs'));
  appendRepoQuestion(abs, 'flat', {
    id: 'Q-repo-a-002',
    to: 'PLAN',
    from: 'todo',
    blocking: false,
    context: 'second',
  });
  assert.match(
    fs.readFileSync(questionsIndexFile(abs, 'flat'), 'utf8'),
    /generated by mpt-workflow/,
  );
  const ids = parseRepoQuestions(abs, 'flat', 'repo-a').map((q) => q.id);
  assert.deepEqual(ids, ['Q-repo-a-001', 'Q-repo-a-002']);
});
