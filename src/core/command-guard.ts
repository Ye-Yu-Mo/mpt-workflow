/**
 * Heuristic guard for commands that change remote/production state.
 * `evidence_run` and agent Bash must not become a shadow deploy channel.
 * Read-only diagnostics (status/ps/df/curl health) stay allowed.
 */
export interface OpsMutationMatch {
  reason: string;
}

const MUTATION_RULES: [RegExp, string][] = [
  [/\b(?:scp|rsync|sftp)\b/i, 'scp/rsync/sftp'],
  [
    /\bsystemctl\s+(?:start|stop|restart|reload|enable|disable|mask|unmask|kill)\b/i,
    'systemctl 变更',
  ],
  [
    /\bdocker\s+(?:compose\s+)?(?:up|down|start|stop|restart|rm|run|exec|kill|build|push|pull)\b/i,
    'docker 变更',
  ],
  [/\bkubectl\s+(?:apply|delete|rollout|scale|exec|cp|drain|cordon|uncordon)\b/i, 'kubectl 变更'],
  [/\bcrontab\b(?!\s+-l\b)/i, 'crontab 变更'],
  [/\b(?:kill|killall|pkill)\b/i, 'kill 进程'],
  [/\b(?:chown|chmod|chgrp)\b/i, '权限/属主变更'],
  [/\b(?:apply|deploy|rollback|restart|stop|start)_[^\s;|&]*\.(?:sh|py|js|ts)\b/i, '部署/变更脚本'],
  [
    /\b(?:bash|sh|zsh)\s+[^\s;|&]*(?:deploy|apply|rollback|restart|stop|start)[^\s;|&]*/i,
    '部署/变更脚本',
  ],
  [/\bcurl\b[^\n]*\s-X\s*(?:POST|PUT|PATCH|DELETE)\b/i, 'HTTP 写请求'],
  [/\bgit\s+push\b/i, 'git push'],
];

/** A remote shell command that also contains a mutation verb is refused. */
export function opsMutationReason(command: string): OpsMutationMatch | null {
  const cmd = command.trim();
  if (!cmd) return null;
  for (const [re, reason] of MUTATION_RULES) {
    if (re.test(cmd)) return { reason };
  }
  return null;
}

export function opsMutationMessage(reason: string): string {
  return (
    `[workflow] 检测到运维变更命令（${reason}）。` +
    'evidence_run/Bash 只用于测试、构建和只读检查；部署/重启/回滚请走 ops_request → 用户批准 → ops_apply，事故用 incident_open。'
  );
}

const GIT_MUTATING = new Set([
  'add',
  'am',
  'apply',
  'branch',
  'checkout',
  'cherry-pick',
  'clean',
  'commit',
  'config',
  'fetch',
  'merge',
  'mv',
  'pull',
  'push',
  'rebase',
  'remote',
  'reset',
  'restore',
  'revert',
  'rm',
  'stash',
  'submodule',
  'switch',
  'tag',
  'update-ref',
  'worktree',
]);
const GIT_OPTS_WITH_VALUE = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--super-prefix',
]);

/**
 * Detect a mutating `git` subcommand in an evidence command. Read-only
 * subcommands (status/diff/log/show/rev-parse/ls-files/grep) stay allowed.
 * The pre-commit `WF_EVIDENCE_RUN` marker is the backstop for shell wrappers.
 */
export function gitMutationReason(command: string): string | null {
  if (/\b--no-verify\b/i.test(command) || /\bcore\.hooksPath\b/i.test(command)) {
    return 'git --no-verify/core.hooksPath';
  }
  if (/\benv\s+(?:-i\b|-u\b)/i.test(command)) return 'env -i/-u';
  if (
    /\bgit\b[\s\S]*\s-c\s+alias\.[A-Za-z0-9_-]+\s*=\s*(?:commit|merge|rebase|cherry-pick|revert|reset|checkout|switch|push|add|stash|tag|update-ref)\b/i.test(
      command,
    )
  ) {
    return 'git alias mutation';
  }
  // Inspect a shell wrapper payload (`bash -c '...'`) too.
  const shell = /\b(?:ba|z|da|k)?sh\s+-[a-z]*c\s+(['"])([\s\S]*?)\1/.exec(command);
  if (shell) {
    const nested = gitMutationReason(shell[2]);
    if (nested) return nested;
  }
  if (/\b(?:eval|xargs)\b[\s\S]*\bgit\b/i.test(command)) return 'git via eval/xargs';
  const tokens = command.match(/(?:[^\s"'`;&|()]+|"[^"]*"|'[^']*')/g) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== 'git' && !tokens[i].endsWith('/git')) continue;
    let j = i + 1;
    while (j < tokens.length) {
      const tok = tokens[j];
      if (tok.startsWith('-')) {
        j += GIT_OPTS_WITH_VALUE.has(tok) ? 2 : 1;
        continue;
      }
      if (GIT_MUTATING.has(tok)) return `git ${tok}`;
      break;
    }
  }
  return null;
}
