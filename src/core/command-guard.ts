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

/** Join shell line continuations before scanning; the shell runs them as one
 *  command, so `git \` + newline + `commit` must be seen as `git commit`. */
export function normalizeGuardText(command: string): string {
  return command.replace(/\\\r?\n/g, ' ');
}

/** A remote shell command that also contains a mutation verb is refused. */
export function opsMutationReason(command: string): OpsMutationMatch | null {
  const cmd = shellGuardText(command).trim();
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

/* ------------------------------- Orca CLI ------------------------------- */

const ORCA_BINARIES = new Set(['orca', 'orca-ide', 'orca-dev']);
/** Flags that consume the following token. Used to find the real verb. */
const ORCA_VALUE_FLAGS = new Set([
  '--environment',
  '--pairing-code',
  '--on',
  '--on-client',
  '--run',
  '--from',
  '--retry-request',
  '--type',
  '-t',
  '--to',
  '--subject',
  '--body',
  '--body-file',
  '--payload',
  '--priority',
  '--thread-id',
  '--task-id',
  '--dispatch-id',
  '--outcome',
  '--phase',
  '--for',
  '--item',
  '--file',
  '--chat',
  '--task',
  '--task-title',
  '--deps',
  '--parent',
  '--worktree',
  '--name',
  '--repo',
  '--base-branch',
  '--display-name',
  '--comment',
  '--setup',
  '--agent',
  '--model',
  '--effort',
  '--terminal',
  '--retry-of',
  '--timeout-ms',
]);
/** Mutating verbs that must go through the mpt tools, never agent Bash. */
const ORCA_MUTATING_VERBS: Record<string, string[]> = {
  orchestration: [
    'worker-start',
    'worker-stop',
    'worker-release',
    'worker-keep-open',
    'task-create',
    'task-update',
    'dispatch',
  ],
  worktree: [
    'create',
    'rm',
    'remove',
    'set',
    'activate',
    'lock',
    'unlock',
    'move',
    'prune',
    'repair',
  ],
  repo: ['add', 'remove', 'rm'],
};

function cleanToken(token: string): string {
  return token.replace(/^['"]|['"]$/g, '');
}

function isOrcaBinary(token: string): boolean {
  const t = cleanToken(token);
  // `ORCA_CLI_COMMAND=/path/orca` is an assignment, not the executable.
  if (!t || t.includes('=')) return false;
  const base = t.split('/').pop() || t;
  return ORCA_BINARIES.has(base);
}

/** First non-flag token after `start`, skipping flags and their values. */
function nextOrcaVerb(tokens: string[], start: number): { verb: string; index: number } | null {
  let i = start;
  while (i < tokens.length) {
    const t = cleanToken(tokens[i]);
    if (!t) {
      i++;
      continue;
    }
    if (t.startsWith('-')) {
      i += ORCA_VALUE_FLAGS.has(t) ? 2 : 1;
      continue;
    }
    return { verb: t, index: i };
  }
  return null;
}

/** All `--type` values must be worker_done; an absent type defaults to status. */
function isWorkerDone(tokens: string[]): boolean {
  let seen = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = cleanToken(tokens[i]);
    if (t === '--type' || t === '-t') {
      seen = true;
      if (cleanToken(tokens[i + 1] || '') !== 'worker_done') return false;
    } else if (t.startsWith('--type=')) {
      seen = true;
      if (t.slice('--type='.length) !== 'worker_done') return false;
    }
  }
  return seen;
}

/**
 * Agents may only use the mpt tools for Orca mutations. Direct CLI is limited
 * to lifecycle `worker_done`, replies/reads and read-only queries; otherwise
 * the strict main -> plan -> todo ladder and the approval queue are bypassed.
 */
export function orcaMutationReason(command: string): string | null {
  const cmd = shellGuardText(command).trim();
  if (!cmd) return null;
  // A shell wrapper hides the real argv; inspect the payload too.
  const shell = /\b(?:ba|z|da|k)?sh\s+-[a-z]*c\s+(['"])([\s\S]*?)\1/.exec(cmd);
  if (shell) {
    const nested = orcaMutationReason(shell[2]);
    if (nested) return nested;
  }
  if (/\b(?:eval|xargs)\b[\s\S]*\borca\b/i.test(cmd)) return 'orca via eval/xargs';
  const tokens = cmd.match(/(?:[^\s"'`;&|()]+|"[^"]*"|'[^']*')/g) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    if (!isOrcaBinary(tokens[i])) continue;
    const top = nextOrcaVerb(tokens, i + 1);
    if (!top) return null;
    if (top.verb === 'orchestration') {
      const sub = nextOrcaVerb(tokens, top.index + 1);
      if (!sub) return null;
      if (sub.verb === 'send') {
        return isWorkerDone(tokens)
          ? null
          : 'orca orchestration send（仅允许 --type worker_done；其它消息走 mpt send_message）';
      }
      if (ORCA_MUTATING_VERBS.orchestration.includes(sub.verb)) {
        return `orca orchestration ${sub.verb}`;
      }
      // reply / check / worker-show / worker-list / worker-read / task-show …
      return null;
    }
    const blocked = ORCA_MUTATING_VERBS[top.verb];
    if (blocked) {
      const sub = nextOrcaVerb(tokens, top.index + 1);
      if (!sub) return null;
      if (blocked.includes(sub.verb)) return `orca ${top.verb} ${sub.verb}`;
      return null;
    }
    if (
      top.verb === 'agent' ||
      top.verb === 'terminal' ||
      top.verb === 'bot' ||
      top.verb === 'chat'
    ) {
      const sub = nextOrcaVerb(tokens, top.index + 1);
      if (sub?.verb === 'send') return `orca ${top.verb} send`;
      return null;
    }
    return null;
  }
  return null;
}

const STRIP_LITERALS = new Set([
  'awk',
  'biome',
  'cargo',
  'cat',
  'comm',
  'curl',
  'cut',
  'df',
  'diff',
  'du',
  'echo',
  'egrep',
  'eslint',
  'fgrep',
  'file',
  'find',
  'git',
  'go',
  'grep',
  'head',
  'jest',
  'jq',
  'ls',
  'make',
  'mocha',
  'npm',
  'npx',
  'pip',
  'pip3',
  'pnpm',
  'prettier',
  'printf',
  'pytest',
  'rg',
  'rustc',
  'sed',
  'sort',
  'stat',
  'tail',
  'tee',
  'tr',
  'tsc',
  'uniq',
  'uv',
  'vitest',
  'wc',
  'wget',
  'yarn',
  'yq',
]);

function commandWord(token: string): string {
  return (
    token
      .replace(/^['"]|['"]$/g, '')
      .split('/')
      .pop() || ''
  ).toLowerCase();
}

function firstWordOf(segment: string): string | null {
  const tokens = segment.match(/(?:[^\s"'`;&|()]+|"[^"]*"|'[^']*')/g) ?? [];
  for (const raw of tokens) {
    const t = raw.replace(/^['"]|['"]$/g, '');
    if (!t) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) continue;
    return commandWord(t);
  }
  return null;
}

export function orcaMutationMessage(reason: string): string {
  return (
    `[workflow] 检测到 direct Orca 变更（${reason}）。` +
    'agent 只能通过 mpt 工具操作：send_message、agent_spawn/agent_stop、lane_merge/lane_release；' +
    'Orca CLI 仅允许 worker_done、reply/check 和只读查询。' +
    '如需例外：先调用 orca_request(command=..., reason=...) 申请，main/user 批准后可在 30 分钟内执行该命令。'
  );
}

/**
 * Text that the mutation guards should scan. Quoted arguments and heredoc
 * bodies are data for local commands such as echo/grep/cat/git; keeping them
 * would make a test file that merely mentions `git commit` or `systemctl`
 * look like a mutation. Shells, remote exec and interpreters keep their
 * literals, and anything piped into one is left untouched.
 */
export function shellGuardText(command: string): string {
  const cmd = normalizeGuardText(command);
  if (
    /(?:\||&&|\|\|)\s*(?:bash|sh|zsh|dash|ksh|fish|python|python3|node|perl|ruby|php)\b/i.test(cmd)
  ) {
    return cmd;
  }
  let out = '';
  let i = 0;
  let firstWord: string | null = null;
  let segStart = 0;
  const reset = (at: number) => {
    firstWord = null;
    segStart = at;
  };
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < cmd.length) {
        if (c === '"' && cmd[j] === '\\') {
          j += 2;
          continue;
        }
        if (cmd[j] === c) {
          j++;
          break;
        }
        j++;
      }
      const raw = cmd.slice(i, j);
      out += firstWord && STRIP_LITERALS.has(firstWord) ? ' '.repeat(raw.length) : raw;
      i = j;
      continue;
    }
    if (c === '#' && (i === 0 || /\s/.test(cmd[i - 1]))) {
      let j = cmd.indexOf('\n', i);
      if (j < 0) j = cmd.length;
      out += ' '.repeat(j - i);
      i = j;
      continue;
    }
    if (c === '<' && cmd[i + 1] === '<') {
      const fw = firstWord || firstWordOf(cmd.slice(segStart, i));
      let j = i + 2;
      let stripTabs = false;
      if (cmd[j] === '-') {
        stripTabs = true;
        j++;
      }
      while (j < cmd.length && (cmd[j] === ' ' || cmd[j] === '\t')) j++;
      let q: "'" | '"' | null = null;
      if (cmd[j] === "'" || cmd[j] === '"') {
        q = cmd[j] as "'" | '"';
        j++;
      }
      const start = j;
      while (j < cmd.length && /[A-Za-z0-9_]/.test(cmd[j])) j++;
      const delim = cmd.slice(start, j);
      if (q && cmd[j] === q) j++;
      if (!delim || !/^[A-Za-z_]/.test(delim)) {
        out += cmd.slice(i, i + 2);
        i += 2;
        continue;
      }
      let headerEnd = cmd.indexOf('\n', j);
      if (headerEnd < 0) headerEnd = cmd.length;
      out += cmd.slice(i, headerEnd);
      let terminatorEnd = headerEnd;
      let k = headerEnd < cmd.length ? headerEnd + 1 : cmd.length;
      while (k <= cmd.length) {
        const end = cmd.indexOf('\n', k);
        const lineEnd = end < 0 ? cmd.length : end;
        let line = cmd.slice(k, lineEnd);
        if (stripTabs) line = line.replace(/^\t+/, '');
        if (line.trimEnd() === delim) {
          terminatorEnd = lineEnd;
          break;
        }
        if (end < 0) {
          terminatorEnd = cmd.length;
          break;
        }
        k = end + 1;
      }
      if (fw && STRIP_LITERALS.has(fw)) {
        // Keep line separators so the rest of the command still tokenizes.
        out += '\n';
      } else {
        out += cmd.slice(headerEnd, terminatorEnd);
      }
      i = terminatorEnd;
      if (i < cmd.length && cmd[i] === '\n') i++;
      reset(i);
      continue;
    }
    if (c === ';' || c === '\n') {
      out += c;
      i++;
      reset(i);
      continue;
    }
    if (c === '&' && cmd[i + 1] === '&') {
      out += '&&';
      i += 2;
      reset(i);
      continue;
    }
    if (c === '|' && cmd[i + 1] === '|') {
      out += '||';
      i += 2;
      reset(i);
      continue;
    }
    if (c === '|' || c === '&') {
      out += c;
      i++;
      reset(i);
      continue;
    }
    if (/\s/.test(c)) {
      out += c;
      i++;
      continue;
    }
    if (!firstWord) {
      let j = i;
      while (j < cmd.length && !/[\s;&|<>()]/.test(cmd[j])) j++;
      if (j === i) {
        // A separator such as `(` / `)` before any command word (for example
        // `f=$(ls ...)`): consume it or the loop spins forever at the same
        // index, hanging every PreToolUse hook on that command.
        out += c;
        i++;
        continue;
      }
      const token = cmd.slice(i, j);
      if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) firstWord = commandWord(token);
      out += token;
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * Best-effort shell redirect targets. Quoted strings and heredoc bodies are
 * data, not redirections: a Rust `-> Runtime`, `=>`, `>=` or `>` inside a test
 * file must not be mistaken for a write. Handles `>`, `>>`, `N>`, `&>`, `>|`.
 */
export function shellRedirectTargets(command: string): string[] {
  const cmd = normalizeGuardText(command);
  const out: string[] = [];
  let i = 0;
  let quote: "'" | '"' | null = null;
  while (i < cmd.length) {
    const c = cmd[i];
    if (quote) {
      if (c === '\\' && quote === '"') {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      i++;
      continue;
    }
    if (c === '<' && cmd[i + 1] === '<') {
      let j = i + 2;
      let stripTabs = false;
      if (cmd[j] === '-') {
        stripTabs = true;
        j++;
      }
      while (j < cmd.length && (cmd[j] === ' ' || cmd[j] === '\t')) j++;
      let q: "'" | '"' | null = null;
      if (cmd[j] === "'" || cmd[j] === '"') {
        q = cmd[j] as "'" | '"';
        j++;
      }
      const start = j;
      while (j < cmd.length && /[A-Za-z0-9_]/.test(cmd[j])) j++;
      const delim = cmd.slice(start, j);
      if (q && cmd[j] === q) j++;
      // A numeric/shift operator is not a heredoc; only word delimiters are.
      if (!delim || !/^[A-Za-z_]/.test(delim)) {
        i += 2;
        continue;
      }
      while (j < cmd.length && cmd[j] !== '\n') j++;
      if (j < cmd.length) j++;
      while (j <= cmd.length) {
        const end = cmd.indexOf('\n', j);
        const lineEnd = end < 0 ? cmd.length : end;
        let line = cmd.slice(j, lineEnd);
        if (stripTabs) line = line.replace(/^\t+/, '');
        if (line.trimEnd() === delim) {
          j = lineEnd;
          break;
        }
        if (end < 0) {
          j = cmd.length;
          break;
        }
        j = end + 1;
      }
      i = j;
      continue;
    }
    if (c === '>') {
      let j = i + 1;
      if (cmd[j] === '>') j++;
      if (cmd[j] === '&' || cmd[j] === '(') {
        i = j + 1;
        continue;
      }
      if (cmd[j] === '|') j++;
      const prev = cmd[i - 1] ?? '';
      // `->`, `=>`, `<>`, `>=`, `~>` are code/operators, not redirects.
      if (
        prev === '-' ||
        prev === '=' ||
        prev === '<' ||
        prev === '>' ||
        prev === '~' ||
        cmd[j] === '='
      ) {
        i = j;
        continue;
      }
      while (j < cmd.length && (cmd[j] === ' ' || cmd[j] === '\t')) j++;
      let target = '';
      const tq = cmd[j] === "'" || cmd[j] === '"' ? cmd[j] : null;
      if (tq) j++;
      while (j < cmd.length) {
        const ch = cmd[j];
        if (tq) {
          if (ch === tq) {
            j++;
            break;
          }
        } else if (/[\s;|&<>]/.test(ch)) {
          break;
        }
        target += ch;
        j++;
      }
      if (target && !target.startsWith('&')) out.push(target);
      i = j;
      continue;
    }
    i++;
  }
  return out;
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
 * Subcommands that are read-only in some forms and mutating in others. The
 * evidence shim applies the same classification; this string guard must not
 * reject diagnostics such as `git branch --list` or `git config --get`.
 */
const GIT_READ_ONLY_FLAGS: Record<string, string[]> = {
  branch: [
    '--list',
    '--show-current',
    '-a',
    '-r',
    '-v',
    '-vv',
    '--format',
    '--contains',
    '--merged',
    '--no-merged',
    '--points-at',
    '--column',
  ],
  worktree: ['list'],
  config: ['--get', '--get-all', '--get-regexp', '--list', '-l', '--show-origin', '--show-scope'],
  remote: ['-v', '--verbose', 'show', 'get-url'],
  submodule: ['status', 'summary'],
  tag: [
    '--list',
    '-l',
    '--contains',
    '--points-at',
    '--merged',
    '--no-merged',
    '--format',
    '--sort',
  ],
  stash: ['list', 'show'],
  fetch: [],
};

const GIT_MUTATING_FLAGS: Record<string, string[]> = {
  branch: [
    '-d',
    '-D',
    '-m',
    '-M',
    '-c',
    '-C',
    '-f',
    '--delete',
    '--move',
    '--copy',
    '--force',
    '--create',
    '-u',
    '--set-upstream-to',
    '--unset-upstream',
    '--edit-description',
    '--track',
    '--no-track',
  ],
  worktree: ['add', 'remove', 'move', 'prune', 'repair', 'lock', 'unlock'],
  config: [
    '--unset',
    '--unset-all',
    '--add',
    '--replace-all',
    '--rename-section',
    '--remove-section',
    '--edit',
  ],
  remote: [
    'add',
    'rename',
    'remove',
    'rm',
    'set-url',
    'prune',
    'update',
    'set-head',
    'set-branches',
  ],
  submodule: ['add', 'update', 'init', 'deinit', 'set-url', 'sync', 'absorbgitdirs', 'foreach'],
  tag: [
    '-d',
    '--delete',
    '-a',
    '--annotate',
    '-f',
    '--force',
    '-s',
    '--sign',
    '-u',
    '--local-user',
    '-m',
    '--message',
    '-F',
    '--file',
    '-e',
    '--edit',
  ],
  stash: ['push', 'save', 'pop', 'apply', 'drop', 'clear', 'create', 'store', 'branch'],
  fetch: [],
};

function gitFlagMatches(token: string, flag: string): boolean {
  return token === flag || (flag.startsWith('--') && token.startsWith(`${flag}=`));
}

/**
 * True when `git <sub> <rest>` is a read-only form. Bare `status`-like
 * subcommands are allowed; `git stash` alone is a push, so it is not.
 */
function gitSubReadOnly(sub: string, rest: string[]): boolean {
  const readOnly = GIT_READ_ONLY_FLAGS[sub];
  if (!readOnly) return false;
  if (sub === 'fetch') return true;
  const mutating = GIT_MUTATING_FLAGS[sub] ?? [];
  if (rest.some((t) => mutating.some((f) => gitFlagMatches(t, f)))) return false;
  if (rest.length === 0) return sub !== 'stash';
  if (rest.some((t) => readOnly.some((f) => gitFlagMatches(t, f)))) return true;
  if (sub === 'config') {
    // `git config key` is a read; `git config key value` writes.
    return rest.filter((t) => !t.startsWith('-')).length <= 1;
  }
  return false;
}

/**
 * Detect a mutating `git` subcommand in an evidence command. Read-only
 * subcommands (status/diff/log/show/rev-parse/ls-files/grep) stay allowed,
 * as do the read-only forms of branch/config/remote/worktree/tag/stash/
 * submodule/fetch. The pre-commit `WF_EVIDENCE_RUN` marker is the backstop
 * for shell wrappers.
 */
export function gitMutationReason(command: string): string | null {
  command = shellGuardText(command);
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
      if (GIT_MUTATING.has(tok)) {
        if (gitSubReadOnly(tok, tokens.slice(j + 1))) break;
        return `git ${tok}`;
      }
      break;
    }
  }
  return null;
}
