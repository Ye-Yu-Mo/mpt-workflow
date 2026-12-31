import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { describeAcl } from '../core/acl.js';
import { actorFromRole } from '../core/actors.js';
import { loadConfig, ROOT_REPO_ID } from '../core/config.js';
import {
  botHomeForMailbox,
  canMainActOnRepo,
  domainByToken,
  mainTargetForRepo,
} from '../core/domains.js';
import { formatBytes } from '../core/gc.js';
import { incidentState } from '../core/incidents.js';
import { markdownRequestState } from '../core/markdown-allow.js';
import {
  type Actor,
  actorKey,
  actorMatches,
  canAsk,
  formatMessage,
  sameActor,
} from '../core/messages.js';
import {
  opsApprovalPendingOrActive,
  opsApprovalState,
  opsInFlight,
  opsRequestAdvisory,
  opsResourceAdvisory,
  opsResourcesOf,
} from '../core/ops.js';
import { orcaRequestState } from '../core/orca-allow.js';
import { QUESTION_STATUS_HELP } from '../core/questions.js';
import { ensureSessionKey, sessionLabel, setRoleLease } from '../core/session.js';
import { logEvent } from '../core/state.js';
import { formatTimeboxDetail, formatTimeboxLine, sameTimeboxOwner } from '../core/timeboxes.js';
import type { Role } from '../core/types.js';
import { isRole } from '../core/types.js';
import { nextForRole, Workflow } from '../core/workflow.js';
import { VERSION } from '../version.js';

type ToolReturn = string | { content: { type: 'text'; text: string }[]; isError: boolean };

interface ToolSpec {
  name: string;
  description: string;
  schema: Record<string, z.ZodTypeAny>;
  roles: Role[];
  handler: (args: Record<string, unknown>, ctx: Ctx) => Promise<ToolReturn> | ToolReturn;
}

interface Ctx {
  wf: Workflow;
  role: Role;
  repo: string | null;
  /** Domain id for a domain main (`main@<domain>`). */
  domain?: string | null;
  /** Milestone lane (e.g. M3) when this session works a worktree lane. */
  lane?: string | null;
  mailbox?: string;
  kind?: 'terminal' | 'chat' | 'dispatch' | 'manual' | 'bot';
  environment?: string;
  dispatch?: string;
  reservation?: string;
  session?: string;
  /** False until --role, WF_ROLE, or bootstrap declares the session. */
  declared?: boolean;
}

export interface ServerOptions {
  root: string;
  role?: Role;
  repo?: string;
}

const READ_ROLES: Role[] = ['main', 'plan', 'todo', 'ops', 'test', 'user'];

const ROLE_RULES: Record<Role, string[]> = {
  main: [
    '硬规则：main 拥有与 user 相同的完整权限（可读写任意仓库文件、运行完整 CLI、直接 git commit/merge/push 含 force、直接操作 Orca、spawn 任意角色）；不再限制 main 只写文档。',
    '唯一保留的边界是运维要求：部署/重启/回滚等远端变更仍走 ops_request → main/user 批准 → ops_apply；evidence_run/Bash 的远端变更是被拒绝的。运维命令遵守短绝对路径脚本、PID 精准启停、日志追加重定向、配置/密钥规范路径与热更新、禁止 pkill/killall 和冗余临时脚本。',
    'main 审批 ops 前必须检查：备份是否有轮转策略（禁止无上限 cp -a 整目录备份，默认保留当前 + 最近 3 份或明确关键版本，优先 release/symlink 或 hardlink 快照）；清理是否先 dry-run 精确清单+大小+保留项、是否禁止通配删除、完成后是否验证服务与报告回收空间；缺这些的请求退回 ops 补齐后再批准。main 定期检查 ops 日志/一次性脚本/备份残留并排清理。',
    '严格阶梯与协调：main 仍是全局协调者；可直接完成任何角色的工作，但修改里程碑状态仍通过 milestone_*，测试/构建证据优先用 evidence_run。',
    '并行优先：按仓和「影响文件」拆分 lane；独立项立即并行，只有同文件、同主机或共享 manifest（如根 Cargo.toml）才串行；共享文件只串行该改动或指定 owner，不要因此阻塞整个里程碑。',
    '会话卫生：每完成里程碑/阶段或每约 2 小时，agent_status(refresh=true, reconcile=true) 回收 settled worker，关闭已完成/空闲的 todo/test 终端，只保留 main/plan/ops 和 active lane；用 mpt-workflow gc --apply 清旧 session/binding/outbox/lane。',
    '时间盒：用 timebox_assign 给 plan/ops 划定时间窗口与检查点（检查点/临近截止/超时由 timebox-tick 自动推送）；批准/拒绝下级的延期申请用 timebox_approve_extension。Web 看板的所有时间盒操作都有同名 MCP 工具。',
    'main 承担绝大多数批准：routine commit/ops 可自批；user 只处理显式例外（生产 ops、契约变更）。',
    'git push / git commit / git merge / gh pr merge 均可由 main 直接执行（含 --force push）；其他角色仍不能 push。',
    '大需求/架构/范围/验收不清时先向 user 提问（ask(to="user", blocking=true) 留痕）；一次 ask 一个决策。',
    '收到 alert 先 read_message → ack_message 再继续；未 ack 的 blocking 消息会拦住推进。',
    '消息降噪：只发需要对方行动或会改变判断的 alert（阻塞/异常/待批提醒）；例行进度、完成通知不要逐条发消息，用 status/next 看；同一主题合并成一条。',
    '实现 agent 报告需要部署时，由 main 直接决定 ops_request 或交给 ops，不要让 todo/plan 来回确认。',
    'ask 创建问题后、answer 回答后，用 send_message(kind="alert") 通知对方 agent；to=user 不发消息。',
  ],
  plan: [
    '硬规则：plan 写 PLAN/TODO 和文档，不写实现源码、不部署。',
    '严格阶梯：todo/test 只能向你汇报/提问；你向 main 汇报；不要让 todo 直达 main。',
    '有架构/范围/验收歧义时先 ask main 或 user；不要用消息代替决策。',
    '部署/重启/回滚不是 plan 的职责；运维变更走 ops_request → main/user 批准。',
    '收到 alert 先 read_message → ack_message 再继续；未 ack 的 blocking 消息会拦住推进。',
    '消息降噪：只发需要对方行动或会改变判断的 alert；例行进度不要逐条发消息，用 status/next 看；同一主题合并成一条。',
    '时间盒：plan 可给同仓 todo/test 用 timebox_assign 划定窗口；收到上级时间盒按检查点 timebox_checkin 回报；预期超长时用 timebox_request_extension 向 assigner 申请延期，等上级批准。',
    'ask 创建问题后、answer 回答后，用 send_message(kind="alert") 通知对方 agent；to=user 不发消息。',
  ],
  todo: [
    '硬规则：todo 只按 TODO 实现；不改 PLAN/TODO 状态，不验收自己的里程碑。',
    '严格阶梯：只向 plan@同仓汇报/提问；不要直接发给 main，除非 blocking 事故升级。',
    'evidence_run 只用于测试、构建和只读检查；ssh/部署/重启/回滚会被拒绝，必须走 ops_request → main/user 批准。',
    '有歧义先 ask plan；不要自行扩大范围或做架构决定。',
    '收到 alert 先 read_message → ack_message 再继续；未 ack 的 blocking 消息会拦住推进。',
    '里程碑完成需要部署时直接 alert plan，由 plan 决定如何向 main 汇报；不要和 main 来回确认。',
    '时间盒：收到 plan 指派的时间盒按检查点用 timebox_checkin 回报；预期会超长时用 timebox_request_extension 向 plan 申请延期，不要自行改截止时间。',
    'ask 创建问题后、answer 回答后，用 send_message(kind="alert") 通知对方 agent；to=user 不发消息。',
  ],
  ops: [
    '硬规则：ops 只操作绑定的 ops 仓；不验收自己的里程碑。',
    '严格阶梯：只向 main 汇报；不要直接驱动 plan/todo。',
    '部署/重启/回滚必须走 ops_request → main/user 批准 → ops_apply；evidence_run/Bash 的远端变更是被拒绝的。ops 可用 milestone 作为并行 run 身份（ops@repo/Mn）；ops_request 声明 resources（默认 target），资源重叠时 main 必须显式确认并行并记录理由。',
    'ops 命令规范：用绝对路径的短 wrapper 脚本（如 /home/.../start.sh >> /home/.../x.log 2>&1），优先 PID 文件精准启停，避免 pkill/killall、长内联命令和 heredoc；不要保留冗余临时脚本。',
    'ops 备份/清理限制：禁止无上限 cp -a 整目录备份；备份必须轮转（默认保留当前 + 最近 3 份或明确关键版本，优先 release 目录/current symlink 或 rsync --link-dest）。清理必须先 dry-run 输出精确清单+大小+保留列表，禁止通配删除生产/备份/当前版本；执行后验证服务健康并报告回收空间。',
    'ops 记录卫生：一次性脚本/临时文件放 /tmp/<task>/ 并用 trap 清理，用完即删或提交 infra git；重提前先读日志定位根因，不要盲目重试或为每次重试造新脚本；日志固定追加并轮转；无对应审批的旧 ops 日志定期归档/清理。',
    'ops_apply 会在后台执行并实时写日志；长任务返回 running 后用 ops_status 查看，完成后会自动记录证据；exit=124 先读日志再决定，不要盲目重试。',
    '不要在输出、证据或提交中打印凭据；事故用 incident_open，并完成 docs/incidents/<id>.md。',
    '时间盒：收到 main 指派的时间盒按时用 timebox_checkin 回报；部署等长任务预计超长时用 timebox_request_extension 向 main 申请延期。',
    '收到 alert 先 read_message → ack_message 再继续；部署顺序由 main 协调。',
    'ask 创建问题后、answer 回答后，用 send_message(kind="alert") 通知对方 agent；to=user 不发消息。',
  ],
  test: [
    '硬规则：test 只写测试/测试数据（tests、spec、*_test、*.test 等），不写生产源码、不改 PLAN/TODO 状态。',
    '严格阶梯：只向 plan@同仓汇报/提问；不要直接发给 main，除非 blocking 事故升级。',
    'TDD：先写会让实现失败的 red tests 并记录证据，再交给 todo 实现；todo complete 后重新跑验收测试并报告 plan。',
    '不验收自己的测试，也不调用 milestone_accept；最终 accept 由 plan/main 决定。',
    'evidence_run 只用于测试、构建和只读检查；ssh/部署/重启/回滚会被拒绝。',
    '时间盒：收到 plan 指派的时间盒按检查点用 timebox_checkin 回报；预期会超长时用 timebox_request_extension 向 plan 申请延期。',
    '收到 alert 先 read_message → ack_message 再继续；有歧义 ask plan。',
    'ask 创建问题后、answer 回答后，用 send_message(kind="alert") 通知对方 agent；to=user 不发消息。',
  ],
  user: ['你是用户，拥有最高权限；main 也具有完整权限（除运维边界外）。'],
};

function text(s: string) {
  return { content: [{ type: 'text' as const, text: s }] };
}

function err(s: string) {
  return { content: [{ type: 'text' as const, text: s }], isError: true };
}

function statusText(
  wf: Workflow,
  role: Role | null,
  repo: string | null,
  lane?: string | null,
  full = false,
): string {
  const st = wf.programStatus();
  const lines: string[] = [];
  const me: Actor | null = role ? { role, repo: repo ?? undefined, lane: lane ?? undefined } : null;
  const unread = me ? wf.msgs.unreadCount(me) : 0;
  const blocking = me ? wf.msgs.blockingFor(me) : [];
  if (me && (unread || blocking.length)) {
    lines.push(
      `未读 ${unread} 条${blocking.length ? ` · blocking ${blocking.length} 条` : ''}（用 inbox 查看）`,
    );
    for (const m of blocking) {
      lines.push(`  [blocking] ${m.id} ${m.subject}`);
    }
    lines.push('');
  }
  lines.push(`程序: ${st.program}`);
  lines.push(`根目录: ${st.root}`);
  lines.push(
    `当前会话: ${st.session ? `${st.session.role}${st.session.repo ? `@${st.session.repo}` : ''}${st.session.lane ? `/${st.session.lane}` : ''}（${st.session.id ? st.session.id.slice(0, 8) : 'env'}）${st.session.mailbox ? ` · ${st.session.mailbox}` : ''}` : '未声明（bootstrap 或 WF_ROLE）'}`,
  );
  lines.push(
    `配置: ${st.config.version} · ${st.config.path}${st.config.error ? ` · 解析失败: ${st.config.error}` : ` · 加载于 ${st.config.loaded_at}`}`,
  );
  lines.push(
    `消息层级: ${wf.hierarchyMode()}（${wf.orcaIsEnabled() ? 'Orca 启用' : 'Orca 未启用'}；strict = main → plan → todo）`,
  );
  if (role)
    lines.push(
      `本会话角色: ${role}${repo ? ` (绑定 ${repo})` : ''}${lane ? ` / lane ${lane}` : ''}`,
    );
  lines.push('');
  for (const p of st.phases) {
    lines.push(`阶段 ${p.id}「${p.title}」 = ${p.status}  [${p.repos.join(', ')}]`);
  }
  lines.push('');
  lines.push('仓库:');
  for (const r of st.repos) {
    const m = r.currentMilestone;
    const done = r.milestones.filter((x) => ['accepted', 'committed'].includes(x.status)).length;
    lines.push(
      `  ${r.id}  ${done}/${r.milestones.length} M` +
        (m
          ? `  当前 ${m.id}「${m.title}」= ${m.status}` +
            (m.evidence.length ? ` (证据 ${m.evidence.length})` : '')
          : r.milestones.length === 0
            ? '  无 M（缺 PLAN）'
            : '  全部完成') +
        `  [${r.git.branch}@${r.git.shortHead}${r.git.dirty ? ', dirty' : ''}]`,
    );
    const shown = full
      ? r.milestones
      : r.milestones.filter((mm) => !['accepted', 'committed'].includes(mm.status));
    for (const mm of shown) {
      lines.push(
        `      ${mm.id} ${mm.status.padEnd(12)} ${mm.title}` +
          (mm.lane ? `  [lane ${mm.lane.lane_id} ${mm.lane.state}]` : ''),
      );
    }
    const hidden = r.milestones.length - shown.length;
    if (hidden > 0) {
      lines.push(`      … ${hidden} 个已验收/已提交（status(full=true) 查看）`);
    }
  }
  const qs = st.questions;
  const open = qs.filter((q) => q.status === 'open' || q.status === 'answered');
  if (open.length) {
    lines.push('');
    lines.push('未闭合问题:');
    for (const q of open) {
      lines.push(
        `  ${q.id} [${q.status}]${q.blocking ? ' [blocking]' : ''} ${q.from} → ${q.to}  (${q.repo ?? 'root'}) ${q.context.split('\n')[0].slice(0, 100)}`,
      );
    }
    if (open.some((q) => q.status === 'answered')) {
      lines.push(`  提示：${QUESTION_STATUS_HELP}`);
    }
  }
  if (role) {
    const callerActor: Actor = {
      role,
      repo: repo ?? undefined,
      lane: lane ?? undefined,
    };
    const allActive = wf.listTimeboxes();
    const myTimeboxes = allActive.filter((tb) => sameTimeboxOwner(callerActor, tb.owner));
    const attention = allActive.filter((tb) => tb.extension_request || tb.state === 'overdue');
    const shown = new Map(myTimeboxes.concat(attention).map((tb) => [tb.id, tb] as const));
    if (role === 'main' || role === 'user') {
      for (const tb of allActive) shown.set(tb.id, tb);
    } else if (role === 'plan' || role === 'ops') {
      for (const tb of allActive) {
        if (tb.owner.repo === repo || tb.assigner.repo === repo) shown.set(tb.id, tb);
      }
    }
    if (shown.size) {
      lines.push('');
      const maxShown = 20;
      const items = [...shown.values()];
      lines.push(`时间盒（${items.length} 个活跃/待处理）:`);
      for (const tb of items.slice(0, maxShown)) lines.push(`  ${formatTimeboxLine(tb)}`);
      if (items.length > maxShown) {
        lines.push(`  … 另有 ${items.length - maxShown} 个（timebox_status(all=true) 查看）`);
      }
      const health = wf.timeboxTickHealth();
      if (health) lines.push(`  WARN: ${health}`);
    }
  }
  if (st.next.length) {
    lines.push('');
    lines.push('建议下一步:');
    for (const n of st.next) {
      lines.push(
        `  [${n.actor}] ${n.action}${n.repo ? ` (${n.repo}${n.milestone ? '/' + n.milestone : ''})` : ''}`,
      );
      lines.push(`      ${n.detail}`);
    }
  }
  return lines.join('\n');
}

/* --------------------------------------------------------------------- */

function buildTools(_opts: ServerOptions): ToolSpec[] {
  const repoParam = z
    .string()
    .optional()
    .describe('仓库 id；默认用会话绑定的仓库；`root` 表示伞仓文档');
  const msParam = z
    .string()
    .regex(/^M\d+$/, '里程碑编号必须形如 M1')
    .describe('里程碑编号，如 M2');

  const tools: ToolSpec[] = [
    {
      name: 'bootstrap',
      description:
        '声明本会话的 agent 角色并取得权限矩阵、当前状态和建议下一步。开始工作前先调用一次。',
      roles: READ_ROLES,
      schema: {
        role: z.enum(['main', 'plan', 'todo', 'ops', 'test', 'user']).describe('本会话角色'),
        repo: z.string().optional().describe('绑定的仓库 id（plan/todo 必填）'),
        domain: z
          .string()
          .optional()
          .describe('域 main 的域 id 或本域仓库 id（role="main" 时使用；对应 orca.domains）'),
        milestone: z.string().optional().describe('lane 的里程碑 id（如 M3）'),
        mailbox: z.string().optional().describe('Orca 邮箱（默认自动探测）'),
        environment: z
          .string()
          .optional()
          .describe('Orca environment/host（默认取 reservation/lane 或 orca.hosts[repo]）'),
        takeover: z.boolean().optional().describe('接管同 actor 的旧会话'),
        reservation: z.string().optional().describe('agent_spawn 生成的角色预留令牌'),
      },
      handler: async (args, ctx) => {
        const role = args.role as Role;
        const repo = (args.repo as string | undefined) || ctx.repo || null;
        if ((role === 'plan' || role === 'todo' || role === 'ops' || role === 'test') && !repo) {
          return err(`角色 ${role} 必须指定 repo`);
        }
        let domain: ReturnType<typeof domainByToken> = null;
        if (role === 'main') {
          const explicit = (args.domain as string | undefined)?.trim() || '';
          const repoArg = (args.repo as string | undefined)?.trim() || '';
          const rawDomain = explicit || repoArg;
          if (rawDomain) {
            domain = domainByToken(ctx.wf.cfg.orca, rawDomain);
            if (!domain && explicit) {
              return err(
                `未知域 ${explicit}；请在 program.yaml orca.domains 中配置（域 id 或域内 repo）`,
              );
            }
          }
        } else if (args.domain) {
          return err('domain 只适用于 role="main"');
        }
        if (repo && !domain) ctx.wf.repoRef(repo);
        ensureSessionKey();
        const session = process.env.WF_SESSION?.trim();
        // A lane worker runs inside its worktree; infer it from cwd/registry
        // when the brief did not pass a milestone.
        const inferredLane = repo
          ? (ctx.wf.laneForPath(process.cwd())?.milestone ??
            ctx.wf.laneForPath(path.resolve(process.cwd()))?.milestone)
          : undefined;
        const requestedMilestone =
          (args.milestone as string | undefined) || ctx.lane || inferredLane || undefined;
        // Only todo/test are lane-scoped. A milestone passed to a classic
        // (worktree="current") todo/test worker is a reservation context, not
        // a lane: accept it when no lane is registered. A lane inferred from
        // the cwd must exist (fail closed).
        //
        // Ops workers use the milestone as a run identity (`ops@repo/Mn`) so
        // several ops runs can execute in parallel; a git worktree lane is
        // optional and the canonical repo is used when none is registered.
        let lane: string | undefined;
        if ((role === 'todo' || role === 'test') && requestedMilestone) {
          if (!repo) return err('lane 需要 repo');
          if (ctx.wf.laneFor(repo, requestedMilestone)) {
            lane = requestedMilestone;
          } else if (ctx.lane || inferredLane) {
            return err(`lane ${repo}/${requestedMilestone} 未注册；先由 plan 调用 agent_spawn`);
          }
        } else if (role === 'ops' && requestedMilestone) {
          if (!repo) return err('ops 并行运行需要 repo');
          if (!/^M\d+$/.test(requestedMilestone)) {
            return err(`ops 并行运行的 milestone 必须形如 M1: ${requestedMilestone}`);
          }
          lane = requestedMilestone;
        }
        const reservationId = args.reservation as string | undefined;
        const reservation = reservationId ? ctx.wf.orcaAgents.getReservation(reservationId) : null;
        if (reservationId) {
          if (!reservation) return err(`预留 ${reservationId} 不存在`);
          if (
            reservation.role !== role ||
            (reservation.repo && reservation.repo !== repo) ||
            (reservation.milestone && reservation.milestone !== requestedMilestone)
          ) {
            return err(
              `预留不匹配：期望 ${reservation.role}${reservation.repo ? `@${reservation.repo}` : ''}` +
                `${reservation.milestone ? `/${reservation.milestone}` : ''}，请求 ${role}` +
                `${repo ? `@${repo}` : ''}${requestedMilestone ? `/${requestedMilestone}` : ''}`,
            );
          }
        }
        const identity = domain ? null : ctx.wf.orcaIdentity();
        const mailbox =
          (args.mailbox as string | undefined)?.trim() || domain?.mailbox || identity?.mailbox;
        const botHome = botHomeForMailbox(mailbox);
        const laneState = lane && repo ? ctx.wf.laneFor(repo, lane) : null;
        const me: Actor = {
          role,
          repo: domain ? undefined : (repo ?? undefined),
          lane: lane ?? undefined,
          domain: domain?.id,
        };
        const environment =
          (args.environment as string | undefined)?.trim() ||
          reservation?.environment ||
          laneState?.environment ||
          (repo ? ctx.wf.cfg.orca?.hosts?.[repo] : undefined) ||
          ctx.wf.cfg.orca?.environment ||
          'local';
        const binding = ctx.wf.registerBinding({
          actor: me,
          mailbox,
          kind:
            identity?.kind ??
            (mailbox?.startsWith('bot:') ? 'bot' : mailbox ? 'manual' : undefined),
          dispatch: reservation?.dispatch ?? laneState?.dispatch_id,
          parent: laneState?.parent ?? reservation?.parent,
          session,
          reservation: reservationId,
          environment,
          takeover: Boolean(args.takeover),
        });
        const lease = setRoleLease(
          ctx.wf.root,
          {
            role,
            repo: domain ? undefined : (repo ?? undefined),
            lane,
            worktree: laneState?.worktree_abs,
            mailbox: binding.mailbox,
            dispatch: binding.dispatch,
            kind: binding.kind,
            reservation: reservationId,
            domain: domain?.id,
            repos: domain?.repos,
            botHome,
            at: new Date().toISOString(),
          },
          session,
        );
        ctx.role = role;
        ctx.repo = domain ? null : repo;
        ctx.domain = domain?.id ?? null;
        ctx.lane = lane ?? null;
        ctx.mailbox = binding.mailbox;
        ctx.environment = binding.environment;
        ctx.kind = binding.kind;
        ctx.dispatch = binding.dispatch;
        ctx.reservation = reservationId;
        ctx.session = session;
        ctx.declared = true;
        ctx.wf.msgs.ping(me);
        try {
          ctx.wf.nameSession(me, binding.mailbox, identity);
        } catch {
          /* naming is cosmetic; never fail bootstrap */
        }
        ctx.wf.msgs.promoteQueued(me);
        ctx.wf.msgs.expireDue();
        const delivered = ctx.wf.deliverPending(me);
        const unread = ctx.wf.msgs.unreadCount(me);
        const blocking = ctx.wf.msgs.blockingFor(me);
        const recent = ctx.wf.msgs.forActor(me, { limit: 3 });
        logEvent(ctx.wf.root, {
          role,
          tool: 'bootstrap',
          repo: repo ?? undefined,
          ok: true,
          detail: {
            lane,
            mailbox: binding.mailbox,
            dispatch: binding.dispatch,
            domain: domain?.id,
          },
        });
        const roleLabel = domain ? `main@${domain.id}` : role;
        return [
          `已绑定角色 ${roleLabel}${domain ? `（域仓库：${domain.repos.join(', ')}）` : repo ? ` @ ${repo}` : ''}${lane ? ` / ${lane}` : ''}。会话 ${sessionLabel(lease)}`,
          binding.mailbox
            ? `Orca 邮箱：${binding.mailbox}${binding.dispatch ? `（dispatch ${binding.dispatch}）` : ''}${delivered ? `；补投递 ${delivered} 条` : ''}`
            : 'Orca 邮箱：未探测到（消息会留在 mpt 队列/看板 relay）',
          binding.environment && binding.environment !== 'local'
            ? `Orca 环境：${binding.environment}`
            : '',
          laneState
            ? `lane ${laneState.lane_id}：${laneState.worktree_abs}（${laneState.branch}）`
            : '',
          '',
          describeAcl(role, domain ? { domain: domain.id, repos: domain.repos, botHome } : {}),
          '',
          unread
            ? `未读 ${unread} 条${blocking.length ? `（blocking ${blocking.length}）` : ''}：`
            : `没有未读消息（截至 ${new Date().toLocaleTimeString()}；之后到达的用 inbox 查看）。`,
          ...blocking.map((m) => `  [blocking] ${m.id} ${m.subject}`),
          ...(unread ? recent.map((m) => `  ${m.id} [${m.status}] ${m.subject}`) : []),
          '',
          '',
          ...ROLE_RULES[role],
          '下一步：status 看全局，next 看该做什么，inbox 看消息。',
          `问题协议：${QUESTION_STATUS_HELP}`,
        ].join('\n');
      },
    },
    {
      name: 'status',
      description:
        '返回程序/仓库/里程碑/问题/下一步的状态。默认只展开未完成/活跃里程碑；full=true 展开全部。新会话第一件事。',
      roles: READ_ROLES,
      schema: {
        repo: z.string().optional().describe('只看某个仓库'),
        full: z.boolean().optional().describe('展开全部里程碑（默认只显示活跃/未完成）'),
      },
      handler: (args, ctx) => {
        const repo = args.repo as string | undefined;
        if (!repo) {
          return statusText(ctx.wf, ctx.role, ctx.repo, ctx.lane, Boolean(args.full));
        }
        const st = ctx.wf.repoState(repo);
        const lines = [
          `${st.id}  [${st.git.branch}@${st.git.shortHead}${st.git.dirty ? ', dirty' : ''}]`,
          `PLAN: ${st.plan?.file ?? '(none)'}  阶段: ${st.phase ?? '?'}`,
          '',
          '里程碑:',
          ...st.milestones.map(
            (m) =>
              `  ${m.id} ${m.status.padEnd(12)} ${m.title}` +
              (m.evidence.length ? `  证据=${m.evidence.length}` : '') +
              (m.sha ? `  sha=${m.sha}` : ''),
          ),
        ];
        if (st.questions.length) {
          lines.push('', '问题:');
          for (const q of st.questions) {
            lines.push(
              `  ${q.id} [${q.status}] ${q.from} → ${q.to}${q.blocking ? ' [blocking]' : ''}`,
            );
          }
        }
        if (st.problems.length) lines.push('', '注意:', ...st.problems.map((p) => `  ! ${p}`));
        return lines.join('\n');
      },
    },
    {
      name: 'next',
      description: '根据状态机计算下一步该谁做什么，附理由。',
      roles: READ_ROLES,
      schema: {},
      handler: (_a, ctx) => {
        const me: Actor = { role: ctx.role, repo: ctx.repo ?? undefined };
        const blocking = ctx.wf.msgs.blockingFor(me);
        const st = ctx.wf.programStatus();
        const lines: string[] = [];
        if (blocking.length) {
          lines.push('先处理 blocking 告警（ack 后才能推进）：');
          for (const m of blocking) lines.push(`  ${m.id}  ${m.subject}`);
          lines.push('');
        }
        let scoped = nextForRole(st.next, ctx.role, ctx.repo, ctx.lane);
        if (ctx.role === 'main' && ctx.domain) {
          const dom = domainByToken(ctx.wf.cfg.orca, ctx.domain);
          const repos = new Set(dom?.repos ?? []);
          const self = actorKey(meActor(ctx));
          scoped = scoped.filter((n) => (n.repo ? repos.has(n.repo) : n.actor === self));
        }
        if (!scoped.length) {
          lines.push('没有识别到待办；检查程序配置。');
          return lines.join('\n');
        }
        lines.push(
          scoped
            .map(
              (n) =>
                `[${n.actor}] ${n.action}${n.repo ? ` — ${n.repo}${n.milestone ? '/' + n.milestone : ''}` : ''}\n    ${n.detail}`,
            )
            .join('\n'),
        );
        return lines.join('\n');
      },
    },
    {
      name: 'doctor',
      description: '检查环境、git 状态、缺文件、阻塞问题、待批准提交，给出 OK/WARN/FAIL。',
      roles: READ_ROLES,
      schema: {},
      handler: (_a, ctx) => {
        const findings = ctx.wf.doctor();
        const order = { FAIL: 0, WARN: 1, OK: 2 };
        findings.sort((a, b) => order[a.level] - order[b.level]);
        return findings
          .map(
            (f) =>
              `${f.level.padEnd(4)} ${f.code}${f.repo ? ` [${f.repo}]` : ''}: ${f.message}` +
              (f.hint ? `\n      → ${f.hint}` : ''),
          )
          .join('\n');
      },
    },
    {
      name: 'questions',
      description: '列出问题，可按 to/status/blocking 过滤。',
      roles: READ_ROLES,
      schema: {
        to: z.string().optional(),
        status: z.string().optional(),
        blocking: z.boolean().optional(),
        all: z.boolean().optional().describe('包含已关闭的问题'),
      },
      handler: (args, ctx) => {
        let qs = ctx.wf.allQuestions();
        if (args.to) qs = qs.filter((q) => q.to === args.to);
        if (args.status) qs = qs.filter((q) => q.status === args.status);
        if (args.blocking !== undefined) qs = qs.filter((q) => q.blocking === args.blocking);
        // An explicit status filter is authoritative; only the default view
        // hides closed/canceled questions.
        if (!args.all && !args.status) {
          qs = qs.filter((q) => q.status !== 'closed' && q.status !== 'canceled');
        }
        if (!qs.length) return '没有匹配的问题。';
        const body = qs
          .map((q) => {
            const head = `${q.id} [${q.status}]${q.blocking ? ' [blocking]' : ''} ${q.from} → ${q.to}  (${q.repo ?? 'root'})`;
            const opts = q.options.length
              ? '\n  选项: ' + q.options.map((o) => `${o.id}) ${o.text}`).join(' | ')
              : '';
            const rec = q.recommendation ? `\n  建议: ${q.recommendation}` : '';
            const ans = q.answer ? `\n  回答: ${q.answer}` : '';
            return `${head}\n  背景: ${q.context.split('\n')[0].slice(0, 200)}${opts}${rec}${ans}`;
          })
          .join('\n\n');
        return qs.some((q) => q.status === 'answered')
          ? `${body}\n\n提示：${QUESTION_STATUS_HELP}`
          : body;
      },
    },
    {
      name: 'ask',
      description:
        '创建一个需要回答的问题并写入问答板（flat: docs/agent-questions.md；docs 布局: docs/questions/<id>.md）；一次 ask 只问一个决策，多个决策可分多次 ask。用户决策用 blocking=true。创建后若被问方是 agent，用 send_message(to=被问方, kind="alert") 通知；to=user 时看板会显示，不要发消息。',
      roles: READ_ROLES,
      schema: {
        to: z.enum(['main', 'PLAN', 'user']).describe('问谁'),
        context: z.string().describe('为什么需要决定；相关文件/PLAN 条目'),
        blocking: z.boolean().default(false),
        blocking_note: z.string().optional(),
        options: z.array(z.string()).optional().describe('候选方案，每项形如 "A: ..."'),
        recommendation: z.string().optional(),
        repo: repoParam,
      },
      handler: (args, ctx) => {
        const to = String(args.to);
        const toUserFromMain = ctx.role === 'main' && to === 'user';
        const repoId = toUserFromMain
          ? (args.repo as string | undefined) || null
          : (args.repo as string) || ctx.repo;
        if (!toUserFromMain && !repoId) return err('需要指定 repo');
        if (
          (ctx.role === 'plan' ||
            ctx.role === 'todo' ||
            ctx.role === 'ops' ||
            ctx.role === 'test') &&
          repoId !== null &&
          repoId !== ctx.repo
        ) {
          return err(`角色 ${ctx.role} 绑定在 ${ctx.repo ?? '(未绑定)'}，不能向 ${repoId} 提问`);
        }
        if (
          ctx.role === 'main' &&
          ctx.domain &&
          repoId &&
          !canMainActOnRepo(ctx.wf.cfg.orca, meActor(ctx), repoId)
        ) {
          return err(`域 main@${ctx.domain} 不能对 ${repoId} 提问；${repoId} 不在本域`);
        }
        if (repoId) ctx.wf.repoRef(repoId);
        const toActor: Actor =
          to === 'PLAN'
            ? { role: 'plan', repo: repoId || undefined }
            : to === 'main'
              ? mainTargetForRepo(ctx.wf.cfg.orca, { role: 'main' }, repoId || undefined)
              : { role: 'user' };
        const toLabel = to === 'main' ? actorKey(toActor) : to;
        const acl = canAsk(meActor(ctx), toActor, {
          strict: ctx.wf.cfg.orca?.hierarchy === 'strict',
          blocking: Boolean(args.blocking),
        });
        if (!acl.ok) return err(`不能向 ${actorKey(toActor)} 提问：${acl.reason}`);
        const rawOptions = (args.options as string[] | undefined) || [];
        const options = rawOptions.map((s, i) => {
          const m = /^([A-Za-z0-9]+)\s*[).、:：]\s*(.*)$/.exec(s);
          return m ? { id: m[1], text: m[2] } : { id: String.fromCharCode(65 + i), text: s };
        });
        const lane = ctx.lane ?? undefined;
        const asked = ctx.wf.askQuestion({
          to: toLabel,
          from: ctx.domain ? `main@${ctx.domain}` : ctx.role,
          repoId: repoId || undefined,
          lane,
          blocking: Boolean(args.blocking),
          blockingNote: args.blocking_note as string | undefined,
          context: String(args.context),
          options,
          recommendation: args.recommendation as string | undefined,
        });
        const id = asked.id;
        const file = asked.file;
        logEvent(ctx.wf.root, {
          role: ctx.role,
          tool: 'question_ask',
          repo: repoId ?? undefined,
          question: id,
          ok: true,
          detail: { to: toLabel, blocking: Boolean(args.blocking) },
        });
        // The question file is the only notification channel; agents see it via
        // questions/next, and no message is emitted.
        ctx.wf.msgs.ping(meActor(ctx));
        return [
          `已创建 ${id} → ${toLabel}（${path.relative(ctx.wf.root, file)}）。`,
          args.blocking ? 'blocking: yes —— 现在停下等待回答，不要继续实现。' : '',
          '用户可以在看板里直接回答；对方 agent 用 questions/next 查看。',
          to === 'user'
            ? 'to=user：看板会显示，不要发消息。'
            : `创建后用 send_message(to="${to}", kind="alert") 通知对方（问题 ${id}）。`,
          `收到回答后：先把结论回写到 PLAN/TODO/decisions，再 close(${id}, resolution=...)。`,
        ]
          .filter(Boolean)
          .join('\n');
      },
    },
    {
      name: 'answer',
      description:
        '回答一个问题（只有被问方可以）。写入 answer，并提示需要回写的 PLAN/TODO；回答后用 send_message(kind="alert") 通知提问方（提问方是 user 时不发）。',
      roles: READ_ROLES,
      schema: {
        id: z.string(),
        answer: z.string(),
        resolution: z.string().optional().describe('回写到 PLAN/TODO/decisions 的位置'),
      },
      handler: (args, ctx) => {
        const q = ctx.wf.findQuestion(String(args.id));
        if (!q) return err(`找不到问题 ${args.id}`);
        if (
          (ctx.role === 'plan' ||
            ctx.role === 'todo' ||
            ctx.role === 'ops' ||
            ctx.role === 'test') &&
          q.repo &&
          q.repo !== ctx.repo
        ) {
          return err(
            `角色 ${ctx.role} 绑定在 ${ctx.repo ?? '(未绑定)'}，不能回答 ${q.repo} 的问题`,
          );
        }
        if (
          ctx.role === 'main' &&
          ctx.domain &&
          q.repo &&
          !canMainActOnRepo(ctx.wf.cfg.orca, meActor(ctx), q.repo)
        ) {
          return err(`域 main@${ctx.domain} 不能回答 ${q.repo} 的问题；${q.repo} 不在本域`);
        }
        const toActor = actorFromRole(String(q.to), q.repo);
        const allowed =
          ctx.role === 'user' ||
          (toActor.role === 'plan' && ctx.role === 'plan') ||
          (toActor.role === 'main' &&
            ctx.role === 'main' &&
            (!toActor.domain || !ctx.domain || toActor.domain === ctx.domain));
        if (!allowed) return err(`问题 ${q.id} 是问 ${q.to} 的，你不能回答`);
        if (q.status === 'closed') return err(`问题 ${q.id} 已关闭`);
        ctx.wf.answerQuestion(
          q,
          String(args.answer),
          args.resolution ? String(args.resolution) : undefined,
          meActor(ctx),
        );
        logEvent(ctx.wf.root, {
          role: ctx.role,
          tool: 'question_answer',
          question: q.id,
          repo: q.repo,
          ok: true,
        });
        return [
          `已回答 ${q.id}。`,
          '提醒：回答必须回写 PLAN/TODO/decisions，不能只留在问答文件里。',
          '用 send_message(kind="alert") 通知提问方（提问方是 user 时不发）。',
          '提问方应用后再 close。',
        ].join('\n');
      },
    },
    {
      name: 'close',
      description:
        '关闭问题（提问方或用户）：先应用回答并回写 PLAN/TODO/decisions，再写入 resolution 并 close，否则问题一直未闭合。',
      roles: READ_ROLES,
      schema: {
        id: z.string(),
        resolution: z.string().optional(),
      },
      handler: (args, ctx) => {
        const q = ctx.wf.findQuestion(String(args.id));
        if (!q) return err(`找不到问题 ${args.id}`);
        if (
          (ctx.role === 'plan' ||
            ctx.role === 'todo' ||
            ctx.role === 'ops' ||
            ctx.role === 'test') &&
          q.repo &&
          q.repo !== ctx.repo
        ) {
          return err(
            `角色 ${ctx.role} 绑定在 ${ctx.repo ?? '(未绑定)'}，不能关闭 ${q.repo} 的问题`,
          );
        }
        if (
          ctx.role === 'main' &&
          ctx.domain &&
          q.repo &&
          !canMainActOnRepo(ctx.wf.cfg.orca, meActor(ctx), q.repo)
        ) {
          return err(`域 main@${ctx.domain} 不能关闭 ${q.repo} 的问题；${q.repo} 不在本域`);
        }
        const fromActor = actorFromRole(String(q.from), q.repo);
        const isAsker =
          actorKey(fromActor) === actorKey(meActor(ctx)) ||
          (!fromActor.domain &&
            fromActor.role === ctx.role &&
            ctx.role !== 'main' &&
            ctx.role !== 'user');
        if (!isAsker && ctx.role !== 'user' && ctx.role !== 'main') {
          return err(`只有提问方（${q.from}）或用户/主 agent 能关闭 ${q.id}`);
        }
        if (
          !q.status.startsWith('answered') &&
          !q.answer &&
          ctx.role !== 'user' &&
          ctx.role !== 'main'
        ) {
          return err(`${q.id} 还没有回答，不能关闭`);
        }
        ctx.wf.closeQuestion(
          q,
          args.resolution ? String(args.resolution) : q.resolution,
          meActor(ctx),
        );
        logEvent(ctx.wf.root, {
          role: ctx.role,
          tool: 'question_close',
          question: q.id,
          repo: q.repo,
          ok: true,
        });
        return `已关闭 ${q.id}，已通知对方。记得确认 PLAN/TODO 已经反映结论。`;
      },
    },
    {
      name: 'send_message',
      description:
        '向另一个 agent 发送 alert（唯一允许的消息类型；用户不接收消息，审批和问题看看板）。严格阶梯：todo/test 只发 plan@同仓；plan 发 main 或 todo/test@同仓；ops 发 main；仅 blocking/incident 可升级到 main。',
      roles: READ_ROLES,
      schema: {
        to: z.enum(['main', 'plan', 'todo', 'ops', 'test']),
        to_repo: z.string().optional().describe('plan/todo 的仓库；默认自己的仓'),
        kind: z.literal('alert').default('alert'),
        subject: z.string(),
        body: z.string().optional(),
        refs: z.record(z.string(), z.string()).optional(),
        blocking: z.boolean().default(false),
        expires_at: z.string().optional(),
        idempotency_key: z.string().optional(),
        to_milestone: z.string().optional().describe('todo lane 的里程碑 id（如 M3）'),
      },
      handler: (args, ctx) => {
        if (args.kind !== 'alert') return err('消息只允许 alert 类型');
        let target = resolveActor(
          String(args.to),
          args.to_repo as string | undefined,
          ctx,
          args.to_milestone as string | undefined,
        );
        if (target.role === 'main') {
          const routeRepo = (args.to_repo as string | undefined) || ctx.repo || undefined;
          target = mainTargetForRepo(ctx.wf.cfg.orca, target, routeRepo);
          if (target.domain && !routeRepo) {
            // Domain main sending to main without a repo: route to the
            // domain that owns the caller's context, or global main.
          }
        }
        if (ctx.role === 'main' && ctx.domain && target.role !== 'main' && target.role !== 'user') {
          if (!target.repo || !canMainActOnRepo(ctx.wf.cfg.orca, meActor(ctx), target.repo)) {
            return err(
              `域 main@${ctx.domain} 只能给本域仓库的 agent 发消息；${target.repo ?? '?'} 不在本域`,
            );
          }
        }
        if (
          (target.role === 'plan' ||
            target.role === 'todo' ||
            target.role === 'test' ||
            target.role === 'ops') &&
          !target.repo
        ) {
          return err(
            `发给 ${target.role} 的消息需要 to_repo（main 没有绑定仓库，不能只写 to="${args.to}"）；` +
              '否则消息会存入一个无人匹配的地址。',
          );
        }
        const targets = ctx.wf.fanoutTargets(target);
        const sent: { id: string; to: string; status: string; delivery?: string }[] = [];
        for (const to of targets) {
          const { message, duplicate } = ctx.wf.msgs.send({
            from: meActor(ctx),
            to,
            kind: 'alert',
            subject: String(args.subject),
            body: args.body ? String(args.body) : '',
            refs: (args.refs as Record<string, string>) || {},
            blocking: Boolean(args.blocking),
            expires_at: args.expires_at as string | undefined,
            idempotency_key: args.idempotency_key
              ? `${args.idempotency_key}:${actorKey(to)}`
              : undefined,
            repo: (args.to_repo as string) || ctx.repo || target.repo || undefined,
          });
          const delivery = ctx.wf.deliverMessage(message);
          sent.push({
            id: message.id,
            to: actorKey(to),
            status: duplicate ? '幂等命中' : message.status,
            delivery: delivery
              ? delivery.state === 'delivered'
                ? `${delivery.held ? 'Orca 已入队（held）' : 'Orca 已送达（stored）'} ${delivery.mailbox}` +
                  (delivery.fallback_from ? `（${delivery.fallback_from} 失败，已回退）` : '')
                : `Orca 发送失败: ${delivery.error ?? '未知'}`
              : '未绑定 Orca 邮箱（保留 relay）',
          });
        }
        ctx.wf.msgs.ping(meActor(ctx));
        return [
          `已发送 ${sent.length} 条：`,
          ...sent.map((s) => `  ${s.id} → ${s.to} [${s.status}] ${s.delivery ?? ''}`),
          '（read_message 查询 / ack_message 处理；Orca 通道会同时回复）',
        ].join('\n');
      },
    },
    {
      name: 'inbox',
      description:
        '列出消息（默认只显示未读，最多 30 条；unread_only=false / limit 可扩大范围）。默认当前 actor；main/user 可查任意 role。会顺带把 queued 提升为 unread。',
      roles: READ_ROLES,
      schema: {
        role: z.enum(['main', 'plan', 'todo', 'ops', 'test', 'user']).optional(),
        repo: z.string().optional(),
        unread_only: z.boolean().optional(),
        include_acked: z.boolean().optional(),
        kind: z.literal('alert').optional(),
        limit: z.number().optional(),
        milestone: z.string().optional().describe('todo lane 的里程碑 id（如 M3）'),
      },
      handler: (args, ctx) => {
        const target = args.role
          ? resolveActor(
              String(args.role),
              args.repo as string | undefined,
              ctx,
              args.milestone as string | undefined,
            )
          : meActor(ctx);
        assertCanQuery(ctx, target);
        ctx.wf.msgs.promoteQueued(target);
        ctx.wf.msgs.expireDue();
        const all = ctx.wf.msgs.forActor(target, {
          unreadOnly: args.unread_only === undefined ? true : Boolean(args.unread_only),
          includeAcked: Boolean(args.include_acked),
          kind: args.kind as 'alert' | undefined,
        });
        const maxDefault = 30;
        const requested =
          typeof args.limit === 'number' && Number.isFinite(args.limit)
            ? Math.max(1, Math.floor(args.limit))
            : maxDefault;
        const list = requested < all.length ? all.slice(0, requested) : all;
        const unread = ctx.wf.msgs.unreadCount(target);
        const blocking = ctx.wf.msgs.blockingFor(target).length;
        if (!list.length) return `${actorKey(target)}: 没有消息（未读 0）。`;
        const hidden = all.length - list.length;
        return [
          `${actorKey(target)}: 显示 ${list.length} / ${all.length} 条 · 未读 ${unread} · blocking ${blocking}`,
          ...(hidden > 0
            ? [
                `… 另有 ${hidden} 条未显示（limit 查看更多；unread_only=true 只看未读；用 refs/repo/role 收窄范围）`,
              ]
            : []),
          '',
          ...list.map((m) => formatMessage(m)),
        ].join('\n');
      },
    },
    {
      name: 'read_message',
      description: '读取一条消息并标记为已读。',
      roles: READ_ROLES,
      schema: { id: z.string() },
      handler: (args, ctx) => {
        const m = ctx.wf.msgs.get(String(args.id));
        if (!m) return err(`找不到消息 ${args.id}`);
        assertCanQuery(ctx, m.to);
        const updated = ctx.wf.msgs.markRead(m.id)!;
        return formatMessage(updated, { full: true });
      },
    },
    {
      name: 'ack_message',
      description: '确认已处理一条消息（ack）。blocking 消息 ack 后才会解除拦截。',
      roles: READ_ROLES,
      schema: { id: z.string(), note: z.string().optional() },
      handler: (args, ctx) => {
        const m = ctx.wf.msgs.get(String(args.id));
        if (!m) return err(`找不到消息 ${args.id}`);
        assertCanQuery(ctx, m.to);
        const updated = ctx.wf.msgs.ack(m.id, args.note as string | undefined)!;
        const replied = ctx.wf.replyDelivery(updated);
        logEvent(ctx.wf.root, {
          role: ctx.role,
          tool: 'message_ack',
          repo: m.repo,
          ok: true,
          detail: { message: m.id, orca_reply: replied },
        });
        return `已 ack ${updated.id}（${updated.status}）${updated.blocking ? '，blocking 已解除' : ''}${replied ? '，已回复 Orca' : ''}`;
      },
    },
    {
      name: 'wait_message',
      description:
        '长轮询等待新消息（默认 30s，最长 120s）。收到后自动标记已读。适合空闲的 plan/todo 会话。',
      roles: READ_ROLES,
      schema: {
        role: z.enum(['main', 'plan', 'todo', 'ops', 'test', 'user']).optional(),
        repo: z.string().optional(),
        timeout_ms: z.number().optional(),
        milestone: z.string().optional().describe('todo lane 的里程碑 id（如 M3）'),
      },
      handler: async (args, ctx) => {
        const target = args.role
          ? resolveActor(
              String(args.role),
              args.repo as string | undefined,
              ctx,
              args.milestone as string | undefined,
            )
          : meActor(ctx);
        assertCanQuery(ctx, target);
        if (ctx.wf.orcaIsEnabled()) {
          ctx.wf.deliverPending(target);
          const [next] = ctx.wf.msgs.forActor(target, { unreadOnly: true, limit: 1 });
          if (next) {
            const read = ctx.wf.msgs.markRead(next.id)!;
            return `收到消息：\n${formatMessage(read, { full: true })}`;
          }
          return (
            'Orca 模式：不要用 wait_message 长轮询（会让 Orca 邮件等到本轮结束）。' +
            'Orca 会唤醒空闲会话；收到通知后用 inbox/read_message/ack_message 处理。'
          );
        }
        const timeout = Math.min(Number(args.timeout_ms ?? 30_000), 120_000);
        const deadline = Date.now() + timeout;
        ctx.wf.msgs.ping(target);
        while (Date.now() < deadline) {
          ctx.wf.msgs.expireDue();
          ctx.wf.msgs.promoteQueued(target);
          const [next] = ctx.wf.msgs.forActor(target, { unreadOnly: true, limit: 1 });
          if (next) {
            const read = ctx.wf.msgs.markRead(next.id)!;
            return `收到消息：\n${formatMessage(read, { full: true })}`;
          }
          await new Promise((r) => setTimeout(r, 500));
        }
        return `timeout: ${actorKey(target)} 在 ${Math.round(timeout / 1000)}s 内没有新消息。`;
      },
    },
    {
      name: 'broadcast',
      description: '向所有 plan/todo 广播 alert（仅 main）。',
      roles: ['main'],
      schema: {
        kind: z.literal('alert').default('alert'),
        subject: z.string(),
        body: z.string().optional(),
        refs: z.record(z.string(), z.string()).optional(),
      },
      handler: (args, ctx) => {
        const baseTargets: Actor[] = ctx.wf.cfg.repos.flatMap((r): Actor[] =>
          ctx.wf.repoIsOps(r.id)
            ? [{ role: 'ops' as const, repo: r.id }]
            : [
                { role: 'plan' as const, repo: r.id },
                { role: 'todo' as const, repo: r.id },
                ...(ctx.wf.lanes.active(r.id).some((l) => l.actor.startsWith('test@'))
                  ? [{ role: 'test' as const, repo: r.id }]
                  : []),
              ],
        );
        const targets = baseTargets.flatMap((t) => ctx.wf.fanoutTargets(t));
        const msgs = ctx.wf.msgs.emit({
          from: meActor(ctx),
          to: targets,
          kind: 'alert',
          subject: String(args.subject),
          body: args.body ? String(args.body) : '',
          refs: (args.refs as Record<string, string>) || {},
          idempotencyBase: `broadcast:${Date.now()}`,
        });
        let delivered = 0;
        for (const m of msgs) {
          if (ctx.wf.deliverMessage(m)?.state === 'delivered') delivered++;
        }
        return `已广播 ${msgs.length} 条（Orca 送达 ${delivered}）：${msgs.map((m) => m.id).join(', ')}`;
      },
    },
    {
      name: 'presence',
      description: '登记/查看 agent 在线状态。',
      roles: READ_ROLES,
      schema: { session: z.string().optional() },
      handler: (args, ctx) => {
        ctx.wf.msgs.ping(meActor(ctx), args.session as string | undefined);
        const list = ctx.wf.msgs.presence();
        if (!list.length) return '没有 presence 记录。';
        return list
          .map(
            (p) =>
              `${p.online ? '●' : '○'} ${actorKey(p.actor)}  ${p.last_seen}` +
              (p.session ? `  [${p.session}]` : ''),
          )
          .join('\n');
      },
    },
    {
      name: 'escalate',
      description: '把一条告警升级给 main（并记录原因）。',
      roles: READ_ROLES,
      schema: { id: z.string(), reason: z.string() },
      handler: (args, ctx) => {
        const target = ctx.wf.msgs.get(String(args.id));
        if (!target) return err(`找不到消息 ${args.id}`);
        const me = meActor(ctx);
        if (!sameActor(target.to, me) && me.role !== 'main' && me.role !== 'user') {
          return err('只能升级发给你的消息');
        }
        const m = ctx.wf.msgs.escalate(String(args.id), String(args.reason), me);
        if (!m) return err(`找不到消息 ${args.id}`);
        return `已升级 ${args.id} → ${m.id}（→ main）`;
      },
    },
    {
      name: 'milestone_claim',
      description: '领取一个 M，状态 todo_ready → implementing。',
      roles: ['todo', 'ops', 'main'],
      schema: { milestone: msParam, repo: repoParam },
      handler: (args, ctx) => {
        const repo = requireRepo(args, ctx);
        const m = ctx.wf.claim(repo, String(args.milestone), ctx.role);
        return `${m.id} 进入 implementing。只按 TODO 改；有歧义先 ask（to: PLAN）。`;
      },
    },
    {
      name: 'milestone_complete',
      description: '实现完成，状态 implementing → review。要求至少一条证据。',
      roles: ['todo', 'ops', 'main'],
      schema: { milestone: msParam, repo: repoParam },
      handler: (args, ctx) => {
        const repo = requireRepo(args, ctx);
        const m = ctx.wf.complete(repo, String(args.milestone), ctx.role);
        return `${m.id} 进入 review，等待 PLAN agent 验收。${m.evidence.length} 条证据。`;
      },
    },
    {
      name: 'evidence_run',
      description:
        '运行测试、构建或只读检查并自动记录证据（退出码、SHA、tree oid、输出）。禁止用于 ssh/部署/重启/回滚（会被拒绝）；运维变更走 ops_request → main/user 批准 → ops_apply，事故用 incident_open。',
      roles: ['todo', 'plan', 'ops', 'main', 'test'],
      schema: {
        command: z.string().describe('要执行的命令，如 cargo test --workspace --locked'),
        milestone: msParam,
        repo: repoParam,
        cwd: z.string().optional().describe('相对仓库根目录的工作目录'),
        timeout_ms: z.number().optional(),
      },
      handler: async (args, ctx) => {
        const repo = requireRepo(args, ctx);
        const r = await ctx.wf.runEvidence({
          repoId: repo,
          milestone: String(args.milestone),
          command: String(args.command),
          role: ctx.role,
          cwd: args.cwd as string | undefined,
          timeoutMs: args.timeout_ms as number | undefined,
        });
        return [
          `${r.id} exit=${r.exitCode} head=${r.head} tree=${r.tree || '(clean)'} dirty=${r.dirty}`,
          `已写入 ${r.evidenceFile}（TODO 不改动）`,
          ...(r.handoffFile ? [`TDD handoff: ${r.handoffFile}`] : []),
          ...r.handoffWarnings.map((w) => `注意：${w}`),
          '',
          r.output ? r.output.slice(-2000) : '(no output)',
        ].join('\n');
      },
    },
    {
      name: 'milestone_accept',
      description: 'PLAN/主 agent 验收 M（需处于 review 且有成功证据）。实现者不能自验。',
      roles: ['plan', 'main'],
      schema: {
        milestone: msParam,
        repo: repoParam,
        note: z.string().optional(),
        force: z.boolean().optional().describe('跳过状态/证据检查（仅限明确授权）'),
      },
      handler: (args, ctx) => {
        const repo = requireRepo(args, ctx);
        const m = ctx.wf.accept(repo, String(args.milestone), ctx.role, {
          note: args.note as string | undefined,
          force: Boolean(args.force),
        });
        return `${m.id} 已验收。受验 SHA ${m.sha ?? '?'}。下一步由用户 review diff 后批准提交。`;
      },
    },
    {
      name: 'milestone_reject',
      description: 'PLAN/主 agent 打回 M，必须给具体原因。',
      roles: ['plan', 'main'],
      schema: { milestone: msParam, reason: z.string(), repo: repoParam },
      handler: (args, ctx) => {
        const repo = requireRepo(args, ctx);
        const m = ctx.wf.reject(repo, String(args.milestone), ctx.role, String(args.reason));
        return `${m.id} 已打回。原因已写入 TODO 的「验收记录」。`;
      },
    },
    {
      name: 'scope_check',
      description: '检查当前改动是否越界：TODO 声明的「影响文件」+（todo/ops 角色）ACL。',
      roles: READ_ROLES,
      schema: {
        milestone: msParam.optional(),
        repo: repoParam,
        as_role: z
          .enum(['todo', 'ops', 'test', 'plan', 'main'])
          .optional()
          .describe('按哪个角色检查 ACL；默认实现者(todo)，PLAN 验收时用这个看实现方视角'),
      },
      handler: (args, ctx) => {
        const repo = requireRepo(args, ctx);
        const asRole =
          (args.as_role as Role | undefined) ||
          (ctx.role === 'todo' || ctx.role === 'ops' || ctx.role === 'test' ? ctx.role : 'plan');
        const r = ctx.wf.scopeCheck(repo, args.milestone as string | undefined, asRole, {
          enforceAcl: asRole === 'todo' || asRole === 'ops' || asRole === 'test',
        });
        const lines = [
          `${r.pass ? 'PASS' : 'FAIL'} ${r.repo}${r.milestone ? '/' + r.milestone : ''}`,
          `改动 ${r.changed.length} 个文件:`,
          ...r.changed.map((f) => `  - ${f}`),
          `影响文件清单: ${r.allowedFiles.length ? r.allowedFiles.join(', ') : '(未声明，仅按 ACL)'}`,
        ];
        if (r.violations.length) {
          lines.push('', '违规:');
          for (const v of r.violations) lines.push(`  ✗ ${v.file}: ${v.reason}`);
        }
        if (r.warnings.length) {
          lines.push('', '提示:');
          for (const w of r.warnings) lines.push(`  ! ${w}`);
        }
        return lines.join('\n');
      },
    },
    {
      name: 'commit_request',
      description:
        '请求提交：校验 scope 后生成一次性审批 id，由 main/user 批准（main 可自批）。可选 files 只提交所选路径；多个请求可同时存在。',
      roles: ['main', 'plan', 'todo', 'ops', 'user'],
      schema: {
        message: z.string().describe('commit message'),
        repo: repoParam,
        milestone: msParam.optional().describe('要提交的里程碑；默认取已验收待提交的 M'),
        files: z
          .array(z.string())
          .optional()
          .describe('只包含这些仓库相对路径；省略则提交全部改动'),
      },
      handler: (args, ctx) => {
        const repo = commitRepo(args, ctx);
        if (
          ctx.role === 'main' &&
          ctx.domain &&
          !canMainActOnRepo(ctx.wf.cfg.orca, meActor(ctx), repo)
        ) {
          return err(`域 main@${ctx.domain} 不能在 ${repo} 请求提交；${repo} 不在本域`);
        }
        const r = ctx.wf.requestCommit({
          repoId: repo,
          message: String(args.message),
          role: ctx.role,
          milestone: args.milestone as string | undefined,
          files: Array.isArray(args.files) ? (args.files as string[]) : undefined,
        });
        return [
          `审批已创建: ${r.approval.id}`,
          `仓库: ${repo}  文件: ${r.files.length}`,
          '',
          r.diffStat,
          '',
          `请 main/user 执行: mpt-workflow approve ${r.approval.id}（或调用 approve_commit）`,
          '（或在前端看板点“批准提交”）批准后再调用 commit。',
        ].join('\n');
      },
    },
    {
      name: 'commit',
      description: '使用已批准的审批执行本地 commit；不会 push。',
      roles: ['main', 'plan', 'todo', 'ops', 'user'],
      schema: {
        approval: z.string(),
        repo: repoParam,
        dry_run: z.boolean().optional(),
      },
      handler: (args, ctx) => {
        const repo = commitRepo(args, ctx);
        if (
          ctx.role === 'main' &&
          ctx.domain &&
          !canMainActOnRepo(ctx.wf.cfg.orca, meActor(ctx), repo)
        ) {
          return err(`域 main@${ctx.domain} 不能提交 ${repo}；${repo} 不在本域`);
        }
        if (ctx.lane) {
          const a = ctx.wf.approvalFor(String(args.approval));
          const laneBound = ctx.repo ? ctx.wf.laneFor(ctx.repo, ctx.lane) : null;
          if (laneBound || a?.lane_milestone) {
            if (!a?.lane_milestone || a.lane_milestone !== ctx.lane) {
              return err(
                `当前会话绑定 lane ${ctx.lane}，只能执行该 lane 的提交` +
                  (a?.lane_milestone ? `（${a.id} 属于 ${a.lane_milestone}）` : ''),
              );
            }
          } else if (a?.milestone && a.milestone !== ctx.lane) {
            return err(
              `当前会话绑定 ${ctx.lane}，只能执行该里程碑的提交（${a.id} 属于 ${a.milestone}）`,
            );
          }
        }
        const r = ctx.wf.commitApproved({
          repoId: repo,
          approvalId: String(args.approval),
          role: ctx.role,
          dryRun: Boolean(args.dry_run),
        });
        if ('dryRun' in r) return `dry-run: ${JSON.stringify(r, null, 2)}`;
        return `已提交 ${repo} @ ${r.head}\n${r.message}`;
      },
    },
    {
      name: 'commit_approvals',
      description: '列出待批准的 commit 请求（main/user）。',
      roles: ['main', 'user'],
      schema: {},
      handler: (_args, ctx) => {
        const open = ctx.wf
          .approvals()
          .filter((a) => !a.used_at && !a.canceled_at && !a.superseded_at)
          .filter(
            (a) =>
              !(ctx.role === 'main' && ctx.domain) ||
              canMainActOnRepo(ctx.wf.cfg.orca, meActor(ctx), a.repo),
          );
        const live: typeof open = [];
        const stale: typeof open = [];
        for (const a of open) {
          if (ctx.wf.approvalProblem(a)) stale.push(a);
          else live.push(a);
        }
        const lines: string[] = [];
        if (live.length) {
          for (const a of live) {
            const state = a.approved_at ? '[已批准待提交]' : '[待批]';
            lines.push(
              `${a.id} ${state} ${a.repo}${a.milestone ? `/${a.milestone}` : ''} · ${a.message.split('\n')[0].slice(0, 100)}`,
            );
          }
        } else {
          lines.push('没有可批准的提交。');
        }
        if (stale.length) {
          lines.push(
            `另有 ${stale.length} 条失效审批（已提交/工作区已变化）。用 mpt-workflow approvals --cleanup 清理。`,
          );
        }
        return lines.join('\n');
      },
    },
    {
      name: 'approve_commit',
      description: '批准一个或多个 commit 请求（main/user；main 可自批）。批准后调用 commit 执行。',
      roles: ['main', 'user'],
      schema: {
        approval: z.string().optional().describe('单个审批 id'),
        approvals: z.array(z.string()).optional().describe('批量审批 id'),
      },
      handler: (args, ctx) => {
        const ids = Array.isArray(args.approvals)
          ? (args.approvals as string[])
          : args.approval
            ? [String(args.approval)]
            : [];
        if (!ids.length) return err('需要 approval 或 approvals');
        if (ctx.role === 'main' && ctx.domain) {
          const byId = new Map(ctx.wf.approvals().map((a) => [a.id, a]));
          const bad = ids.filter((id) => {
            const a = byId.get(id);
            return !a || !a.repo || !canMainActOnRepo(ctx.wf.cfg.orca, meActor(ctx), a.repo);
          });
          if (bad.length) {
            return err(
              `域 main@${ctx.domain} 只能批准本域仓库的提交；以下审批不在本域或不存在: ${bad.join(', ')}`,
            );
          }
        }
        return ctx.wf
          .approveMany(ids, ctx.role)
          .map((r) => (r.ok ? `已批准 ${r.id}` : `失败 ${r.id}: ${r.error}`))
          .join('\n');
      },
    },
    {
      name: 'commit_whitelist',
      description:
        '查看或编辑伞仓(root)提交白名单；仅 main/user 可编辑。受保护路径（.git/.claude/.mcp.json/runtime）始终拒绝。',
      roles: ['main', 'user'],
      schema: {
        action: z
          .enum(['list', 'add', 'remove', 'set'])
          .optional()
          .describe('list（默认）查看；add/remove/set 编辑'),
        paths: z
          .array(z.string())
          .optional()
          .describe('要添加/删除/替换的仓库相对 glob，例如 docs/**、release/**'),
      },
      handler: (args, ctx) => {
        const action = String(args.action || 'list');
        if (action !== 'list') {
          const denied = denyDomainMain(ctx, '编辑伞仓提交白名单');
          if (denied) return denied;
        }
        const current = ctx.wf.rootCommitAllow();
        const paths = args.paths as string[] | undefined;
        if (action === 'list') {
          return [
            '伞仓提交白名单（main/user 可编辑）:',
            ...(current.length ? current.map((p) => `- ${p}`) : ['- （空，伞仓将无法提交）']),
            '受保护路径始终拒绝: .git/**、.claude/**、.mcp.json、.workflow/runtime/**',
          ].join('\n');
        }
        if (!Array.isArray(paths)) return err('编辑白名单需要 paths 数组');
        if (action !== 'set' && !paths.length) return err(`${action} 需要至少一个路径`);
        const next =
          action === 'add'
            ? [...new Set([...current, ...paths])]
            : action === 'remove'
              ? current.filter((p) => !paths.includes(p))
              : paths;
        ctx.wf.setRootCommitAllow(next, ctx.role);
        return [
          `伞仓提交白名单已更新（${action}）:`,
          ...(next.length ? next.map((p) => `- ${p}`) : ['- （空）']),
        ].join('\n');
      },
    },
    {
      name: 'markdown_allow',
      description:
        '查看 Markdown 白名单，或申请 30 分钟写权限/白名单变更；仅 main/user。白名单变更需用户单独批准后生效。',
      roles: ['main', 'user'],
      schema: {
        action: z
          .enum(['list', 'request-write', 'request-whitelist'])
          .optional()
          .describe(
            'list（默认）查看；request-write 申请单文件写权限；request-whitelist 申请白名单变更',
          ),
        repo: repoParam,
        paths: z
          .array(z.string())
          .optional()
          .describe('write：仓库相对 .md 路径；whitelist：仓库相对 glob'),
        whitelist_action: z
          .enum(['add', 'remove', 'set'])
          .optional()
          .describe('白名单变更方式，默认 add'),
        reason: z.string().optional().describe('为什么需要这次权限'),
      },
      handler: (args, ctx) => {
        const action = String(args.action || 'list');
        if (action !== 'list') {
          const denied = denyDomainMain(ctx, '申请或修改 Markdown 权限');
          if (denied) return denied;
        }
        if (action === 'list') {
          const globs = ctx.wf.mainMarkdownAllow();
          const pending = ctx.wf
            .markdownRequests()
            .filter((r) => ['pending', 'approved'].includes(markdownRequestState(r)));
          return [
            `Markdown 白名单（${globs.length} 条）:`,
            ...(globs.length ? globs.map((g) => `- ${g}`) : ['- （空）']),
            '',
            '进行中的申请:',
            ...(pending.length
              ? pending.map(
                  (r) =>
                    `${r.id} [${markdownRequestState(r)}] ${r.kind === 'write' ? `${r.repo}: ` : ''}${r.paths.join(', ')}`,
                )
              : ['- 无']),
          ].join('\n');
        }
        const paths = (args.paths as string[] | undefined) ?? [];
        const reason = String(args.reason ?? '').trim();
        if (action === 'request-write') {
          const repo = requireRepo(args, ctx);
          const rec = ctx.wf.requestMarkdown({
            kind: 'write',
            repoId: repo,
            paths,
            reason,
            role: ctx.role,
          });
          return [
            `已创建 Markdown 写审批: ${rec.id}`,
            `仓库: ${repo}`,
            `路径: ${rec.paths.join(', ')}`,
            `请用户执行: mpt-workflow markdown-approve ${rec.id}`,
            '批准后 30 分钟内可写这些文件；最终提交仍需 commit 审批。',
          ].join('\n');
        }
        if (action === 'request-whitelist') {
          const rec = ctx.wf.requestMarkdown({
            kind: 'whitelist',
            paths,
            whitelistAction: (args.whitelist_action as 'add' | 'remove' | 'set') || 'add',
            reason,
            role: ctx.role,
          });
          return [
            `已创建 Markdown 白名单审批: ${rec.id}`,
            `变更: ${rec.whitelist_action ?? 'add'} ${rec.paths.join(', ')}`,
            `请用户执行: mpt-workflow markdown-approve ${rec.id}`,
            '批准后写入 program.yaml；root 提交时仍会显示配置 diff。',
          ].join('\n');
        }
        return err(`未知 action ${action}`);
      },
    },
    {
      name: 'orca_request',
      description:
        '申请一次直接执行被 Orca CLI 守卫拦截的命令（例外审批）。由 main/user 批准后 30 分钟内可原样执行该命令；普通消息/生命周期仍优先走 mpt 工具。',
      roles: READ_ROLES,
      schema: {
        command: z.string().describe('要执行的完整 Orca CLI 命令（原样，审批人 review）'),
        reason: z.string().describe('为什么必须直接调用 Orca；说明 mpt 工具为什么不能完成'),
      },
      handler: (args, ctx) => {
        const command = String(args.command ?? '').trim();
        const reason = String(args.reason ?? '').trim();
        if (!command || !reason) return err('需要 command 和 reason');
        const rec = ctx.wf.requestOrca({
          command,
          reason,
          role: ctx.role,
          repo: ctx.repo ?? undefined,
        });
        return [
          `已创建 Orca 例外申请: ${rec.id}`,
          `命令: ${rec.command}`,
          `理由: ${rec.reason}`,
          `批准: main 调用 orca_approve(approval="${rec.id}")，或用户执行 mpt-workflow orca-approve ${rec.id}`,
          '批准后 30 分钟内可原样执行该命令；通知审批人请用 send_message（按阶梯）。',
        ].join('\n');
      },
    },
    {
      name: 'orca_approvals',
      description: '列出 Orca CLI 例外申请及状态（pending/approved/expired/canceled）。',
      roles: READ_ROLES,
      schema: {},
      handler: (_args, ctx) => {
        const list = ctx.wf.orcaRequests();
        if (!list.length) return '没有 Orca 例外申请。';
        return list
          .map((r) => {
            const state = orcaRequestState(r);
            const meta = [
              `${r.id} [${state}] ${r.requested_by}${r.repo ? `@${r.repo}` : ''}`,
              `命令: ${r.command}`,
              `理由: ${r.reason}`,
              r.approved_by ? `approved_by=${r.approved_by}` : '',
              r.grant_expires_at ? `有效至=${r.grant_expires_at}` : '',
              r.used_at ? `used_at=${r.used_at}` : '',
            ].filter(Boolean);
            return meta.join(' · ');
          })
          .join('\n');
      },
    },
    {
      name: 'orca_approve',
      description:
        '批准一个 Orca CLI 例外申请（main/user）；批准后该命令 30 分钟内可通过 hook 与 evidence_run。',
      roles: ['main', 'user'],
      schema: {
        approval: z.string().describe('Orca 例外申请 id（可用唯一前缀）'),
      },
      handler: (args, ctx) => {
        const id = String(args.approval ?? '').trim();
        if (!id) return err('需要 approval');
        const rec = ctx.wf.approveOrca(id, ctx.role);
        return `已批准 Orca 例外 ${rec.id}（至 ${rec.grant_expires_at}）：${rec.command}`;
      },
    },
    {
      name: 'ops_request',
      description:
        '请求一次运维操作（部署/重启/回滚）。由 main/user 批准（main 可自批）；evidence_run/Bash 的远端变更会被拒绝。read_only=true 的只读/预检/验证命令通过静态校验后自动批准（无需等待审批，仍可被 main/user 取消）；返回 op id 后用 ops_apply 执行。',
      roles: ['todo', 'ops', 'main'],
      schema: {
        target: z.string().describe('目标环境/主机，例如 staging / prod / host-1'),
        command: z.string().describe('要执行的完整 shell 命令（用户会在看板 review）'),
        summary: z
          .string()
          .optional()
          .describe('用一句话说明命令做什么、影响什么；批准页会突出显示'),
        reason: z.string().describe('为什么现在执行；批准的依据'),
        artifact: z.string().optional().describe('artifact 路径和/或 SHA256'),
        rollback: z.string().optional().describe('回滚命令/方案'),
        repo: repoParam,
        timeout_ms: z.number().optional().describe('超时，默认 10 分钟，最大 1 小时'),
        resources: z
          .array(z.string())
          .optional()
          .describe(
            '短资源键（默认 target），如 host:leaf / path:/... / dataset:cn / svc:name；避免长句说明。与活跃 ops 资源重叠时，main 批准必须显式确认可并行',
          ),
        read_only: z
          .boolean()
          .optional()
          .describe(
            '命令只读（如 shasum/stat/只读 ssh/python --dry-run/--check）；通过只读校验后自动批准并跳过资源冲突确认',
          ),
      },
      handler: (args, ctx) => {
        const denied = denyDomainMain(ctx, '请求运维操作');
        if (denied) return denied;
        const repo = requireRepo(args, ctx);
        const a = ctx.wf.requestOps({
          repoId: repo,
          target: String(args.target),
          command: String(args.command),
          reason: String(args.reason),
          role: ctx.role,
          summary: args.summary as string | undefined,
          artifact: args.artifact as string | undefined,
          rollback: args.rollback as string | undefined,
          timeoutMs: args.timeout_ms as number | undefined,
          resources: Array.isArray(args.resources)
            ? (args.resources as unknown[]).map((x) => String(x))
            : undefined,
          readOnly: Boolean(args.read_only),
        });
        const conflicts = ctx.wf.opsConflictsFor(a, { includePending: true });
        const advisory = [...opsRequestAdvisory(a), ...opsResourceAdvisory(a.target, a.resources)];
        return [
          `运维审批已创建: ${a.id}${a.read_only ? '（read_only 已自动批准）' : ''}`,
          `仓库: ${repo}  目标: ${a.target}  过期: ${a.expires_at}`,
          `资源: ${opsResourcesOf(a).join(', ')}`,
          conflicts.length
            ? `注意：与 ${conflicts
                .map((c) => `${c.id}(${c.resources.join('/')})`)
                .join(
                  ', ',
                )} 资源重叠；main 批准时必须显式确认可并行（confirm_parallel=true + parallel_reason）或等对方结束。`
            : '',
          advisory.length
            ? `命令规范提示（不阻止提交）：\n${advisory.map((x) => `  - ${x}`).join('\n')}`
            : '',
          a.summary
            ? `做什么: ${a.summary}`
            : '注意：未提供 summary。看板无法说明命令用途，建议取消后带 summary 重新 request。',
          a.artifact ? `artifact: ${a.artifact}` : '',
          '',
          ...(a.read_only
            ? [
                `read_only=true：已通过只读校验并自动批准（approved_by=${a.approved_by}）。`,
                `直接调用 ops_apply(approval="${a.id}") 执行；main/user 可随时 ops-cancel 取消。`,
              ]
            : a.incident_id
              ? [
                  `事故模式 ${a.incident_id}：已由 main 自动批准（看板显示事故窗口）。`,
                  `直接调用 ops_apply(approval="${a.id}")；事故结束后写 ${`docs/incidents/${a.incident_id}.md`} 并 incident_close。`,
                ]
              : [
                  `请用户执行: mpt-workflow ops-approve ${a.id}`,
                  '（或在前端看板点“批准运维操作”）批准后再调用 ops_apply。',
                ]),
        ]
          .filter(Boolean)
          .join('\n');
      },
    },
    {
      name: 'ops_apply',
      description:
        '执行已批准、未过期、未使用的一次性运维操作；事故自动批准也必须在 open 窗口内。命令在后台运行并实时写日志：默认最多等待 10 秒，长任务会返回 running，用 ops_status 查看进度；自动记录证据到 docs/evidence/OPS.jsonl。',
      roles: ['todo', 'ops', 'main', 'user'],
      schema: {
        approval: z.string().describe('运维审批 id（可用唯一前缀）'),
        repo: repoParam,
        wait_ms: z
          .number()
          .optional()
          .describe('本次同步等待的毫秒数（默认 10000，0 表示立即返回后台任务）'),
      },
      handler: async (args, ctx) => {
        const denied = denyDomainMain(ctx, '执行运维操作');
        if (denied) return denied;
        let repo: string | undefined;
        if (ctx.role === 'todo' || ctx.role === 'ops') {
          if (!ctx.repo) return err('todo 还没有绑定仓库；先 bootstrap(todo, repo)');
          repo = ctx.repo;
          if (args.repo && String(args.repo) !== ctx.repo) {
            return err(`todo 绑定在 ${ctx.repo}，不能执行 ${String(args.repo)} 的运维操作`);
          }
        } else {
          repo = (args.repo as string | undefined) || ctx.repo || undefined;
        }
        const r = await ctx.wf.applyOps({
          id: String(args.approval),
          role: ctx.role,
          repo,
          waitMs: typeof args.wait_ms === 'number' ? args.wait_ms : undefined,
        });
        if (r.running) {
          return [
            `${r.approval.id} 正在后台执行（不要重复 ops_apply）`,
            `目标: ${r.approval.target}`,
            `日志: ${r.logFile}`,
            `用 ops_status(approval="${r.approval.id}") 查看进度；完成后会写回证据。`,
            '',
            r.output ? r.output.slice(-2000) : '(暂时没有输出)',
          ].join('\n');
        }
        return [
          `${r.approval.id} exit=${r.exitCode} head=${r.head} tree=${r.tree || '(clean)'} dirty=${r.dirty}`,
          `目标: ${r.approval.target}`,
          `证据: ${r.evidenceFile}`,
          `日志: ${r.logFile}`,
          '',
          r.output ? r.output.slice(-2000) : '(no output)',
        ].join('\n');
      },
    },
    {
      name: 'ops_status',
      description:
        '查看一次运维执行的实时状态和日志尾部（ops_apply 返回 running 时使用；不会重复执行）。',
      roles: ['todo', 'ops', 'main', 'user'],
      schema: {
        approval: z.string().describe('运维审批 id（可用唯一前缀）'),
        tail_lines: z.number().optional().describe('日志尾部行数提示（默认约 40 行）'),
      },
      handler: (args, ctx) => {
        const lines = typeof args.tail_lines === 'number' ? Math.max(1, args.tail_lines) : 40;
        const r = ctx.wf.opsStatus(String(args.approval), { tailBytes: lines * 400 });
        const j = r.job;
        const out = [
          `${r.approval.id} [${r.state}] ${r.approval.target}`,
          `仓库: ${r.approval.repo} · 日志: ${r.logFile ?? '(未找到)'}`,
          j
            ? `开始: ${j.started_at}${j.finished_at ? ` · 结束: ${j.finished_at}` : ''} · exit=${j.exit_code ?? '?'}${j.pid ? ` · pid=${j.pid}` : ''}`
            : '',
          j?.evidence_file ? `证据: ${j.evidence_file}` : '',
          r.outputTail ? `\n--- 日志尾部 ---\n${r.outputTail.slice(-4000)}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return out;
      },
    },
    {
      name: 'timebox_assign',
      description:
        '上级给下级指派时间盒（时间窗口 + 检查点 + 截止升级）：user→main、main→plan/ops、plan@repo→todo/test@同仓。到检查点/临近截止/超时时由 tick 自动向 owner 推送；下级可用 timebox_request_extension 申请延期。',
      roles: READ_ROLES,
      schema: {
        to: z
          .string()
          .describe(
            '被指派的 agent：main / plan@repo / ops@repo[/Mn] / todo@repo[/Mn] / test@repo[/Mn]',
          ),
        title: z.string().describe('时间盒标题/任务说明'),
        window_min: z.number().describe('时间窗口（分钟，可小数；上限 1440）'),
        checkpoints_min: z
          .array(z.number())
          .optional()
          .describe('检查点（从开始算的分钟偏移）；省略默认 25%/50%/75%'),
        description: z.string().optional(),
        start_at: z.string().optional().describe('ISO 开始时间；省略为立即开始，可排未来窗口'),
        on_miss: z
          .enum(['push_then_escalate', 'none'])
          .optional()
          .describe('默认 push_then_escalate；none 关闭自动推送'),
      },
      handler: (args, ctx) => {
        try {
          const v = ctx.wf.assignTimebox({
            caller: meActor(ctx),
            to: String(args.to),
            title: String(args.title),
            windowMin: Number(args.window_min),
            checkpointsMin: Array.isArray(args.checkpoints_min)
              ? (args.checkpoints_min as unknown[]).map((x) => Number(x))
              : undefined,
            description: typeof args.description === 'string' ? args.description : undefined,
            startAt: typeof args.start_at === 'string' ? args.start_at : undefined,
            onMiss: args.on_miss as 'push_then_escalate' | 'none' | undefined,
          });
          return [
            `时间盒已指派: ${v.id} (${v.assigner.role === 'main' ? 'main' : actorKey(v.assigner)} → ${actorKey(v.owner)})`,
            formatTimeboxDetail(v),
            'tick 会自动按检查点/临近截止/超时推送；下级超长时用 timebox_request_extension 申请。',
          ].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'timebox_status',
      description:
        '查看时间盒：默认列出活跃（含超时/延期申请）；传 id 查看单个详情；all=true 包含已完成/已取消。',
      roles: READ_ROLES,
      schema: {
        id: z.string().optional().describe('时间盒 id 或唯一前缀'),
        all: z.boolean().optional().describe('包含 done/canceled'),
      },
      handler: (args, ctx) => {
        try {
          if (args.id) {
            const v = ctx.wf.getTimebox(String(args.id));
            const health = v.status === 'active' ? ctx.wf.timeboxTickHealth() : null;
            return [formatTimeboxDetail(v), ...(health ? [`WARN: ${health}`] : [])].join('\n');
          }
          const list = ctx.wf.listTimeboxes({ all: Boolean(args.all) });
          if (!list.length) return '没有时间盒。';
          const health = ctx.wf.timeboxTickHealth();
          return [
            ...list.map((v) => formatTimeboxLine(v)),
            ...(health ? [`WARN: ${health}`] : []),
          ].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'timebox_checkin',
      description:
        '时间盒 owner 回报进度/卡点（可带预计还需多少分钟）；会记录到 timebox 推送历史，供上级和看板查看。',
      roles: READ_ROLES,
      schema: {
        id: z.string().describe('时间盒 id'),
        note: z.string().describe('当前进度/卡点'),
        eta_min: z.number().optional().describe('预计还需多少分钟'),
      },
      handler: (args, ctx) => {
        try {
          const v = ctx.wf.checkinTimebox({
            id: String(args.id),
            caller: meActor(ctx),
            note: String(args.note),
            etaMin: args.eta_min === undefined ? undefined : Number(args.eta_min),
          });
          return [`已记录回报：${v.id}`, formatTimeboxLine(v)].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'timebox_request_extension',
      description:
        '下级（时间盒 owner）预期长任务会超长时，向上级（assigner）申请延期并说明原因；等待上级用 timebox_approve_extension 批准/拒绝。',
      roles: READ_ROLES,
      schema: {
        id: z.string().describe('时间盒 id'),
        minutes: z.number().describe('申请延长的分钟数'),
        reason: z.string().describe('为什么需要延长'),
      },
      handler: (args, ctx) => {
        try {
          const v = ctx.wf.requestTimeboxExtension({
            id: String(args.id),
            caller: meActor(ctx),
            minutes: Number(args.minutes),
            reason: String(args.reason),
          });
          return [
            `已提交延期申请：+${v.extension_request?.minutes ?? args.minutes} 分钟（等待 ${actorKey(v.assigner)} 批准）`,
            formatTimeboxLine(v),
          ].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'timebox_approve_extension',
      description:
        '上级（assigner 或其上级/user）批准或拒绝下级的延期申请；批准后自动延长 due_at 并通知 owner。Web 看板上的批准/拒绝对应同一个操作。',
      roles: READ_ROLES,
      schema: {
        id: z.string().describe('时间盒 id'),
        approved: z.boolean().describe('true=批准，false=拒绝'),
        note: z.string().optional().describe('给下级的说明/理由'),
      },
      handler: (args, ctx) => {
        try {
          const v = ctx.wf.approveTimeboxExtension({
            id: String(args.id),
            caller: meActor(ctx),
            approved: Boolean(args.approved),
            note: typeof args.note === 'string' ? args.note : undefined,
          });
          return [
            `${v.id} 延期申请${args.approved ? '已批准' : '已拒绝'}`,
            formatTimeboxLine(v),
          ].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'timebox_extend',
      description:
        '上级直接延长/调整时间盒窗口（类似审批通过但无需已有申请）；会重置临近截止/超时提醒并通知 owner。',
      roles: READ_ROLES,
      schema: {
        id: z.string().describe('时间盒 id'),
        minutes: z.number().describe('增加多少分钟'),
        reason: z.string().optional(),
      },
      handler: (args, ctx) => {
        try {
          const v = ctx.wf.extendTimebox({
            id: String(args.id),
            caller: meActor(ctx),
            minutes: Number(args.minutes),
            reason: typeof args.reason === 'string' ? args.reason : undefined,
          });
          return [`已延长 ${args.minutes} 分钟`, formatTimeboxLine(v)].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'timebox_push',
      description:
        '立即催办时间盒 owner（通过 Orca 发送高优先级提醒并记录在推送日志）；Web 看板的“催一下”对应同一个操作。',
      roles: READ_ROLES,
      schema: {
        id: z.string().describe('时间盒 id'),
        note: z.string().optional().describe('催促内容'),
      },
      handler: (args, ctx) => {
        try {
          const v = ctx.wf.pushTimebox({
            id: String(args.id),
            caller: meActor(ctx),
            note: typeof args.note === 'string' ? args.note : undefined,
          });
          return [`已催办：${actorKey(v.owner)}`, formatTimeboxLine(v)].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'timebox_done',
      description: '标记时间盒完成（owner 或上级/user）；记录实际用时/提前完成并停止自动提醒。',
      roles: READ_ROLES,
      schema: {
        id: z.string().describe('时间盒 id'),
        note: z.string().optional(),
      },
      handler: (args, ctx) => {
        try {
          const v = ctx.wf.doneTimebox({
            id: String(args.id),
            caller: meActor(ctx),
            note: typeof args.note === 'string' ? args.note : undefined,
          });
          return [`已完成 ${v.id} · ${formatTimeboxLine(v)}`].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'timebox_cancel',
      description: '取消时间盒（上级/assigner/user）；通知 owner 并停止自动提醒。',
      roles: READ_ROLES,
      schema: {
        id: z.string().describe('时间盒 id'),
        reason: z.string().optional(),
      },
      handler: (args, ctx) => {
        try {
          const v = ctx.wf.cancelTimebox({
            id: String(args.id),
            caller: meActor(ctx),
            reason: typeof args.reason === 'string' ? args.reason : undefined,
          });
          return [`已取消 ${v.id}`, formatTimeboxLine(v)].join('\n');
        } catch (e) {
          return err((e as Error).message);
        }
      },
    },
    {
      name: 'ops_approvals',
      description:
        '列出运维审批及其状态（pending/approved/running/expired/used/canceled）；read_only 表示自动批准的只读命令。默认只显示 active + 最近 10 条历史；all=true 查看全部。',
      roles: ['todo', 'ops', 'main', 'user'],
      schema: {
        all: z.boolean().optional().describe('包含全部历史审批（默认 active + 最近 10 条）'),
      },
      handler: (args, ctx) => {
        ctx.wf.reconcileOpsJobs();
        const all = ctx.wf.opsApprovals();
        if (!all.length) return '没有运维审批。';
        const showAll = Boolean(args.all);
        const active = all.filter((a) => opsApprovalPendingOrActive(a));
        const recent = all.filter((a) => !active.includes(a)).slice(0, 10);
        const list = showAll ? all : [...active, ...recent];
        const lines = list.map((a) => {
          const inFlight = opsInFlight(a);
          const state = inFlight ? 'running' : opsApprovalState(a);
          const what = a.summary || a.command.split('\n')[0].slice(0, 120);
          const resources = opsResourcesOf(a).join(', ');
          const conflicts = ctx.wf.opsConflictsFor(a, { includePending: true });
          const conflictText = conflicts.length
            ? ` · 资源冲突: ${conflicts.map((c) => `${c.id}(${c.resources.join('/')})`).join(', ')}`
            : '';
          const confirmed = a.parallel_confirmed_at
            ? ` · 已确认并行 by ${a.parallel_confirmed_by ?? '?'}${a.parallel_confirm_reason ? `: ${a.parallel_confirm_reason}` : ''}`
            : '';
          return `${a.id} [${state}${a.read_only ? ',read_only' : ''}] ${a.target} (${resources}) · ${a.requested_by} · ${what}${conflictText}${confirmed}`;
        });
        if (!showAll && all.length > list.length) {
          lines.push(`… 另有 ${all.length - list.length} 条历史审批未显示（all=true 查看全部）`);
        }
        return lines.join('\n');
      },
    },
    {
      name: 'ops_approve',
      description:
        '批准一个或多个运维请求（main/user；main 可自批）。资源与活跃运维重叠时默认拒绝；确认部署不会互相影响后传 confirm_parallel=true + parallel_reason 批准并行。批准后调用 ops_apply 执行。',
      roles: ['main', 'user'],
      schema: {
        approval: z.string().optional().describe('单个运维审批 id'),
        approvals: z.array(z.string()).optional().describe('批量运维审批 id'),
        confirm_parallel: z
          .boolean()
          .optional()
          .describe('main 已确认与活跃 ops 资源重叠但不会互相影响，允许并行'),
        parallel_reason: z
          .string()
          .optional()
          .describe('确认并行时的理由（会写入审批记录；confirm_parallel=true 时必填）'),
      },
      handler: (args, ctx) => {
        const denied = denyDomainMain(ctx, '批准运维请求');
        if (denied) return denied;
        const ids = Array.isArray(args.approvals)
          ? (args.approvals as string[])
          : args.approval
            ? [String(args.approval)]
            : [];
        if (!ids.length) return err('需要 approval 或 approvals');
        const byId = new Map(ctx.wf.opsApprovals().map((a) => [a.id, a]));
        const items = ids.map((id) => ({ id, hash: byId.get(id)?.content_hash }));
        return ctx.wf
          .approveOpsMany(items, ctx.role, {
            confirmParallel: Boolean(args.confirm_parallel),
            parallelReason:
              typeof args.parallel_reason === 'string' ? args.parallel_reason : undefined,
          })
          .map((r) => (r.ok ? `已批准 ${r.id}` : `失败 ${r.id}: ${r.error}`))
          .join('\n');
      },
    },
    {
      name: 'incident_open',
      description:
        '开启开发/运维事故窗口（main/user）。窗口内 main 的 ops_request 自动批准；必须写 docs/incidents/ 并在 close 前通过校验。',
      roles: ['main', 'user'],
      schema: {
        kind: z.enum(['dev', 'ops']).describe('事故类型'),
        summary: z.string().describe('一句话事故摘要'),
        severity: z.string().optional().describe('严重级别，例如 sev1/sev2'),
        ttl_minutes: z.number().optional().describe('窗口时长，默认 120 分钟，最大 480'),
      },
      handler: (args, ctx) => {
        const denied = denyDomainMain(ctx, '开启事故窗口');
        if (denied) return denied;
        const inc = ctx.wf.openIncident({
          kind: args.kind as 'dev' | 'ops',
          summary: String(args.summary),
          severity: args.severity ? String(args.severity) : undefined,
          role: ctx.role,
          ttlMinutes: args.ttl_minutes as number | undefined,
        });
        return [
          `事故已开启: ${inc.id}（${inc.kind}）`,
          `窗口至: ${inc.expires_at}`,
          `事故文档: ${inc.doc_path}`,
          '窗口内 main 的 ops_request 将自动批准；看板显示事故窗口，可 incident_abort 中止。',
        ].join('\n');
      },
    },
    {
      name: 'incident_status',
      description: '列出事故窗口及状态（open/closed/aborted/expired）。',
      roles: READ_ROLES,
      schema: {},
      handler: (_args, ctx) => {
        const list = ctx.wf.incidents();
        if (!list.length) return '没有事故记录。';
        return list
          .map((i) => {
            const state = incidentState(i);
            return `${i.id} [${state}] ${i.kind} · ${i.summary} · ${i.doc_path}`;
          })
          .join('\n');
      },
    },
    {
      name: 'incident_close',
      description:
        '关闭事故（main/user）。要求 docs/incidents/ 的事故文档包含时间线/根因/操作/证据/回滚/后续且在对应标题下有内容。',
      roles: ['main', 'user'],
      schema: {
        id: z.string().describe('事故 id（可用唯一前缀）'),
        summary: z.string().optional().describe('关闭摘要'),
      },
      handler: (args, ctx) => {
        const inc = ctx.wf.closeIncident(
          String(args.id),
          ctx.role,
          args.summary ? String(args.summary) : undefined,
        );
        return `事故已关闭: ${inc.id}\n文档: ${inc.doc_path}`;
      },
    },
    {
      name: 'incident_abort',
      description: '中止事故窗口（main/user）；主要用于误报或用户叫停。',
      roles: ['main', 'user'],
      schema: {
        id: z.string().describe('事故 id'),
        reason: z.string().optional().describe('中止原因'),
      },
      handler: (args, ctx) => {
        const inc = ctx.wf.abortIncident(
          String(args.id),
          ctx.role,
          args.reason ? String(args.reason) : undefined,
        );
        return `事故已中止: ${inc.id}`;
      },
    },
    {
      name: 'agent_spawn',
      description:
        '通过 Orca 启动受管 worker。main/user 可 spawn 任意角色；plan 只能 spawn 同仓 todo/test；todo/test 必须给 milestone。ops 可用 milestone 作为并行 run 身份（ops@repo/Mn），多个 run 可在 canonical 并行操作。默认使用独立 worktree lane，TDD 按 red→green→verify 交接。',
      roles: ['main', 'plan', 'user'],
      schema: {
        role: z.enum(['plan', 'todo', 'ops', 'test']).describe('要启动的角色'),
        repo: z.string().describe('仓库 id'),
        milestone: z.string().optional().describe('todo/test 的里程碑 id（如 M3）'),
        objective: z.string().optional().describe('本次任务目标/用户决定'),
        worktree: z
          .enum(['current', 'lane'])
          .optional()
          .describe('current=共享工作区；lane=独立 worktree'),
        agent: z.string().optional().describe('Orca agent id，默认 claude'),
        model: z.string().optional(),
        effort: z.string().optional(),
        keep_open: z.boolean().optional(),
        dry_run: z.boolean().optional().describe('只生成 brief，不启动'),
        allow_overlap: z.boolean().optional().describe('允许与活动 lane 的影响文件重叠'),
        tdd_phase: z
          .enum(['red', 'green', 'verify', 'commit'])
          .optional()
          .describe('TDD 阶段；test 默认 red/verify，todo 默认 green/commit'),
        handoff_note: z
          .string()
          .optional()
          .describe(
            'plan/main 明确接受 red handoff 之后测试文件被修改的原因；不填则 hash 不一致会拒绝交接',
          ),
        red_reviewed: z
          .boolean()
          .optional()
          .describe(
            'plan/main 已审阅 red handoff；TDD 模式下 agent_spawn(todo, tdd_phase="green") 必须为 true',
          ),
        environment: z
          .string()
          .optional()
          .describe('Orca environment/host；默认 orca.hosts[repo] 或 orca.environment'),
      },
      handler: (args, ctx) => {
        const res = ctx.wf.spawnAgent({
          caller: meActor(ctx),
          role: args.role as 'plan' | 'todo' | 'ops' | 'test',
          repoId: String(args.repo),
          milestone: args.milestone as string | undefined,
          objective: args.objective as string | undefined,
          worktree: args.worktree as 'current' | 'lane' | undefined,
          tddPhase: args.tdd_phase as 'red' | 'green' | 'verify' | 'commit' | undefined,
          handoffNote: args.handoff_note as string | undefined,
          redReviewed: args.red_reviewed === true,
          agent: args.agent as string | undefined,
          model: args.model as string | undefined,
          effort: args.effort as string | undefined,
          keepOpen: args.keep_open as boolean | undefined,
          environment: args.environment as string | undefined,
          dryRun: Boolean(args.dry_run),
          allowOverlap: Boolean(args.allow_overlap),
        });
        const target = `${args.role}@${args.repo}${args.milestone ? `/${args.milestone}` : ''}`;
        if (res.dryRun) {
          return [
            `dry_run：${target}（reservation ${res.reservation.id}）`,
            ...res.warnings.map((w) => `注意：${w}`),
            '',
            res.brief,
          ].join('\n');
        }
        return [
          `已启动 ${target}`,
          res.lane
            ? `lane ${res.lane.lane_id} · ${res.lane.branch} · ${res.lane.worktree_abs}`
            : `worktree ${res.worktree}`,
          res.lane?.dispatch_id ? `dispatch ${res.lane.dispatch_id}` : '',
          `reservation ${res.reservation.id}（子 agent bootstrap 时必须带上）`,
          ...res.warnings.map((w) => `注意：${w}`),
          '',
          '子 agent 会自己 bootstrap；用 agent_status 查看状态。',
        ]
          .filter(Boolean)
          .join('\n');
      },
    },
    {
      name: 'agent_stop',
      description:
        '停止一个受管 Orca worker。main 可停任意下属；plan 只能停自己仓的 todo。手工终端不能从这里关闭。',
      roles: ['main', 'plan', 'user'],
      schema: {
        role: z.enum(['plan', 'todo', 'ops', 'test']).optional(),
        repo: z.string().optional(),
        milestone: z.string().optional(),
        lane: z.string().optional().describe('lane id（可替代 role/repo/milestone）'),
        reason: z.string().optional(),
      },
      handler: (args, ctx) => {
        const res = ctx.wf.agentStop({
          caller: meActor(ctx),
          role: args.role as Role | undefined,
          repoId: args.repo as string | undefined,
          milestone: args.milestone as string | undefined,
          laneId: args.lane as string | undefined,
          reason: args.reason as string | undefined,
        });
        if (res.stopped) {
          return `已停止 ${res.lane?.actor ?? res.lane?.lane_id ?? res.dispatch}${res.lane ? `（lane ${res.lane.lane_id}）` : ''}`;
        }
        if (res.pending) {
          return `直接停止被 Orca 拒绝（跨 Run），已向父 agent 发送停止请求。${res.error ?? ''}`;
        }
        return err(`停止失败：${res.error ?? '未知'}（dispatch ${res.dispatch ?? '-'}）`);
      },
    },
    {
      name: 'agent_status',
      description:
        '查看 Orca 绑定、lane、worker 状态；refresh=true 读取 worker-list；reconcile=true 把 failed/stopped worker 写回 lane、告警 parent 并 release settled worker。',
      roles: READ_ROLES,
      schema: {
        refresh: z.boolean().optional(),
        reconcile: z.boolean().optional().describe('把 worker 失败/停止对账进 lane 并 release'),
      },
      handler: (args, ctx) =>
        ctx.wf.agentStatus(Boolean(args.refresh || args.reconcile), Boolean(args.reconcile)),
    },
    {
      name: 'lane_merge',
      description:
        '把已提交的 lane 分支合并回 canonical（main/user）。local 先 merge --no-commit，跑 TODO 的「回归命令」/「测试命令」，通过才 commit；record 记录外部已合并的 SHA。默认合并成功后自动释放 lane（worktree/worker/终端）；release=false 可保留现场。',
      roles: ['main', 'user'],
      schema: {
        lane: z.string().optional(),
        repo: z.string().optional(),
        milestone: z.string().optional(),
        mode: z.enum(['local', 'record']).optional(),
        merged_sha: z.string().optional(),
        force: z.boolean().optional().describe('跳过回归（仅 main/user，需审计）'),
        release: z.boolean().optional().describe('合并成功后是否自动 lane_release（默认 true）'),
      },
      handler: (args, ctx) => {
        const lane = ctx.wf.laneMerge({
          caller: meActor(ctx),
          laneId: args.lane as string | undefined,
          repoId: args.repo as string | undefined,
          milestone: args.milestone as string | undefined,
          mode: args.mode as 'local' | 'record' | undefined,
          mergedSha: args.merged_sha as string | undefined,
          force: Boolean(args.force),
          release: args.release === undefined ? undefined : Boolean(args.release),
        });
        return `lane ${lane.lane_id} 已合并（${lane.merged_sha?.slice(0, 8) ?? '?'}${
          lane.state === 'released' ? '，worktree 已释放' : ''
        }）`;
      },
    },
    {
      name: 'lane_release',
      description:
        '释放已合并 lane 的 worktree/分支。main/plan/user；活动 lane、未提交改动或有 pending approval 时拒绝（main 可 force）。',
      roles: ['main', 'plan', 'user'],
      schema: {
        lane: z.string().optional(),
        repo: z.string().optional(),
        milestone: z.string().optional(),
        force: z.boolean().optional(),
      },
      handler: (args, ctx) => {
        const lane = ctx.wf.laneRelease({
          caller: meActor(ctx),
          laneId: args.lane as string | undefined,
          repoId: args.repo as string | undefined,
          milestone: args.milestone as string | undefined,
          force: Boolean(args.force),
        });
        return `lane ${lane.lane_id} 已释放`;
      },
    },
    {
      name: 'lane_sync',
      description:
        '把 canonical 的 PLAN/TODO（或指定文件）同步进 lane worktree，解决 expanded TODO 进不了 lane commit 的问题（main/域 main/同仓 plan/user）。',
      roles: ['main', 'plan', 'user'],
      schema: {
        lane: z.string().optional().describe('lane id'),
        repo: z.string().optional(),
        milestone: z.string().optional(),
        files: z
          .array(z.string())
          .optional()
          .describe('要同步的仓库相对路径；默认 canonical PLAN 与当前 milestone TODO'),
      },
      handler: (args, ctx) => {
        const r = ctx.wf.laneSync({
          caller: meActor(ctx),
          laneId: args.lane as string | undefined,
          repoId: args.repo as string | undefined,
          milestone: args.milestone as string | undefined,
          files: Array.isArray(args.files) ? (args.files as string[]) : undefined,
        });
        return [
          `已同步 lane ${r.lane.lane_id}（${r.lane.repo}/${r.lane.milestone}）：` +
            `复制 ${r.copied.length}，未变 ${r.unchanged.length}，缺失 ${r.missing.length}`,
          ...r.copied.map((f) => `  + ${f}`),
          ...r.unchanged.map((f) => `  = ${f}`),
          ...r.missing.map((f) => `  ? ${f}（canonical 不存在）`),
          '文件已写入 lane worktree；由 lane worker 或后续 commit_request 纳入提交。',
        ].join('\n');
      },
    },
    {
      name: 'housekeeping',
      description:
        '清理已完成的工作（main/user）：对账并释放 Orca 孤儿 worker、自动释放已合并 lane 的 worktree/worker/终端、按 GC 规则清理 runtime。默认 dry-run；apply=true 执行。',
      roles: ['main', 'user'],
      schema: {
        apply: z.boolean().optional().describe('true 执行清理；默认 false 只报告'),
      },
      handler: (args, ctx) => {
        const denied = denyDomainMain(ctx, '执行全局 housekeeping');
        if (denied) return denied;
        const apply = Boolean(args.apply);
        const r = ctx.wf.housekeeping(apply, ctx.role);
        return [
          `housekeeping ${apply ? '已执行' : 'dry-run'}`,
          `待释放已合并 lane: ${r.mergedLanes.length}${r.mergedLanes.length ? `（${r.mergedLanes.join(', ')}）` : ''}`,
          apply ? `已释放: ${r.released.length}` : '',
          r.skipped.length
            ? `跳过: ${r.skipped.map((s) => `${s.lane}: ${s.reason}`).join('；')}`
            : '',
          r.reconcile ? `Orca reconcile:\n${r.reconcile}` : '',
          `runtime: ${formatBytes(r.gc.runtimeBytesBefore)} → ${formatBytes(r.gc.runtimeBytesAfter)}`,
        ]
          .filter(Boolean)
          .join('\n');
      },
    },
    {
      name: 'phase_update',
      description:
        '更新程序阶段状态（默认 active）。激活新阶段时用 accept_previous=true 把旧 active 阶段改为 accepted；仓库之间没有串行锁。',
      roles: ['main', 'user'],
      schema: {
        phase: z.string().describe('阶段 id'),
        status: z
          .enum(['planned', 'active', 'accepted', 'done'])
          .optional()
          .describe('目标状态，默认 active'),
        accept_previous: z
          .boolean()
          .optional()
          .describe('激活新阶段时把旧 active 阶段显式改为 accepted'),
      },
      handler: (args, ctx) => {
        const denied = denyDomainMain(ctx, '更新全局阶段');
        if (denied) return denied;
        const phase = String(args.phase);
        const status =
          (args.status as 'planned' | 'active' | 'accepted' | 'done' | undefined) || 'active';
        if (status === 'active') {
          ctx.wf.assertPhaseActivation(phase, Boolean(args.accept_previous));
        }
        const changes = ctx.wf.updatePhase(phase, status, {
          acceptPrevious: Boolean(args.accept_previous),
        });
        logEvent(ctx.wf.root, {
          role: ctx.role,
          tool: 'phase_update',
          ok: true,
          detail: { phase, status, changes },
        });
        if (!changes.length) return `阶段 ${phase} 已经是 ${status}`;
        return changes
          .map(
            (c) => `阶段 ${c.id}: ${c.from} -> ${c.to}${c.auto ? '（auto, accept_previous）' : ''}`,
          )
          .join('\n');
      },
    },
  ];

  return tools;
}

function requireRepo(args: Record<string, unknown>, ctx: Ctx): string {
  const explicit = typeof args.repo === 'string' ? args.repo : undefined;
  if (ctx.role === 'plan' || ctx.role === 'todo' || ctx.role === 'ops' || ctx.role === 'test') {
    if (!ctx.repo) throw new Error(`角色 ${ctx.role} 还没有绑定仓库；先 bootstrap(role, repo)`);
    ctx.wf.repoRef(ctx.repo);
    if (explicit && explicit !== ctx.repo) {
      throw new Error(`角色 ${ctx.role} 绑定在 ${ctx.repo}，不能操作其他仓库 ${explicit}`);
    }
    return ctx.repo;
  }
  const repo = explicit || ctx.repo;
  if (!repo) throw new Error('需要指定 repo（或先 bootstrap 绑定仓库）');
  ctx.wf.repoRef(repo);
  return repo;
}

/** Same directory after symlink resolution (macOS /var vs /private/var). */
function sameDir(a: string, b: string): boolean {
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}

/** Commit target: explicit repo, root+cwd when omitted, or the usual default. */
function commitRepo(args: Record<string, unknown>, ctx: Ctx): string {
  const explicit = typeof args.repo === 'string' ? args.repo : undefined;
  if (
    !explicit &&
    ctx.role !== 'plan' &&
    ctx.role !== 'todo' &&
    ctx.role !== 'ops' &&
    ctx.role !== 'test' &&
    sameDir(process.cwd(), ctx.wf.root)
  ) {
    return ROOT_REPO_ID;
  }
  return requireRepo(args, ctx);
}

function meActor(ctx: Ctx): Actor {
  return {
    role: ctx.role,
    repo: ctx.repo ?? undefined,
    lane: ctx.lane ?? undefined,
    domain: ctx.domain ?? undefined,
  };
}

function denyDomainMain(ctx: Ctx, action: string): ToolReturn | null {
  if (ctx.role === 'main' && ctx.domain) {
    return err(`域 main@${ctx.domain} 不能${action}；该操作只由全局 main/user 负责`);
  }
  return null;
}

function resolveActor(role: string, repo: string | undefined, ctx: Ctx, milestone?: string): Actor {
  if (role === 'main') {
    return mainTargetForRepo(ctx.wf.cfg.orca, { role: 'main' }, repo || ctx.repo || undefined);
  }
  if (role === 'plan' || role === 'todo' || role === 'ops' || role === 'test') {
    const opsRepo = ctx.wf.cfg.repos.find((r) => r.id === 'ops' || r.id === 'infra')?.id;
    return {
      role,
      repo: repo || ctx.repo || (role === 'ops' ? opsRepo : undefined),
      lane:
        role === 'todo' || role === 'test' || role === 'ops' ? milestone || undefined : undefined,
    };
  }
  return { role: role as Actor['role'] };
}

function assertCanQuery(ctx: Ctx, target: Actor): void {
  if (ctx.role === 'main' || ctx.role === 'user') return;
  if (actorMatches(target, meActor(ctx))) return;
  throw new Error(`角色 ${actorKey(meActor(ctx))} 不能读取 ${actorKey(target)} 的消息`);
}

export async function runMcpServer(opts: ServerOptions): Promise<void> {
  const cfg = loadConfig(opts.root);
  if (!cfg) {
    process.stderr.write(`[workflow] 未在 ${opts.root} 找到 .workflow/program.yaml\n`);
    process.exit(1);
  }
  const wf = new Workflow(opts.root, cfg);
  const envRole = process.env.WF_ROLE;
  const envRepo = process.env.WF_REPO;
  const requested = opts.role ?? envRole;
  let envDomain: string | null = null;
  let role: Role = 'user';
  if (requested !== undefined) {
    const raw = String(requested).trim();
    if (raw.startsWith('main@')) {
      role = 'main';
      envDomain = raw.slice('main@'.length).trim() || null;
    } else if (isRole(raw)) {
      role = raw;
    } else {
      process.stderr.write(
        `[workflow] 无效的 role ${requested}；允许：main, main@<domain>, plan, todo, ops, test, user\n`,
      );
      process.exit(1);
    }
  }
  const envDomainFlag = process.env.WF_DOMAIN?.trim();
  if (envDomainFlag) {
    if (role !== 'main') {
      process.stderr.write('[workflow] WF_DOMAIN 只适用于 main 角色\n');
      process.exit(1);
    }
    envDomain = envDomainFlag;
  }
  let repo = opts.repo ?? envRepo ?? null;
  if (role === 'main' && envDomain) {
    const dom = domainByToken(wf.cfg.orca, envDomain);
    if (!dom) {
      process.stderr.write(`[workflow] 未知域 ${envDomain}；请配置 orca.domains\n`);
      process.exit(1);
    }
    envDomain = dom.id;
    repo = null;
  }
  if (repo) {
    try {
      wf.repoRef(repo);
    } catch (e) {
      process.stderr.write(`[workflow] ${(e as Error).message}\n`);
      process.exit(1);
    }
  }
  if ((role === 'plan' || role === 'todo' || role === 'ops' || role === 'test') && !repo) {
    process.stderr.write(`[workflow] 角色 ${role} 必须通过 --repo 或 WF_REPO 绑定仓库\n`);
    process.exit(1);
  }
  // Per-session lease: Claude Code provides CLAUDE_CODE_SESSION_ID; otherwise
  // give this MCP connection its own key (never a machine-wide role file).
  ensureSessionKey();
  const initialLane = wf.laneForPath(process.cwd());
  const ctx: Ctx = {
    wf,
    role,
    repo,
    domain: envDomain,
    lane: initialLane?.milestone ?? null,
    session: process.env.WF_SESSION,
    environment: wf.cfg.orca?.environment || 'local',
    declared: Boolean(requested),
  };
  // Do not write the machine-wide role lease at startup: several role sessions
  // may run at once. Hooks should get their role from WF_ROLE/WF_REPO; the
  // bootstrap tool may declare it explicitly for single-session use.

  const server = new McpServer(
    { name: 'workflow', version: VERSION },
    {
      capabilities: { tools: {} },
      instructions: [
        '这是多 agent / 多仓开发的工作流状态机。开始任何工作前，先调用 bootstrap 声明本会话角色：',
        'bootstrap(role="main" | "plan" | "todo" | "ops" | "user", repo="<仓库 id>")。',
        '然后调用 status 看全局、next 看下一步。',
        '规则：不要手改 PLAN/TODO 里的状态（由工具维护；路径由 doc_layout 决定）；有歧义用 ask 提问；',
        '问题状态：open → answered（提问方应用结论并回写 PLAN/TODO/decisions）→ closed；只 answer 不 close 会一直未闭合。',
        '实现完成必须用 evidence_run 记录证据；验收用 milestone_accept；提交必须先 commit_request，',
        '部署/重启/回滚用 ops_request 请求 main/user 批准，批准后再 ops_apply；main 拥有完整权限（含直接 git commit/merge/push，含 force），其他角色不要 push。',
        'commit 由 main/user 批准；main 可普通 push/merge 或 force push，其他角色不要 push。',
        '写文件仍用原生 Edit/Write；非 main 角色会被 ACL 和 git pre-commit 检查。',
      ].join(''),
    },
  );

  const tools = buildTools(opts);
  const registered = new Set<string>();

  const register = (t: ToolSpec) => {
    if (registered.has(t.name)) return;
    registered.add(t.name);
    server.registerTool(
      t.name,
      {
        title: t.name,
        description: t.description,
        inputSchema: t.schema,
      },
      async (args: Record<string, unknown>) => {
        const out = await invokeTool(tools, t.name, args, ctx);
        return typeof out === 'string' ? text(out) : out;
      },
    );
  };

  const publicTools = new Set(['bootstrap', 'status', 'next', 'doctor', 'questions']);
  for (const t of tools) if (publicTools.has(t.name)) register(t);

  // Once the role is bootstrapped, expose the rest through the same server.
  // (Tools are registered up-front but gated per call, so the list stays stable.)
  for (const t of tools) if (!publicTools.has(t.name)) register(t);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(
    `[workflow] MCP server ready: ${wf.root} role=${ctx.role}${ctx.repo ? ' repo=' + ctx.repo : ''}\n`,
  );
}

export { buildTools };

/**
 * Single entry point for a tool call, shared by the MCP registration and tests.
 * Enforces role gating and converts handler output to an MCP tool result.
 */
export async function invokeTool(
  tools: ToolSpec[],
  name: string,
  args: Record<string, unknown>,
  ctx: Ctx,
): Promise<ToolReturn> {
  const t = tools.find((x) => x.name === name);
  if (!t) return err(`未知工具 ${name}`);
  const publicTools = new Set(['bootstrap', 'status', 'next', 'doctor', 'questions']);
  if (ctx.declared === false && !publicTools.has(name)) {
    return err(`先调用 bootstrap(role, repo) 声明本会话角色，再调用 ${name}`);
  }
  if (!t.roles.includes(ctx.role)) {
    return err(
      `角色 ${ctx.role} 不能调用 ${name}（允许: ${t.roles.join(', ')}）。` +
        `如果角色不对，重新 bootstrap。`,
    );
  }
  // A lane-bound worker must not drive another milestone's docs/git. The
  // Edit hook would refuse the path; MCP tools bypass it, so enforce here.
  const laneMilestoneTools = new Set([
    'milestone_claim',
    'milestone_complete',
    'milestone_reject',
    'milestone_accept',
    'evidence_run',
    'commit_request',
    'scope_check',
  ]);
  if (ctx.lane && laneMilestoneTools.has(name)) {
    const requested = typeof args.milestone === 'string' ? args.milestone : undefined;
    if (requested && requested !== ctx.lane) {
      return err(`当前会话绑定 lane ${ctx.lane}，不能操作 ${requested}`);
    }
    // Omitted milestone must not fall back to another accepted milestone.
    if (!requested && (name === 'commit_request' || name === 'scope_check')) {
      args = { ...args, milestone: ctx.lane };
    }
  }
  try {
    // program.yaml is shared by several agent processes; pick up edits made by
    // another session without restarting this MCP server.
    const refresh = ctx.wf.refreshConfig();
    // Only diagnostics may run on a broken config; everything else must fail
    // instead of silently using the previous in-memory snapshot.
    const diagnostics = new Set(['status', 'doctor']);
    if (refresh.error && !diagnostics.has(name)) {
      return err(`[${name}] 配置不可用：${refresh.error}；修复 program.yaml 后重试`);
    }
    return await t.handler(args, ctx);
  } catch (e) {
    return err(`[${name}] ${(e as Error).message}`);
  } finally {
    // Refresh the single-writer liveness on any tool activity (throttled).
    try {
      ctx.wf.touchBinding(meActor(ctx));
    } catch {
      /* liveness is best-effort */
    }
  }
}

export type { Ctx, ToolReturn, ToolSpec };
