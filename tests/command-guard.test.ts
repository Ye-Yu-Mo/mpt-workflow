import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  gitMutationReason,
  opsMutationReason,
  orcaMutationReason,
  shellGuardText,
  shellRedirectTargets,
} from '../src/core/command-guard.js';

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

test('guards ignore heredoc/test data and local quoted arguments', () => {
  assert.equal(gitMutationReason("cat > docs/x.md <<'EOF'\ngit commit -m x\nEOF"), null);
  assert.equal(opsMutationReason("cat > tests/x.rs <<'EOF'\nsystemctl restart x\nEOF"), null);
  assert.equal(
    orcaMutationReason(
      "cat > tests/x.rs <<'EOF'\norca orchestration send --type question --subject x\nEOF",
    ),
    null,
  );
  assert.equal(opsMutationReason('echo "kill the cache"'), null);
  assert.equal(opsMutationReason("grep 'systemctl restart' docs/x.md"), null);
  assert.equal(gitMutationReason('git commit -m "kill the cache"') !== null, true);
  // Shell/remote execution and pipes into a shell still keep the payload.
  assert.ok(opsMutationReason("ssh leaf 'systemctl restart x'"));
  assert.ok(gitMutationReason("bash <<'EOF'\ngit commit -m x\nEOF"));
  assert.ok(opsMutationReason("echo 'systemctl restart' | bash"));
  assert.ok(gitMutationReason('git push "+refs/heads/*"'));
});

test('shellRedirectTargets ignores arrows, comparisons, quotes and heredocs', () => {
  assert.deepEqual(
    shellRedirectTargets(
      `cat > tests/x.rs <<'EOF'\nfn f() -> Runtime {}\nfn g() => Result<BrokerAdapter, E> {}\nlet ok = a >= b && c << 2;\nEOF`,
    ),
    ['tests/x.rs'],
  );
  assert.deepEqual(shellRedirectTargets('echo x > out.txt 2> err.log'), ['out.txt', 'err.log']);
  assert.deepEqual(shellRedirectTargets('a >> b &> c >| d'), ['b', 'c', 'd']);
  assert.deepEqual(shellRedirectTargets("echo '> nope' \"=> no\" '-> x'"), []);
  assert.deepEqual(shellRedirectTargets('x >= y; z -> q; a => b; p <> q'), []);
});

test('orcaMutationReason allows lifecycle, replies and read-only queries', () => {
  for (const command of [
    'orca orchestration send --type worker_done --outcome succeeded --subject done',
    'orca orchestration send --subject done --type=worker_done --outcome succeeded',
    "bash -c 'orca orchestration send --type worker_done --outcome succeeded --subject done'",
    'ORCA=/opt/orca/bin/orca; /opt/orca/bin/orca orchestration send --type worker_done --subject done',
    'orca orchestration reply --id msg-1 --body ok',
    'orca orchestration check --peek --json',
    'orca orchestration worker-list --json',
    'orca orchestration worker-show --dispatch ctx_x --json',
    'orca orchestration worker-read --dispatch ctx_x --json',
    'orca worktree list --json',
    'orca worktree ps --json',
    'orca repo list --json',
    'orca agent list --json',
    'orca terminal list --json',
    'orca status --json',
    'orca skills get orca-cli',
  ]) {
    assert.equal(orcaMutationReason(command), null, command);
  }
});

test('orcaMutationReason refuses direct mutations that bypass mpt', () => {
  for (const command of [
    'orca orchestration send --to dispatch:ctx_x --type question --subject x',
    'orca orchestration send --to dispatch:ctx_x --type status --subject x',
    'orca orchestration send --subject x',
    "bash -c 'orca orchestration send --type question --subject x'",
    'orca orchestration --type question send --subject x',
    'orca orchestration send --type worker_done --type question --subject x',
    'xargs orca orchestration send --type question --subject x',
    'orca --environment local orchestration send --type handoff --subject x',
    'orca orchestration worker-start --spec-file /tmp/x --worktree current --agent claude',
    'orca orchestration worker-stop --dispatch ctx_x',
    'orca orchestration worker-release --dispatch ctx_x',
    'orca orchestration worker-keep-open --dispatch ctx_x',
    'orca orchestration task-create --spec x',
    'orca orchestration task-update --task t --note x',
    'orca worktree create --repo id:r --name n',
    'orca worktree rm --worktree path:/tmp/wt',
    'orca worktree set --worktree active --workspace-status completed',
    'orca repo add --path /tmp/repo',
    'orca agent send abc hello',
    'orca terminal send --terminal term_x hello',
    'orca bot send --to bot:x hello',
    'ORCA_CLI_COMMAND=/opt/homebrew/bin/orca /opt/homebrew/bin/orca orchestration send --type question --subject x',
  ]) {
    assert.ok(orcaMutationReason(command), command);
  }
});

test('shellGuardText terminates on variable assignment with command substitution', () => {
  // `f=$(...)` used to leave firstWord unset and stall at `(` forever, hanging
  // every PreToolUse hook. It must terminate and still keep nested commands.
  const out = shellGuardText('f=$(ls -t .workflow/runtime/ops/* | head -1); echo "$f"');
  assert.match(out, /ls -t/);
  assert.match(out, /head -1/);
  assert.ok(gitMutationReason('f=$(git commit -m x)'), 'nested git mutation still detected');
  assert.ok(opsMutationReason('x=$(systemctl restart foo)'), 'nested ops mutation still detected');
  assert.equal(shellGuardText('echo $(date)'), 'echo $(date)');
});
