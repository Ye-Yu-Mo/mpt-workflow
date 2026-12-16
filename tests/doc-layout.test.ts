import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAcl } from '../src/core/acl.js';
import {
  alternateDocPaths,
  docPaths,
  isSafeMilestone,
  isSafeQuestionId,
  isSafeRel,
  normalizeDocLayout,
  repoDocPaths,
  resolveRepoDocLayout,
  resolveRootDocLayout,
} from '../src/core/doc-layout.js';
import type { ProgramConfig } from '../src/core/types.js';
import { isMachineManagedFile, isWorkflowManaged } from '../src/core/workflow.js';

test('doc layout resolves repo override > program > flat', () => {
  assert.equal(resolveRepoDocLayout(undefined, undefined), 'flat');
  assert.equal(resolveRepoDocLayout('docs', undefined), 'docs');
  assert.equal(resolveRepoDocLayout('docs', 'flat'), 'flat');
  assert.equal(resolveRepoDocLayout('flat', 'docs'), 'docs');
  assert.equal(normalizeDocLayout('nope'), undefined);
  assert.equal(normalizeDocLayout('DOCS'), undefined);
  assert.equal(resolveRootDocLayout('docs'), 'docs');
  assert.equal(resolveRootDocLayout('bogus' as never), 'flat');

  const cfg = {
    program: 'p',
    root: '/r',
    phases: [],
    contracts: [],
    repos: [
      { id: 'a', path: 'a', doc_layout: 'flat' as const },
      { id: 'b', path: 'b' },
    ],
    doc_layout: 'docs' as const,
  } as ProgramConfig;
  assert.equal(repoDocPaths(cfg, 'a').layout, 'flat');
  assert.equal(repoDocPaths(cfg, 'b').layout, 'docs');
  assert.equal(repoDocPaths(cfg, 'missing').layout, 'docs');
});

test('doc layout paths are exact and safe', () => {
  const flat = docPaths('flat');
  assert.equal(flat.planRel, 'PLAN.md');
  assert.equal(flat.todoRel('M1'), 'TODO-M1.md');
  assert.equal(flat.questionRel('Q-repo-a-001'), 'docs/agent-questions.md');
  assert.equal(flat.classify('PLAN.md'), 'plan');
  assert.equal(flat.classify('TODO-M2.md'), 'todo');
  // docs/PLAN.md and docs/TODO-Mn.md are discovery fallbacks in flat mode.
  assert.equal(flat.classify('docs/TODO-M1.md'), 'todo');
  assert.equal(flat.classify('DOCS/TODO-M1.MD'), 'todo');
  assert.equal(flat.canonicalRel('docs/PLAN.md'), 'plan.md');
  assert.equal(flat.canonicalRel('Docs/Questions/Q-x.md'), 'docs/agent-questions.md');
  assert.equal(flat.isQuestionsManagedRel('docs/agent-questions.md'), true);

  const docs = docPaths('docs');
  assert.equal(docs.planRel, 'docs/PLAN.md');
  assert.equal(docs.todoRel('M1'), 'docs/TODO-M1.md');
  assert.equal(docs.questionRel('Q-repo-a-001'), 'docs/questions/Q-repo-a-001.md');
  assert.equal(docs.classify('docs/PLAN.md'), 'plan');
  assert.equal(docs.classify('docs/TODO-M2.md'), 'todo');
  assert.equal(docs.classify('PLAN.md'), null);
  // Case-insensitive filesystems must not spell around the layout rules.
  assert.equal(docs.classify('Docs/PLAN.md'), 'plan');
  assert.equal(docs.classify('docs/plan.md'), 'plan');
  assert.equal(docs.canonicalRel('Docs/PLAN.md'), 'PLAN.md');
  assert.equal(docs.canonicalRel('Docs/questions/Q-x.md'), 'docs/agent-questions.md');
  assert.equal(docs.isQuestionsManagedRel('docs/questions/Q-root-1.md'), true);
  assert.equal(docs.canonicalRel('docs/PLAN.md'), 'PLAN.md');
  assert.equal(docs.canonicalRel('docs/TODO-M3.md'), 'TODO-M3.md');
  assert.equal(docs.canonicalRel('docs/questions/Q-x-1.md'), 'docs/agent-questions.md');
  assert.equal(alternateDocPaths('docs').layout, 'flat');

  assert.throws(() => docs.todoRel('../M1'));
  assert.throws(() => docs.questionRel('Q-bad/../../../x'));
  assert.equal(isSafeMilestone('M12'), true);
  assert.equal(isSafeMilestone('M1x'), false);
  assert.equal(isSafeQuestionId('Q-repo-a-1'), true);
  assert.equal(isSafeQuestionId('Q-../x'), false);
  assert.equal(isSafeRel('docs/PLAN.md'), true);
  assert.equal(isSafeRel('../PLAN.md'), false);
  assert.equal(isSafeRel('/abs/PLAN.md'), false);
  assert.equal(isSafeRel('docs\\PLAN.md'), false);
});

test('machine-managed files follow the layout', () => {
  assert.equal(isMachineManagedFile('TODO-M1.md'), true);
  assert.equal(isMachineManagedFile('docs/TODO-M1.md'), false);
  assert.equal(isMachineManagedFile('docs/TODO-M1.md', 'docs'), true);
  assert.equal(isMachineManagedFile('TODO-M1.md', 'docs'), false);
  assert.equal(isMachineManagedFile('docs/questions/Q-a-1.md', 'docs'), true);
  assert.equal(isMachineManagedFile('docs/questions/Q-a-1.md', 'flat'), false);
  assert.equal(isMachineManagedFile('docs/agent-questions.md', 'docs'), true);
  assert.equal(isWorkflowManaged('docs/PLAN.md', 'docs'), true);
  assert.equal(isWorkflowManaged('PLAN.md', 'docs'), false);
  assert.equal(isWorkflowManaged('PLAN.md', 'flat'), true);
});

test('docs-layout ACL maps documents onto the frozen rules', () => {
  const root = '/r';
  const repo = '/r/repo-a';
  const repos = [{ id: 'repo-a', abs: repo }];
  const opts = { docLayout: 'docs' as const };
  const acl = (role: 'plan' | 'todo' | 'main', rel: string) =>
    checkAcl(role, `${repo}/${rel}`, root, 'repo-a', repo, repos, [], opts).allowed;
  assert.equal(acl('plan', 'docs/PLAN.md'), true);
  assert.equal(acl('plan', 'docs/TODO-M1.md'), true);
  assert.equal(acl('plan', 'docs/agent-questions.md'), false);
  assert.equal(acl('plan', 'docs/questions/Q-repo-a-1.md'), false);
  assert.equal(acl('main', 'docs/PLAN.md'), true);
  assert.equal(acl('main', 'docs/questions/Q-repo-a-1.md'), true);
  assert.equal(acl('todo', 'docs/PLAN.md'), false);
  assert.equal(acl('todo', 'docs/questions/Q-repo-a-1.md'), false);
  // Case variants must not bypass the docs-layout protections for other roles.
  assert.equal(acl('todo', 'Docs/PLAN.md'), false);
  assert.equal(acl('main', 'Docs/Questions/Q-x.md'), true);
  // Flat rules still behave when no layout option is passed, and a flat repo
  // cannot use docs/PLAN.md as unprotected state.
  assert.equal(checkAcl('todo', `${repo}/PLAN.md`, root, 'repo-a', repo, repos).allowed, false);
  assert.equal(
    checkAcl('todo', `${repo}/docs/PLAN.md`, root, 'repo-a', repo, repos).allowed,
    false,
  );
  assert.equal(
    checkAcl('main', `${repo}/Docs/Questions/Q-x.md`, root, 'repo-a', repo, repos).allowed,
    true,
  );
});
