import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gitMutationReason } from '../src/core/command-guard.js';

test('gitMutationReason allows read-only diagnostics', () => {
  for (const command of [
    'git branch',
    'git branch --list',
    'git branch -a',
    'git branch --show-current',
    'git branch -v',
    'git -C repo branch -v',
    'git config --get user.name',
    'git config user.name',
    'git config --global user.name',
    'git config --global --list',
    'git remote',
    'git remote -v',
    'git remote show origin',
    'git worktree list',
    'git tag',
    'git tag -l',
    'git stash list',
    'git stash show',
    'git submodule status',
    'git fetch origin',
  ]) {
    assert.equal(gitMutationReason(command), null, command);
  }
});

test('gitMutationReason still refuses mutating git forms', () => {
  for (const command of [
    'git branch -D old',
    'git branch -d old',
    'git branch new-branch',
    'git branch --list -D old',
    'git config user.name x',
    'git config --unset user.name',
    'git config --global --add core.hooksPath /tmp/x',
    'git remote add origin url',
    'git remote set-url origin url',
    'git worktree add ../x',
    'git tag v1',
    'git tag -d v1',
    'git stash',
    'git stash push',
    'git submodule update --init',
    'git checkout main',
    'git add -A',
    'git commit -am x',
  ]) {
    assert.ok(gitMutationReason(command), command);
  }
});
