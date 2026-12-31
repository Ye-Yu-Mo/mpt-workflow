import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkAcl } from './acl.js';
import {
  normalizeGuardText,
  opsMutationMessage,
  opsMutationReason,
  orcaMutationMessage,
  orcaMutationReason,
  shellGuardText,
  shellRedirectTargets,
} from './command-guard.js';
import { findRootDetailed, ROOT_REPO_ID } from './config.js';
import { parseTodo, validatePlanText, validateTodoText } from './docs.js';
import { botHomeForMailbox, domainByToken } from './domains.js';
import { exists, realPath, within } from './fsutil.js';
import { gitInfo, stagedFiles, stagedTreeOid } from './git.js';
import { matchGlob } from './glob.js';
import { isMarkdownPath } from './markdown-allow.js';
import { QUESTION_STATUS_HELP } from './questions.js';
import { type RoleLease, readRoleLease, sessionLabel } from './session.js';
import { readApproval } from './state.js';
import { isRole, type Role } from './types.js';
import { isWorkflowManaged, sortMilestonesForWork, Workflow } from './workflow.js';

export { type RoleLease, readRoleLease, setRoleLease } from './session.js';

/** CLI subcommands only the user may run (agents are refused in Bash). */
const USER_ONLY_CLI = new Set([
  'approve',
  'approvals',
  'commit',
  'init',
  'migrate',
  'ops-approve',
  'ops-run',
  'ops-cancel',
  'markdown-approve',
  'markdown-cancel',
  'orca-approve',
  'orca-cancel',
  'housekeeping',
  'incident-open',
  'incident-close',
  'incident-abort',
]);

export interface HookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}

export function readHookInput(): HookInput {
  const raw = fs.readFileSync(0, 'utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as HookInput;
  } catch (e) {
    throw new Error(`hook input 不是合法 JSON: ${(e as Error).message}`);
  }
}

/* ------------------------------ role lease ------------------------------ */

function warnLegacyLease(lease: RoleLease | null): void {
  if (lease?.source !== 'legacy') return;
  process.stderr.write(
    '[workflow] 正在使用旧的全局 runtime/role.json（迁移兼容）；' +
      '请在会话内 bootstrap 重新声明角色，之后可删除该文件。\n',
  );
}

/** Resolve a path to a canonical repo or a registered lane worktree. */
function refForPath(wf: Workflow, abs: string): { id: string; abs: string } | null {
  return wf.repoForPathLane(abs)?.ref ?? wf.repoForPath(abs);
}

/** Infer which repo owns `abs`, falling back to the lease's repo. */
function repoFor(
  wf: Workflow,
  abs: string,
  lease: RoleLease | null,
): { id: string; abs: string } | null {
  const owned = refForPath(wf, abs);
  if (owned) return owned;
  if (lease?.repo) {
    const bound = leaseBoundRepo(wf, lease);
    if (bound) return bound;
    const canonical = wf.repoRefs().find((r) => r.id === lease.repo);
    if (canonical) return canonical;
  }
  const first = wf.cfg.repos[0];
  return first ? (wf.repoRefs().find((r) => r.id === first.id) ?? null) : null;
}

function leaseBoundRepo(wf: Workflow, lease: RoleLease): { id: string; abs: string } | null {
  if (
    lease.role !== 'plan' &&
    lease.role !== 'todo' &&
    lease.role !== 'ops' &&
    lease.role !== 'test'
  ) {
    return null;
  }
  if (!lease.repo) return null;
  const canonical = wf.repoRefs().find((r) => r.id === lease.repo) ?? null;
  if (!canonical) return null;
  if (lease.lane) {
    const lane = wf.laneFor(lease.repo, lease.lane);
    if (lane) return { id: lease.repo, abs: lane.worktree_abs };
    if (lease.worktree) return { id: lease.repo, abs: lease.worktree };
  }
  return canonical;
}

function leaseDomain(wf: Workflow, lease: RoleLease | null) {
  if (!lease || lease.role !== 'main' || !lease.domain) return null;
  return domainByToken(wf.cfg.orca, lease.domain);
}

function leaseAclOptions(
  wf: Workflow,
  lease: RoleLease | null,
  docLayout: ReturnType<Workflow['docLayout']>,
): {
  docLayout: ReturnType<Workflow['docLayout']>;
  mainRepos?: string[];
  botHome?: string;
} {
  if (!lease || lease.role !== 'main' || !lease.domain) return { docLayout };
  const dom = leaseDomain(wf, lease);
  if (!dom) return { docLayout, mainRepos: [] };
  const botHome = lease.botHome || botHomeForMailbox(lease.mailbox);
  return { docLayout, mainRepos: dom.repos, botHome };
}

function leaseError(wf: Workflow, lease: RoleLease): string | null {
  if (!isRole(lease.role)) return `无效角色 ${String(lease.role)}；允许 main/plan/todo/ops/user`;
  if (lease.role === 'main' && lease.domain && !leaseDomain(wf, lease)) {
    return `未知域 main ${lease.domain}；请在 program.yaml orca.domains 中配置`;
  }
  if (
    lease.role === 'plan' ||
    lease.role === 'todo' ||
    lease.role === 'ops' ||
    lease.role === 'test'
  ) {
    if (!lease.repo) return `角色 ${lease.role} 没有绑定仓库（WF_REPO）`;
    if (!wf.repoRefs().some((r) => r.id === lease.repo)) {
      return `角色 ${lease.role} 绑定的仓库 ${lease.repo} 不存在`;
    }
    if (lease.lane) {
      const lane = wf.laneFor(lease.repo, lease.lane);
      // Ops parallel runs use the milestone as an actor identity, not
      // necessarily a git worktree lane; fall back to the canonical repo.
      if (!lane && !lease.worktree && lease.role !== 'ops') {
        return `角色 ${lease.role} 绑定的 lane ${lease.lane} 不存在`;
      }
      const worktree = lane?.worktree_abs ?? lease.worktree;
      if (worktree && !exists(worktree)) {
        return `角色 ${lease.role} 的 lane worktree 不存在: ${worktree}`;
      }
    }
  }
  return null;
}

function planOrTodoPath(wf: Workflow, abs: string): 'plan' | 'todo' | null {
  const owned = refForPath(wf, abs);
  if (!owned) return null;
  const rel = path.relative(owned.abs, abs).split(path.sep).join('/');
  return wf.docPaths(owned.id).classify(rel);
}

/** Content the tool is about to write, for pre-write format validation. */
function proposedContent(abs: string, tool: string, ti: Record<string, unknown>): string | null {
  if (tool === 'Write') return typeof ti.content === 'string' ? ti.content : null;
  if (tool !== 'Edit' && tool !== 'MultiEdit') return null;
  let current: string;
  try {
    current = fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
  const apply = (text: string, oldStr: string, newStr: string, all: boolean): string | null => {
    if (!oldStr || !text.includes(oldStr)) return null;
    return all ? text.split(oldStr).join(newStr) : text.replace(oldStr, newStr);
  };
  if (tool === 'Edit') {
    return apply(
      current,
      String(ti.old_string ?? ''),
      String(ti.new_string ?? ''),
      Boolean(ti.replace_all),
    );
  }
  const edits = Array.isArray(ti.edits) ? (ti.edits as Record<string, unknown>[]) : [];
  let next = current;
  for (const edit of edits) {
    const applied = apply(
      next,
      String(edit.old_string ?? ''),
      String(edit.new_string ?? ''),
      Boolean(edit.replace_all),
    );
    if (applied === null) return null;
    next = applied;
  }
  return next;
}

export function runPretool(): number {
  try {
    return runPretoolInner();
  } catch (e) {
    process.stderr.write(
      `[workflow] hook 出错，按 fail-closed 拒绝本次调用：${(e as Error).message}\n`,
    );
    return 2;
  }
}

function runPretoolInner(): number {
  const input = readHookInput();
  const cwd = input.cwd || process.cwd();
  const discovery = findRootDetailed(cwd);
  if (discovery.error) {
    process.stderr.write(`[workflow] ${discovery.error}；按 fail-closed 拒绝本次调用\n`);
    return 2;
  }
  const wf = Workflow.discover(cwd);
  if (!wf) {
    // A config file exists but cannot be parsed: fail closed instead of
    // silently disabling the ACL.
    if (discovery.root) {
      process.stderr.write('[workflow] program.yaml 无法解析；按 fail-closed 拒绝本次调用\n');
      return 2;
    }
    return 0; // workflow not active here
  }

  const lease = readRoleLease(wf.root, input.session_id);
  warnLegacyLease(lease);
  if (!lease) {
    // No role declared: no workflow-specific restrictions (same as user).
    return 0;
  }
  const bad = leaseError(wf, lease);
  if (bad) {
    process.stderr.write(`[workflow] 拒绝执行：${bad}\n`);
    return 2;
  }

  const repos = wf.pathRefs();
  const bound = leaseBoundRepo(wf, lease);
  const tool = input.tool_name || '';
  const ti = input.tool_input || {};

  if (['Edit', 'Write', 'NotebookEdit', 'MultiEdit', 'Bash'].includes(tool)) {
    const blocked = blockingQuestionError(wf, lease);
    if (blocked) {
      process.stderr.write(blocked);
      return 2;
    }
  }

  if (tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit' || tool === 'MultiEdit') {
    const file = String(ti.file_path || ti.notebook_path || '');
    if (!file) return 0;
    const abs = path.isAbsolute(file) ? file : path.resolve(cwd, file);
    const ownedRef = bound ?? repoFor(wf, abs, lease);
    const repoId = ownedRef?.id ?? '';
    const repoAbs = ownedRef?.abs ?? path.join(wf.root, '.no-such-repo');
    const d = checkAcl(
      lease.role,
      abs,
      wf.root,
      repoId,
      repoAbs,
      repos,
      wf.mainMarkdownAllow(),
      leaseAclOptions(wf, lease, wf.docLayout(repoId)),
    );
    const grantAbs = realPath(abs);
    const owned = refForPath(wf, abs);
    const ownedReal = owned ? realPath(owned.abs) : '';
    const rel =
      owned && within(ownedReal, grantAbs)
        ? path.relative(ownedReal, grantAbs).split(path.sep).join('/')
        : '';
    let hardLinked = false;
    try {
      hardLinked = fs.lstatSync(grantAbs).nlink > 1;
    } catch {
      /* new file */
    }
    const markdownGrant =
      lease.role === 'main' &&
      !lease.domain &&
      owned !== null &&
      isMarkdownPath(rel) &&
      !hardLinked &&
      wf.markdownWriteAllowed(owned.id, rel).allowed;
    if (!d.allowed && !markdownGrant) {
      process.stderr.write(
        `[workflow] 拒绝写入：${d.reason}\n` +
          `角色 ${lease.role}` +
          (lease.repo ? `（绑定 ${lease.repo}）` : '') +
          `\n如果这是必要的跨角色操作，请让用户执行，或向对应 agent 提问。\n` +
          (lease.role === 'main'
            ? 'Markdown 可加入白名单，或用 markdown_allow 申请一次性写审批。\n'
            : ''),
      );
      return 2;
    }
    const docKind = planOrTodoPath(wf, abs);
    if (docKind) {
      const content = proposedContent(abs, tool, ti);
      if (content !== null) {
        const errors =
          docKind === 'plan' ? validatePlanText(content, abs) : validateTodoText(content, abs);
        if (errors.length) {
          process.stderr.write(
            `[workflow] ${docKind === 'plan' ? 'PLAN.md' : 'TODO-Mn.md'} 格式不符合要求：\n` +
              errors.map((e) => `- ${e}`).join('\n') +
              '\n修正后用 Write/Edit 重试。\n',
          );
          return 2;
        }
        if (docKind === 'todo' && lease.role === 'ops') {
          const old = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
          const accepted = /状态[：:]\s*[^\n]*已验收|status:\s*['"]?accepted/i;
          if (accepted.test(content) && !accepted.test(old)) {
            process.stderr.write(
              '[workflow] ops 不能自行把 TODO 改成已验收；验收必须由 plan/main 调用 milestone_accept。\n',
            );
            return 2;
          }
        }
      }
    }
    return 0;
  }

  if (tool === 'Bash') {
    const cmd = String(ti.command || '');
    const err = guardBash(wf, cmd, lease, cwd, repos);
    if (err) {
      process.stderr.write(err);
      return 2;
    }
  }
  return 0;
}

/**
 * Best-effort detection of `git commit` / `git push`, including global options
 * such as `-C`, `-c` and `--git-dir`. Aliases are not resolved.
 */
function gitMutation(cmd: string): 'commit' | 'push' | null {
  const tokens = cmd.match(/(?:[^\s"'`;&|()]+|"[^"]*"|'[^']*')/g) ?? [];
  const takesValue = new Set([
    '-C',
    '-c',
    '--git-dir',
    '--work-tree',
    '--namespace',
    '--config-env',
    '--super-prefix',
  ]);
  let hasCommit = false;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== 'git' && !tokens[i].endsWith('/git')) continue;
    let j = i + 1;
    while (j < tokens.length) {
      const tok = tokens[j];
      if (tok.startsWith('-')) {
        j += takesValue.has(tok) ? 2 : 1;
        continue;
      }
      // `git commit ... && git push`: record commit but keep scanning so a
      // later push is seen (main may push, other agents must not).
      if (tok === 'push') return 'push';
      if (tok === 'commit') hasCommit = true;
      break;
    }
  }
  return hasCommit ? 'commit' : null;
}

/** Open blocking questions stop the implementer, for every mutating tool. */
function blockingQuestionError(wf: Workflow, lease: RoleLease): string | null {
  if (lease.role !== 'todo' && lease.role !== 'test' && lease.role !== 'ops') {
    return null;
  }
  const target = lease.role === 'todo' || lease.role === 'test' ? 'plan' : 'main';
  const blocking = wf
    .allQuestions()
    .filter(
      (q) =>
        q.blocking &&
        q.status === 'open' &&
        String(q.to).toLowerCase() === target &&
        (!q.repo || !lease.repo || q.repo === lease.repo) &&
        (!lease.lane || !q.lane || q.lane === lease.lane),
    );
  if (!blocking.length) return null;
  return (
    `[workflow] 有阻塞问题未回答，先停下: ${blocking.map((q) => q.id).join(', ')}\n` +
    '在 docs/agent-questions.md 等待回答；或让用户用 mpt-workflow status 查看。\n'
  );
}

function guardBash(
  wf: Workflow,
  rawCmd: string,
  lease: RoleLease,
  cwd: string,
  repos: { id: string; abs: string }[],
): string | null {
  // The shell joins `\` + newline; scan the joined form so both the git and
  // CLI guards cannot be split across lines. `shellGuardText` removes heredoc
  // data and quoted arguments of local data commands (echo/grep/cat/git) so a
  // test file that merely mentions `git commit` is not treated as a command.
  const raw = normalizeGuardText(rawCmd);
  const cmd = shellGuardText(rawCmd);
  let mutation = gitMutation(cmd);
  if (!mutation) {
    // `bash -c 'git commit ...'` hides the real command behind a shell wrapper.
    const shell = /\b(?:ba|z|da|k)?sh\s+-[a-z]*c\s+(['"])([\s\S]*?)\1/.exec(cmd);
    if (shell) mutation = gitMutation(shell[2]);
  }
  if (!mutation) {
    // `git -c alias.c=commit c` hides commit/push behind an alias.
    const alias = /\bgit\b[\s\S]*(?:^|\s)-c\s+alias\.[A-Za-z0-9_-]+\s*=\s*(commit|push)\b/.exec(
      cmd,
    );
    if (alias) mutation = alias[1] as 'commit' | 'push';
  }
  if (mutation && lease.role !== 'user' && lease.role !== 'main') {
    return mutation === 'push'
      ? '[workflow] push 只允许 main/user；其他 agent 只做本地 commit。\n'
      : '[workflow] 不要用 Bash 执行 git commit；请走 MCP commit 工具（需 main/user 批准）。\n';
  }
  if (lease.role !== 'user') {
    const mainPush = lease.role === 'main' && !lease.domain && mutation === 'push';
    const opsMut = opsMutationReason(rawCmd);
    if (opsMut && !mainPush) return `${opsMutationMessage(opsMut.reason)}\n`;
    if (lease.role !== 'main') {
      const orcaMut = orcaMutationReason(rawCmd);
      if (orcaMut && !wf.orcaExceptionAllowed(rawCmd).allowed) {
        return `${orcaMutationMessage(orcaMut)}\n`;
      }
    }
  }
  // Scan every token after the binary, not just the token next to it: global
  // flags (`--root DIR migrate`) must not smuggle a user-only command past the
  // guard.
  let cliOp = false;
  for (const re of [
    /\b(?:mpt-workflow|mpt|workflow-mcp)(?:@[^\s]+)?\b([^;&|\n]*)/g,
    /(?:^|[\s;&|])(?:[^\s;&|]*\/)?cli\.(?:js|ts)\b([^;&|\n]*)/g,
  ]) {
    for (const m of cmd.matchAll(re)) {
      const tokens = (m[1] || '').match(/(?:[^\s"'`]+|"[^"]*"|'[^']*')/g) ?? [];
      if (tokens.some((t) => USER_ONLY_CLI.has(t.replace(/^['"]|['"]$/g, '')))) {
        cliOp = true;
        break;
      }
    }
    if (cliOp) break;
  }
  const isGlobalMain = lease.role === 'main' && !lease.domain;
  if (lease.role !== 'user' && !isGlobalMain && cliOp) {
    return '[workflow] approve/commit/init/migrate/ops-* 是用户操作；agent 不能自己批准、提交、初始化或迁移工作区（域 main 也不可）。\n';
  }

  // Best-effort redirect target check. Quoted text and heredoc bodies are data.
  const bound = leaseBoundRepo(wf, lease);
  const redirects = shellRedirectTargets(raw);
  for (const target of redirects) {
    if (!target || target.startsWith('/dev/') || target.startsWith('&')) continue;
    const abs = path.isAbsolute(target) ? target : path.resolve(cwd, target);
    const ownedRef = bound ?? repoFor(wf, abs, lease);
    const repoId = ownedRef?.id ?? '';
    const repoAbs = ownedRef?.abs ?? path.join(wf.root, '.no-such-repo');
    const d = checkAcl(
      lease.role,
      abs,
      wf.root,
      repoId,
      repoAbs,
      repos,
      wf.mainMarkdownAllow(),
      leaseAclOptions(wf, lease, wf.docLayout(repoId)),
    );
    const grantTargetAbs = realPath(abs);
    const ownedTarget = refForPath(wf, abs);
    const ownedTargetReal = ownedTarget ? realPath(ownedTarget.abs) : '';
    const relTarget =
      ownedTarget && within(ownedTargetReal, grantTargetAbs)
        ? path.relative(ownedTargetReal, grantTargetAbs).split(path.sep).join('/')
        : '';
    let targetHardLinked = false;
    try {
      targetHardLinked = fs.lstatSync(grantTargetAbs).nlink > 1;
    } catch {
      /* new file */
    }
    const markdownGrant =
      lease.role === 'main' &&
      !lease.domain &&
      ownedTarget !== null &&
      isMarkdownPath(relTarget) &&
      !targetHardLinked &&
      wf.markdownWriteAllowed(ownedTarget.id, relTarget).allowed;
    if (!d.allowed && !markdownGrant) return `[workflow] 拒绝写入 ${target}：${d.reason}\n`;
    if (lease.role !== 'user' && lease.role !== 'main' && planOrTodoPath(wf, abs)) {
      return '[workflow] PLAN.md / TODO-Mn.md 必须用 Write/Edit 工具写入，以便校验格式。\n';
    }
  }
  return null;
}

/* ---------------------------- session-start ----------------------------- */

export function runSessionStart(): number {
  const cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const wf = Workflow.discover(cwd);
  if (!wf) return 0;
  let session: string | undefined;
  try {
    // SessionStart hooks receive session_id on stdin; a terminal invocation
    // has no JSON to read.
    if (!process.stdin.isTTY) session = readHookInput().session_id;
  } catch {
    /* no stdin: fall back to WF_SESSION / CLAUDE_CODE_SESSION_ID */
  }
  const lease = readRoleLease(wf.root, session);
  warnLegacyLease(lease);
  const st = wf.programStatus();

  const lines: string[] = [];
  lines.push('# workflow 状态（自动注入）');
  lines.push(
    `程序 ${st.program}` +
      ` · 当前会话: ${sessionLabel(lease)}` +
      (st.config.error
        ? ` · 配置解析失败: ${st.config.error}`
        : ` · 配置: ${st.config.version} @ ${st.config.mtime}`),
  );

  for (const r of st.repos) {
    const m = r.currentMilestone;
    const done = r.milestones.filter((x) => ['accepted', 'committed'].includes(x.status)).length;
    lines.push(
      `- ${r.id}: ${done}/${r.milestones.length} M 完成` +
        (m ? ` · 当前 ${m.id}「${m.title}」=${m.status}` : ' · 全部完成') +
        (r.git.dirty ? ' · 工作区有改动' : ''),
    );
  }

  if (st.blockingQuestions.length) {
    lines.push('');
    lines.push('## 阻塞问题');
    for (const q of st.blockingQuestions) {
      lines.push(`- ${q.id} ${q.from} → ${q.to}: ${q.context.split('\n')[0].slice(0, 120)}`);
    }
  }

  if (lease?.role === 'main') {
    lines.push('');
    lines.push('## Main intake rule');
    lines.push(
      '大需求先向 user 提问（新程序/新仓、跨仓契约、公共接口变更、依赖或兼容性取舍、不可逆操作、架构或范围取舍、验收或数据归属不清）。',
    );
    lines.push(
      '列选项/代价/建议，用 ask(to="user", blocking=true) 留痕；得到答复前不要写 PLAN/TODO 或自行拍板。详见 docs/main-intake.md。',
    );
  }

  if (lease) {
    const me = { role: lease.role, repo: lease.repo };
    try {
      wf.msgs.ping(me);
      wf.msgs.expireDue();
      const unread = wf.msgs.unreadCount(me);
      const blocking = wf.msgs.blockingFor(me);
      if (unread || blocking.length) {
        lines.push('');
        lines.push(
          `## 未读消息 ${unread} 条${blocking.length ? `（blocking ${blocking.length}）` : ''}`,
        );
        for (const m of blocking)
          lines.push(`- [blocking] ${m.id} ${m.subject}（ack 后才能推进 M）`);
        for (const m of wf.msgs.forActor(me, { limit: 3 })) {
          if (blocking.some((b) => b.id === m.id)) continue;
          lines.push(`- ${m.id} [${m.kind}] ${m.subject}`);
        }
        lines.push('用 inbox 查看，read/ack 处理。');
      }
    } catch {
      /* messages are optional in the hook */
    }
  }

  if (st.next.length) {
    lines.push('');
    lines.push('## 建议下一步');
    for (const n of st.next.slice(0, 5)) {
      lines.push(
        `- [${n.actor}] ${n.action}${n.repo ? ` (${n.repo}${n.milestone ? '/' + n.milestone : ''})` : ''} — ${n.detail}`,
      );
    }
  }

  lines.push('');
  lines.push(
    '规则：只用 MCP 的 workflow 工具推进状态；不要手改 PLAN/TODO 状态；' +
      '有歧义先提问（ask）；提交需用户批准；blocking 消息要 ack 才能继续。',
  );
  lines.push(`问题：${QUESTION_STATUS_HELP}`);
  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

/* ----------------------------- pre-commit ------------------------------- */

export function runPreCommit(): number {
  const cwd = process.cwd();
  const discovery = findRootDetailed(cwd);
  if (discovery.error) {
    process.stderr.write(`[workflow] ${discovery.error}；拒绝提交\n`);
    return 1;
  }
  const wf = Workflow.discover(cwd);
  if (!wf) {
    if (discovery.root) {
      process.stderr.write('[workflow] program.yaml 无法解析；拒绝提交\n');
      return 1;
    }
    return 0;
  }
  const owned = refForPath(wf, cwd);

  // An approved MCP commit runs with WF_APPROVAL_ID and a temporary index.
  // Validate coverage (exact approved files) instead of the committer's ACL:
  // whoever executes the commit, the approval is what was reviewed.
  const approvalId = process.env.WF_APPROVAL_ID;
  if (approvalId) {
    const approval = readApproval(wf.root, approvalId);
    if (approval?.staged_tree) {
      const repoId = approval.worktree_abs ? approval.repo : (owned?.id ?? ROOT_REPO_ID);
      const repoAbs = approval.worktree_abs
        ? approval.worktree_abs
        : approval.repo === ROOT_REPO_ID
          ? wf.root
          : owned?.id === approval.repo
            ? owned.abs
            : wf.repoRef(approval.repo).abs;
      if (approval.repo !== repoId) {
        process.stderr.write(
          `[workflow] 审批 ${approval.id} 属于 ${approval.repo}，不能在 ${repoId} 提交\n`,
        );
        return 1;
      }
      if (approval.worktree_abs) {
        const wt = realPath(approval.worktree_abs);
        if (!within(wt, realPath(cwd))) {
          process.stderr.write(
            `[workflow] 审批 ${approval.id} 属于 lane ${approval.lane_id ?? approval.worktree_abs}，不能在当前 worktree 提交\n`,
          );
          return 1;
        }
        if (!exists(approval.worktree_abs)) {
          process.stderr.write(`[workflow] 审批 ${approval.id} 的 lane worktree 不存在\n`);
          return 1;
        }
      }
      if (!approval.approved_at || approval.used_at) {
        process.stderr.write(`[workflow] 审批 ${approval.id} 未批准或已使用\n`);
        return 1;
      }
      if (approval.canceled_at || approval.superseded_at) {
        process.stderr.write(`[workflow] 审批 ${approval.id} 已取消或被新的请求取代\n`);
        return 1;
      }
      const head = gitInfo(repoAbs).head;
      const baseMoved = head !== (approval.base_head ?? '');
      if (baseMoved) {
        if (!process.env.WF_APPROVAL_TREE) {
          process.stderr.write(
            `[workflow] 审批 ${approval.id} 的基线已前进，且没有合并快照；请用 MCP commit 提交\n`,
          );
          return 1;
        }
        const problem = wf.approvalProblem(approval);
        if (problem) {
          process.stderr.write(`[workflow] ${problem}\n`);
          return 1;
        }
      }
      // The approval binds an exact tree, not just file names. For a moved
      // base, commitSnapshot provides the merged tree via WF_APPROVAL_TREE.
      const expectedTree = process.env.WF_APPROVAL_TREE || approval.staged_tree;
      const actualTree = stagedTreeOid(repoAbs);
      if (!actualTree || actualTree !== expectedTree) {
        process.stderr.write(
          `[workflow] 审批 ${approval.id} 的暂存快照已变化：` +
            `批准 ${expectedTree.slice(0, 8)}，当前 ${actualTree.slice(0, 8) || '(冲突)'}\n` +
            '请重新 commit_request 并批准。\n',
        );
        return 1;
      }
      const actual = stagedFiles(repoAbs).sort();
      const expected = [...approval.files].sort();
      const extra = actual.filter((f) => !expected.includes(f));
      const missing = expected.filter((f) => !actual.includes(f));
      if (extra.length || missing.length) {
        process.stderr.write(
          `[workflow] 审批 ${approval.id} 覆盖的文件与暂存内容不一致:\n` +
            [
              ...extra.map((f) => `  + ${f}（未批准）`),
              ...missing.map((f) => `  - ${f}（缺失）`),
            ].join('\n') +
            '\n',
        );
        return 1;
      }
      process.stderr.write(
        `[workflow] 已批准提交 ${approval.id}：${actual.length} 个文件（scope/ACL 按审批覆盖）\n`,
      );
      return 0;
    }
  }

  // Non-main roles have scoped ACLs; main has full filesystem access, so the
  // guard only formats/knowledge-checks non-main changes. The index must still
  // be exactly the approved lane commit.
  const laneMergeId = process.env.WF_LANE_MERGE;
  if (laneMergeId) {
    const lane = wf.lanes.get(laneMergeId);
    const repoAbs = owned?.abs ?? wf.root;
    if (!lane?.committed_sha) {
      process.stderr.write(`[workflow] lane_merge 标记指向不存在的 lane ${laneMergeId}\n`);
      return 1;
    }
    let mergeHead = '';
    try {
      mergeHead = execFileSync(
        'git',
        ['-C', repoAbs, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'],
        {
          encoding: 'utf8',
        },
      ).trim();
    } catch {
      process.stderr.write('[workflow] lane_merge 提交缺少 MERGE_HEAD；拒绝\n');
      return 1;
    }
    if (mergeHead !== lane.committed_sha) {
      process.stderr.write(
        `[workflow] lane_merge 的第二父提交 ${mergeHead.slice(0, 8) || '?'} 不是已批准的 ` +
          `${lane.committed_sha.slice(0, 8)}；拒绝\n`,
      );
      return 1;
    }
    let laneFiles: string[] = [];
    try {
      // A lane may contain more than one approved/lane commit (e.g. the
      // feature commit plus a TODO/evidence commit). Compare the merge base
      // with the approved tip so every file changed by the lane is included;
      // diffing only the tip commit would miss earlier commits and falsely
      // reject the merge.
      const mergeBase = execFileSync(
        'git',
        ['-C', repoAbs, 'merge-base', 'HEAD', lane.committed_sha],
        { encoding: 'utf8' },
      ).trim();
      if (!mergeBase) {
        process.stderr.write('[workflow] 无法找到 lane 与 canonical 的共同祖先；拒绝\n');
        return 1;
      }
      laneFiles = execFileSync(
        'git',
        ['-C', repoAbs, 'diff', '--name-only', '-z', '--no-renames', mergeBase, lane.committed_sha],
        { encoding: 'utf8' },
      )
        .split('\0')
        .filter(Boolean)
        .sort();
    } catch {
      process.stderr.write('[workflow] 无法读取 lane 提交的文件清单；拒绝\n');
      return 1;
    }
    const staged = stagedFiles(repoAbs).sort();
    const extra = staged.filter((f) => !laneFiles.includes(f));
    const missing = laneFiles.filter((f) => !staged.includes(f));
    if (extra.length || missing.length) {
      process.stderr.write(
        '[workflow] lane_merge 的文件与已批准 lane 提交不一致:\n' +
          [
            ...extra.map((f) => `  + ${f}（未在 lane 提交中）`),
            ...missing.map((f) => `  - ${f}（缺失）`),
          ].join('\n') +
          '\n',
      );
      return 1;
    }
    process.stderr.write(
      `[workflow] lane_merge ${lane.lane_id}：合并 ${laneFiles.length} 个已批准文件\n`,
    );
    return 0;
  }

  // evidence_run must not become an unapproved commit channel. A regular
  // commit uses WF_APPROVAL_ID and was handled above; refuse everything else
  // launched from an evidence command.
  if (process.env.WF_EVIDENCE_RUN === '1' && !process.env.WF_APPROVAL_ID) {
    process.stderr.write(
      '[workflow] evidence_run 中的 git 提交被拒绝；提交必须走 commit_request → 用户批准 → commit。\n',
    );
    return 1;
  }

  if (!owned) return 0; // umbrella commits are the user's own docs

  // Legacy global bypass; keep it working but discourage it.
  if (process.env.WF_ALLOW_COMMIT === '1') {
    process.stderr.write('[workflow] WF_ALLOW_COMMIT=1：跳过 pre-commit 检查（legacy）\n');
    return 0;
  }

  const lease = readRoleLease(wf.root);
  warnLegacyLease(lease);
  const roleRaw = lease?.role ?? 'user';
  if (!isRole(roleRaw)) {
    process.stderr.write(`[workflow] 无效角色 ${String(roleRaw)}；拒绝提交\n`);
    return 1;
  }
  const role: Role = roleRaw;
  const bound = lease ? leaseBoundRepo(wf, lease) : null;
  if ((role === 'plan' || role === 'todo' || role === 'ops' || role === 'test') && !bound) {
    process.stderr.write(`[workflow] 角色 ${role} 没有有效的绑定仓库；拒绝提交\n`);
    return 1;
  }
  if (bound && owned.id !== bound.id) {
    process.stderr.write(`[workflow] 角色 ${role} 绑定在 ${bound.id}，不能在 ${owned.id} 提交\n`);
    return 1;
  }
  if (bound && realPath(bound.abs) !== realPath(owned.abs)) {
    process.stderr.write(
      `[workflow] 角色 ${role} 绑定在 lane ${bound.abs}，不能在 ${owned.abs} 提交\n`,
    );
    return 1;
  }

  const files = stagedFiles(owned.abs);
  if (files.length === 0) return 0;

  const repos = wf.pathRefs();
  const aclRepoId = bound ? bound.id : owned.id;
  const aclRepoAbs = bound ? bound.abs : owned.abs;
  const violations: string[] = [];
  // Narrow escape hatch: exempt specific paths, not the whole check.
  const allowPaths = new Set(
    (process.env.WF_ALLOW_PATHS || '')
      .split(/[,\n]/)
      .map((s) => s.trim().replace(/^\.\//, ''))
      .filter(Boolean),
  );
  const allowedPath = (f: string) =>
    allowPaths.has(f) || [...allowPaths].some((p) => matchGlob(f, p));
  const skipped = (f: string) => isWorkflowManaged(f, wf.docLayout(owned.id)) || allowedPath(f);

  for (const f of files) {
    if (skipped(f)) continue;
    const abs = path.join(owned.abs, f);
    const d = checkAcl(
      role,
      abs,
      wf.root,
      aclRepoId,
      aclRepoAbs,
      repos,
      wf.mainMarkdownAllow(),
      leaseAclOptions(wf, lease, wf.docLayout(aclRepoId)),
    );
    if (!d.allowed) violations.push(`${f}: ${d.reason}`);
  }

  // TODO-declared file list only applies to the implementer, matching the MCP
  // scope check (plan/main may add planning docs). A repo may have several
  // in-flight milestones; use the lane's milestone when bound, otherwise the
  // active milestone whose list actually covers the staged files.
  const st = wf.repoState(owned.id);
  if (role === 'todo' || role === 'ops' || role === 'test') {
    const scope = scopeMilestone(wf, st, lease, files, skipped);
    if (scope?.doc.allowedFiles.length) {
      for (const f of files) {
        if (skipped(f)) continue;
        if (!scope.doc.allowedFiles.some((a) => matchGlob(f, a.replace(/^\.\//, '')))) {
          violations.push(`${f}: 不在 ${scope.id} 的「影响文件」清单内`);
        }
      }
    }
  }

  if (violations.length) {
    process.stderr.write(
      '[workflow] pre-commit scope 检查未通过:\n' +
        violations.map((v) => `  - ${v}`).join('\n') +
        '\n用户可运行: mpt-workflow commit <approval-id>\n' +
        '或只豁免指定路径: WF_ALLOW_PATHS=path1,path2 WF_ALLOW_REASON="..."\n' +
        '（--no-verify 仍可整体绕过）\n',
    );
    return 1;
  }
  if (allowPaths.size) {
    process.stderr.write(
      `[workflow] 已按 WF_ALLOW_PATHS 豁免 ${allowPaths.size} 个路径` +
        (process.env.WF_ALLOW_REASON ? `：${process.env.WF_ALLOW_REASON}\n` : '\n'),
    );
  }

  process.stderr.write(
    `[workflow] scope 检查通过：${files.length} 个文件 (${gitInfo(owned.abs).branch}@${gitInfo(owned.abs).shortHead})\n`,
  );
  return 0;
}

function parseTodoSafe(p: string) {
  try {
    return parseTodo(p);
  } catch {
    return null;
  }
}

/**
 * Pick the milestone whose TODO list governs this commit. A lane worker is
 * bound to exactly its lane's milestone; a classic worker may have several
 * in-flight milestones, so choose the active one whose list covers every
 * staged file and fall back to the current milestone for violations.
 */
function scopeMilestone(
  wf: Workflow,
  st: ReturnType<Workflow['repoState']>,
  lease: RoleLease | null,
  files: string[],
  skipped: (f: string) => boolean,
): { id: string; doc: NonNullable<ReturnType<typeof parseTodoSafe>> } | null {
  const candidates = sortMilestonesForWork(
    st.milestones.filter((m) => m.todoFile && !['accepted', 'committed'].includes(m.status)),
    st.plan?.milestoneIds ?? [],
  );
  const lane = lease?.lane;
  const ordered = lane ? candidates.filter((m) => m.id === lane) : candidates;
  for (const m of ordered) {
    const doc = parseTodoSafe(wf.todoPath(st.id, m.id));
    if (!doc?.allowedFiles.length) continue;
    if (
      files.every(
        (f) => skipped(f) || doc.allowedFiles.some((a) => matchGlob(f, a.replace(/^\.\//, ''))),
      )
    ) {
      return { id: m.id, doc };
    }
  }
  const fallback = lane ? st.milestones.find((m) => m.id === lane) : st.currentMilestone;
  if (!fallback?.todoFile) return null;
  const doc = parseTodoSafe(wf.todoPath(st.id, fallback.id));
  return doc ? { id: fallback.id, doc } : null;
}
