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
