#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import { describeAcl } from './core/acl.js';
import { agentSetupReport } from './core/agent-setup.js';
import { findRoot } from './core/config.js';
import { createDemoWorkspace } from './core/demo.js';
import { migrateDocs } from './core/doc-migrate.js';
import { botHomeForMailbox, domainByToken } from './core/domains.js';
import { formatBytes, formatGcReport, runGc } from './core/gc.js';
import {
  readRoleLease,
  runPreCommit,
  runPretool,
  runSessionStart,
  setRoleLease,
} from './core/hooks.js';
import { incidentState } from './core/incidents.js';
import { formatInitResult, init, mcpLaunch } from './core/init.js';
import { markdownRequestState } from './core/markdown-allow.js';
import { formatMessage, sameActor } from './core/messages.js';
import { migrateConfig, SCHEMA_VERSION } from './core/migrate.js';
import {
  opsApprovalPendingOrActive,
  opsApprovalState,
  opsCommandAdvisory,
  opsInFlight,
  opsResourceAdvisory,
  opsResourcesOf,
} from './core/ops.js';
import { listWorkers } from './core/orca.js';
import { orcaRequestState } from './core/orca-allow.js';
import { sessionDisplay } from './core/session.js';
import { logEvent, resolveApproval } from './core/state.js';
import { formatTimeboxLine } from './core/timeboxes.js';
import { type AgentBinding, isRole, type LaneState, type Role } from './core/types.js';
import { nextForRole, Workflow } from './core/workflow.js';
import { runMcpServer } from './mcp/server.js';
import { VERSION } from './version.js';
import { startWebServer } from './web/server.js';

function usage(): string {
  return `mpt-workflow — 多 agent / 多仓工作流状态机

用法:
  mpt-workflow init [--root DIR] [--program NAME] [--repo NAME]... [--install-hooks]
                  [--no-adopt]
  mpt-workflow agent-setup [--root DIR]
  mpt-workflow demo
  mpt-workflow --version
  mpt-workflow status [--root DIR] [--json] [--lane LANE] [--full]
  mpt-workflow gc [--root DIR] [--max-messages N] [--older-than DAYS] [--evidence-days DAYS] [--apply] [--json]
  mpt-workflow housekeeping [--apply] [--json] [--root DIR]
  mpt-workflow next [--root DIR]
  mpt-workflow doctor [--root DIR]
  mpt-workflow migrate [--root DIR] [--apply] [--docs]
  mpt-workflow questions [--root DIR] [--json] [--all]
  mpt-workflow answer <Q-id> --answer TEXT [--resolution TEXT] [--root DIR]
  mpt-workflow inbox [--role R] [--repo NAME] [--unread] [--all] [--json]
  mpt-workflow read <msg-id>
  mpt-workflow ack <msg-id> [--note TEXT]
  mpt-workflow send --to <main|plan|todo|ops> [--to-repo NAME] --subject TEXT
                    [--body TEXT] [--blocking] [--refs JSON] [--from R]
  mpt-workflow wait [--role R] [--repo NAME] [--timeout MS]
  mpt-workflow watch [--role R] [--repo NAME] [--interval MS]
  mpt-workflow escalate <msg-id> --reason TEXT
  mpt-workflow presence [--session NAME]
  mpt-workflow approve <approval-id> [more-ids...] [--root DIR]
  mpt-workflow cancel <approval-id> [--reason TEXT] [--root DIR]
  mpt-workflow approvals [--all] [--cleanup] [--json] [--root DIR]
  mpt-workflow ops-list [--all] [--root DIR]
  mpt-workflow ops-approve <op-id> [more-ids...] [--confirm-parallel] [--parallel-reason TEXT] [--root DIR]
  mpt-workflow ops-run <op-id> [--wait-ms N] [--root DIR]
  mpt-workflow ops-status <op-id> [--tail N] [--json] [--root DIR]
  mpt-workflow ops-cancel <op-id> [--reason TEXT] [--root DIR]
  mpt-workflow timebox-list [--all] [--json] [--root DIR]
  mpt-workflow timebox-done <id> [--note TEXT] [--root DIR]
  mpt-workflow timebox-extend <id> --minutes N [--reason TEXT] [--root DIR]
  mpt-workflow timebox-approve-extension <id> --approve|--deny [--note TEXT] [--root DIR]
  mpt-workflow timebox-tick [--once] [--interval MS] [--root DIR]
  mpt-workflow markdown-list [--root DIR]
  mpt-workflow markdown-approve <md-id> [--root DIR]
  mpt-workflow markdown-cancel <md-id> [--reason TEXT] [--root DIR]
  mpt-workflow orca-list [--root DIR]
  mpt-workflow orca-approve <orc-id> [--root DIR]
  mpt-workflow orca-cancel <orc-id> [--reason TEXT] [--root DIR]
  mpt-workflow incident-list [--root DIR]
  mpt-workflow incident-open --kind dev|ops --summary TEXT [--severity S] [--ttl-minutes N]
  mpt-workflow incident-close <inc-id> [--summary TEXT] [--root DIR]
  mpt-workflow incident-abort <inc-id> [--reason TEXT] [--root DIR]
  mpt-workflow role <main|plan|todo|ops|test|user> [--repo NAME] [--lane M3] [--mailbox term_...] [--session ID] [--root DIR]
  mpt-workflow commit <approval-id> [--root DIR] [--allow-path PATH]... [--reason TEXT]
  mpt-workflow web [--root DIR] [--port 7788]
  mpt-workflow mcp [--root DIR] [--role ROLE] [--repo NAME]
  mpt-workflow orca status [--refresh] [--reconcile] [--json]
  mpt-workflow orca stop <todo|test> [--lane LANE] [--repo NAME] [--milestone M] [--reason TEXT]
  mpt-workflow orca lane list [--json]
  mpt-workflow orca lane merge <lane-id|repo> [--milestone M] [--mode local|record] [--merged-sha SHA] [--force]
  mpt-workflow orca lane release <lane-id|repo> [--milestone M] [--force]
  mpt-workflow hook pretool|session-start|pre-commit
  mpt-workflow acl <role>

环境变量:
  WF_ROLE / WF_REPO   覆盖 .workflow/runtime/role.json 中的会话角色
  WF_LANE / WF_MAILBOX  绑定 lane 与 Orca 邮箱
  WF_ALLOW_COMMIT=1   跳过 git pre-commit scope 检查
  MPT_NO_ORCA=1       禁用 Orca 自动探测（测试/离线）
`;
}

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};
  const set = (key: string, value: string) => {
    const cur = flags[key];
    if (cur === undefined) flags[key] = value;
    else if (Array.isArray(cur)) cur.push(value);
    else flags[key] = [String(cur), value];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        set(a.slice(2, eq), a.slice(eq + 1));
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        set(key, next);
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function boolFlag(flags: Record<string, unknown>, name: string, fallback = false): boolean {
  const v = flags[name];
  if (v === undefined) return fallback;
  if (v === true) return true;
  if (typeof v === 'string') {
    const s = v.toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off'].includes(s)) return false;
  }
  throw new Error(`--${name} 只接受布尔值（true/false）`);
}

function resolveWorkflow(flags: Record<string, unknown>): Workflow {
  const rootArg = typeof flags.root === 'string' ? flags.root : undefined;
  const start = rootArg ? path.resolve(rootArg) : process.cwd();
  const wf = Workflow.discover(start);
  if (!wf) {
    const root = findRoot(start);
    throw new Error(
      root
        ? `${root} 有 .workflow 目录但配置无法读取`
        : `未找到工作流根目录（从 ${start} 向上没有 .workflow/program.yaml）。先运行 mpt-workflow init`,
    );
  }
  return wf;
}

function relTime(ts?: string): string {
  if (!ts) return '—';
  const n = Date.parse(ts);
  if (!Number.isFinite(n)) return ts;
  // Legacy handed_off bindings store the Unix epoch; don't print "20803 天前".
  if (n < Date.UTC(2000, 0, 1)) return '—';
  const s = Math.floor((Date.now() - n) / 1000);
  if (s < 0) return ts;
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

/** One lane with its branch/worktree and the owning worker's mailbox/state. */
function printLaneDetail(lane: LaneState, binding?: AgentBinding | null, tddOn = false): void {
  const tdd = tddOn && lane.tdd_phase ? lane.tdd_phase : '—';
  console.log(`  ${lane.lane_id}  [${lane.state}]  ${lane.repo}/${lane.milestone}  TDD ${tdd}`);
  console.log(`      actor ${lane.actor} · 分支 ${lane.branch}`);
  console.log(`      worktree ${lane.worktree_abs}`);
  console.log(
    `      dispatch ${lane.dispatch_id ?? binding?.dispatch ?? '—'} · worker ${binding?.state ?? 'unbound'}` +
      ` · 最近活跃 ${binding?.state === 'handed_off' ? '已交接' : relTime(binding?.last_seen)}` +
      (binding?.mailbox ? ` · 邮箱 ${binding.mailbox}` : ''),
  );
  if (lane.error) console.log(`      error ${safeText(lane.error)}`);
}

function printStatus(wf: Workflow, json: boolean, laneFilter?: string, full = false) {
  const st = wf.programStatus();
  const tddOn = wf.tddConfigured();
  if (json) {
    process.stdout.write(JSON.stringify(st, null, 2) + '\n');
    return;
  }
  const laneState = laneFilter
    ? wf.lanes.list().find((l) => l.lane_id === laneFilter) || null
    : null;
  if (laneFilter && !laneState) {
    throw new Error(`找不到 lane ${laneFilter}；用 mpt-workflow orca lane list 查看`);
  }
  console.log(`程序: ${st.program}`);
  console.log(`根目录: ${st.root}`);
  console.log(
    `当前会话: ${st.session ? `${st.session.role}${st.session.repo ? `@${st.session.repo}` : ''}${st.session.lane ? `/${st.session.lane}` : ''}（${st.session.id ? st.session.id.slice(0, 8) : 'env'}）${st.session.mailbox ? ` · ${st.session.mailbox}` : ''}` : '未声明（bootstrap 或 WF_ROLE）'}`,
  );
  console.log(
    `配置: ${st.config.version} · ${st.config.path}${st.config.error ? ` · 解析失败: ${st.config.error}` : ` · 加载于 ${st.config.loaded_at}`}`,
  );
  console.log(`TDD: ${tddOn ? 'on（red → green → verify → commit）' : 'off（orca.tdd: false）'}`);
  console.log('');
  if (laneState) {
    console.log(`Lane: ${laneState.lane_id}（${laneState.repo}/${laneState.milestone}）`);
    printLaneDetail(
      laneState,
      wf.orcaAgents.get(laneState.actor),
      tddOn && !wf.repoIsOps(laneState.repo),
    );
    console.log('');
  }
  for (const p of st.phases)
    console.log(`阶段 ${p.id}「${p.title}」= ${p.status}  [${p.repos.join(', ')}]`);
  console.log('');
  for (const r of st.repos) {
    if (laneState && r.id !== laneState.repo) continue;
    const done = r.milestones.filter((x) => ['accepted', 'committed'].includes(x.status)).length;
    const m = r.currentMilestone;
    console.log(
      `${r.id.padEnd(20)} ${String(done).padStart(2)}/${r.milestones.length} M  ` +
        `[${r.git.branch}@${r.git.shortHead}${r.git.dirty ? ', dirty' : ''}]  ` +
        (m
          ? `当前 ${m.id} ${m.status}`
          : r.milestones.length === 0
            ? '无 M（缺 PLAN）'
            : '全部完成'),
    );
    const showAll = full || Boolean(laneFilter);
    let hidden = 0;
    for (const mm of r.milestones) {
      if (laneFilter && mm.lane?.lane_id !== laneFilter) continue;
      if (!showAll && ['accepted', 'committed'].includes(mm.status)) {
        hidden++;
        continue;
      }
      console.log(
        `    ${mm.id}  ${mm.status.padEnd(12)} ${mm.title}` +
          (mm.evidence.length ? `  证据=${mm.evidence.length}` : '') +
          (mm.lane
            ? `  [lane ${mm.lane.lane_id} ${mm.lane.state}${mm.lane.dispatch_id ? ` dispatch=${mm.lane.dispatch_id}` : ''}]`
            : ''),
      );
    }
    if (hidden > 0) {
      console.log(`    … ${hidden} 个已验收/已提交（--full 查看）`);
    }
  }
  if (!laneState) {
    const lanes = st.lanes || [];
    if (lanes.length) {
      console.log(`\nLanes: ${lanes.length}`);
      for (const l of lanes)
        printLaneDetail(l, wf.orcaAgents.get(l.actor), tddOn && !wf.repoIsOps(l.repo));
    }
  }
  const tbs = wf.listTimeboxes();
  if (tbs.length) {
    console.log(`\n时间盒: ${tbs.length} 个活跃/待处理`);
    for (const tb of tbs.slice(0, 20)) console.log(`  ${formatTimeboxLine(tb)}`);
    if (tbs.length > 20) console.log(`  … 另有 ${tbs.length - 20} 个（timebox-list 查看）`);
    const health = wf.timeboxTickHealth();
    if (health) console.log(`  WARN: ${health}`);
  }
  const open = st.questions.filter(
    (q) =>
      (q.status === 'open' || q.status === 'answered') && (!laneState || q.repo === laneState.repo),
  );
  if (open.length) {
    console.log('\n问题:');
    for (const q of open) {
      console.log(`  ${q.id} [${q.status}]${q.blocking ? ' [blocking]' : ''} ${q.from} → ${q.to}`);
      console.log(`      ${q.context.split('\n')[0].slice(0, 150)}`);
    }
  }
  if (st.next.length) {
    console.log('\n下一步:');
    for (const n of st.next) {
      if (laneFilter && n.lane && n.lane !== laneFilter) continue;
      console.log(
        `  [${n.actor}] ${n.action}${n.repo ? ` (${n.repo}${n.milestone ? '/' + n.milestone : ''})` : ''}${n.lane ? ` [lane ${n.lane}]` : ''}`,
      );
      console.log(`      ${n.detail}`);
    }
  }
}

function formatOpsTimeout(ms?: number): string {
  if (!ms) return '默认';
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  const min = ms / 60_000;
  return `${Number.isInteger(min) ? min : min.toFixed(1)} 分钟`;
}

/** Keep terminal control/bidi characters from rewriting the reviewer's screen. */
function safeText(s: string): string {
  return Array.from(s)
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      const bad =
        (code >= 0x00 && code <= 0x08) ||
        (code >= 0x0b && code <= 0x1f) ||
        (code >= 0x7f && code <= 0x9f) ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069);
      return bad ? `\\u${code.toString(16).padStart(4, '0')}` : ch;
    })
    .join('');
}

/** Accept either a lane id or a repo id in the `<lane-id|repo>` position. */
function resolveLaneTarget(
  wf: Workflow,
  target: string | undefined,
  laneFlag: string | undefined,
  repoFlag: string | undefined,
): { laneId?: string; repoId?: string } {
  let laneId = laneFlag;
  let repoId = repoFlag;
  if (!target) return { laneId, repoId };
  const isLane = wf.lanes.list().some((l) => l.lane_id === target);
  const isRepo = wf.cfg.repos.some((r) => r.id === target);
  if (!laneId && (isLane || !isRepo)) laneId = target;
  if (!repoId && isRepo) repoId = target;
  return { laneId, repoId };
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const cmd = positional[0] || 'help';

  if (flags.version) {
    console.log(VERSION);
    return;
  }

  try {
    switch (cmd) {
      case 'help':
      case '--help':
      case '-h':
        console.log(usage());
        return;

      case 'version':
      case '-v':
      case '--version':
        console.log(VERSION);
        return;

      case 'demo': {
        const { root } = createDemoWorkspace();
        const wf = new Workflow(root);
        console.log(`Demo workspace: ${root}\n`);
        printStatus(wf, false);
        console.log('');
        console.log(`打开看板: mpt-workflow web --root ${JSON.stringify(root)} --port 7788`);
        console.log('演示目录在 $TMPDIR 下；没有改动任何现有仓库。');
        return;
      }

      case 'init': {
        const root = typeof flags.root === 'string' ? flags.root : process.cwd();
        const repos = flags.repo
          ? Array.isArray(flags.repo)
            ? flags.repo
            : [String(flags.repo)]
          : undefined;
        const res = init({
          root,
          program: typeof flags.program === 'string' ? flags.program : undefined,
          repos,
          adopt: !boolFlag(flags, 'no-adopt'),
          installHooks: boolFlag(flags, 'install-hooks'),
        });
        console.log(formatInitResult(res));
        return;
      }

      case 'agent-setup': {
        const wf = resolveWorkflow(flags);
        const report = agentSetupReport({
          root: wf.root,
          cfg: wf.cfg,
          launch: mcpLaunch(wf.root),
        });
        console.log(report.text);
        return;
      }

      case 'status': {
        const wf = resolveWorkflow(flags);
        printStatus(
          wf,
          boolFlag(flags, 'json'),
          typeof flags.lane === 'string' ? flags.lane : undefined,
          boolFlag(flags, 'full'),
        );
        return;
      }

      case 'next': {
        const wf = resolveWorkflow(flags);
        const st = wf.programStatus();
        const lease = readRoleLease(wf.root);
        const next = lease ? nextForRole(st.next, lease.role, lease.repo, lease.lane) : st.next;
        for (const n of next) {
          console.log(
            `[${n.actor}] ${n.action}${n.repo ? ` (${n.repo}${n.milestone ? '/' + n.milestone : ''})` : ''}`,
          );
          console.log(`    ${n.detail}`);
        }
        return;
      }

      case 'doctor': {
        const wf = resolveWorkflow(flags);
        const findings = wf.doctor();
        const order = { FAIL: 0, WARN: 1, OK: 2 };
        findings.sort((a, b) => order[a.level] - order[b.level]);
        for (const f of findings) {
          console.log(
            `${f.level.padEnd(4)} ${f.code}${f.repo ? ` [${f.repo}]` : ''}: ${f.message}`,
          );
          if (f.hint) console.log(`      → ${f.hint}`);
        }
        process.exitCode = findings.some((f) => f.level === 'FAIL') ? 1 : 0;
        return;
      }

      case 'migrate': {
        const wf = resolveWorkflow(flags);
        const apply = boolFlag(flags, 'apply');
        const docs = boolFlag(flags, 'docs');
        const printConfig = (r: ReturnType<typeof migrateConfig>) => {
          if (r.changes.length === 0) {
            console.log(`配置已是最新（schema_version=${SCHEMA_VERSION}）。`);
          } else {
            console.log(`${apply ? '已迁移' : '迁移预览'} .workflow/program.yaml：`);
            for (const c of r.changes) console.log(`  - ${c}`);
            if (!apply) {
              console.log('');
              console.log(r.after.trimEnd());
            }
          }
        };
        const printDocs = (d: ReturnType<typeof migrateDocs>) => {
          if (!d.actions.length && !d.conflicts.length && !d.warnings.length) {
            console.log('docs 布局已是最新。');
            return;
          }
          console.log('');
          console.log(`${apply ? '已迁移' : 'docs 布局迁移预览'}：`);
          for (const a of d.actions) {
            const from = a.from ? `${a.from} → ` : '';
            const to = a.to ?? '';
            const detail = a.detail ? `（${a.detail}）` : '';
            console.log(`  [${a.repo}] ${a.kind}: ${from}${to}${detail}`);
          }
          for (const w of d.warnings) console.log(`  WARN: ${w}`);
          for (const c of d.conflicts) console.log(`  冲突: ${c}`);
        };

        if (!docs) {
          const r = migrateConfig(wf.root, apply);
          printConfig(r);
          if (!apply && r.changes.length) {
            console.log('');
            console.log('预览模式；加 --apply 写入。');
          }
          return;
        }

        // Docs migration first: its preview must surface conflicts before the
        // config phase writes anything. On apply, migrateDocs owns the config
        // write (schema + doc_layout) so a conflict leaves the config untouched.
        let d: ReturnType<typeof migrateDocs>;
        try {
          d = migrateDocs(wf.root, apply);
        } catch (e) {
          console.error((e as Error).message);
          process.exitCode = 1;
          return;
        }
        if (d.conflicts.length) {
          printDocs(d);
          process.exitCode = 1;
          return;
        }
        if (!apply) printConfig(migrateConfig(wf.root, false));
        else printConfig(migrateConfig(wf.root, true));
        printDocs(d);
        if (!apply) {
          console.log('');
          console.log('预览模式；加 --apply 执行。');
        }
        return;
      }

      case 'gc': {
        const wf = resolveWorkflow(flags);
        const numberFlag = (name: string, fallback: number): number => {
          if (typeof flags[name] !== 'string') return fallback;
          const n = Number(flags[name]);
          if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} 必须是非负数字`);
          return n;
        };
        const report = runGc(wf.root, {
          maxMessages: numberFlag('max-messages', 1000),
          olderThanDays: numberFlag('older-than', 30),
          evidenceDays: numberFlag('evidence-days', 0),
          apply: boolFlag(flags, 'apply'),
        });
        if (boolFlag(flags, 'json')) console.log(JSON.stringify(report, null, 2));
        else console.log(formatGcReport(report));
        if (report.failed.length) process.exitCode = 1;
        return;
      }

      case 'housekeeping': {
        const wf = resolveWorkflow(flags);
        const apply = boolFlag(flags, 'apply');
        const r = wf.housekeeping(apply, 'user');
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(r, null, 2));
          return;
        }
        console.log(
          `housekeeping ${apply ? '已执行' : 'dry-run'}: 已合并 lane ${r.mergedLanes.length}` +
            `${apply ? `，已释放 ${r.released.length}` : ''}` +
            `${r.skipped.length ? `，跳过 ${r.skipped.length}` : ''}`,
        );
        if (r.mergedLanes.length) console.log(`  待释放: ${r.mergedLanes.join(', ')}`);
        for (const s of r.skipped) console.log(`  跳过 ${s.lane}: ${s.reason}`);
        if (r.reconcile) console.log(`Orca reconcile:\n${r.reconcile}`);
        console.log(
          `runtime: ${formatBytes(r.gc.runtimeBytesBefore)} → ${formatBytes(r.gc.runtimeBytesAfter)}`,
        );
        if (apply) console.log(formatGcReport(r.gc));
        return;
      }

      case 'questions': {
        const wf = resolveWorkflow(flags);
        let qs = wf.allQuestions();
        if (!boolFlag(flags, 'all'))
          qs = qs.filter((q) => q.status !== 'closed' && q.status !== 'canceled');
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(qs, null, 2));
          return;
        }
        for (const q of qs) {
          console.log(
            `${q.id} [${q.status}]${q.blocking ? ' [blocking]' : ''} ${q.from} → ${q.to}  (${q.repo ?? 'root'})`,
          );
          console.log(`  ${q.context.split('\n')[0].slice(0, 160)}`);
        }
        if (!qs.length) console.log('没有未闭合的问题。');
        return;
      }

      case 'answer': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        const answer = typeof flags.answer === 'string' ? flags.answer : '';
        if (!id || !answer) throw new Error('用法: mpt-workflow answer Q-001 --answer "..."');
        const ok = wf.updateQuestionById(id, {
          status: 'answered',
          answer,
          resolution: typeof flags.resolution === 'string' ? flags.resolution : undefined,
        });
        if (!ok) throw new Error(`找不到 ${id}`);
        console.log(`已回答 ${id}。记得回写 PLAN/TODO。`);
        return;
      }

      case 'inbox': {
        const wf = resolveWorkflow(flags);
        const lease = readRoleLease(wf.root);
        const role = (flags.role as string) || lease?.role || 'user';
        const repo = (flags.repo as string) || lease?.repo;
        const target = { role: role as Role, repo };
        wf.msgs.promoteQueued(target);
        wf.msgs.expireDue();
        const allFlag = boolFlag(flags, 'all');
        const unreadOnly = allFlag
          ? false
          : flags.unread === undefined
            ? true
            : boolFlag(flags, 'unread');
        const all = wf.msgs.forActor(target, {
          unreadOnly,
          includeAcked: allFlag,
        });
        const rawLimit = typeof flags.limit === 'string' ? Number(flags.limit) : undefined;
        const limit =
          rawLimit !== undefined && Number.isFinite(rawLimit)
            ? Math.max(1, Math.floor(rawLimit))
            : allFlag
              ? all.length
              : 30;
        const list = all.length > limit ? all.slice(0, limit) : all;
        const unread = wf.msgs.unreadCount(target);
        const blocking = wf.msgs.blockingFor(target).length;
        if (boolFlag(flags, 'json')) {
          console.log(
            JSON.stringify(
              { unread, total: all.length, displayed: list.length, messages: list },
              null,
              2,
            ),
          );
          return;
        }
        console.log(
          `${role}${repo ? '@' + repo : ''}: 显示 ${list.length} / ${all.length} 条 · 未读 ${unread} · blocking ${blocking}${unreadOnly ? ' · 未读优先' : ''}`,
        );
        if (all.length > list.length) {
          console.log(
            `… 另有 ${all.length - list.length} 条未显示（--unread 只看未读，--all 包括已读/已 ack，--limit N 查看更多）`,
          );
        }
        for (const m of list) console.log('\n' + formatMessage(m));
        return;
      }

      case 'read': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow read <msg-id>');
        const m = wf.msgs.markRead(id);
        if (!m) throw new Error(`找不到消息 ${id}`);
        console.log(formatMessage(m, { full: true }));
        return;
      }

      case 'ack': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow ack <msg-id> [--note TEXT]');
        const m = wf.msgs.ack(id, typeof flags.note === 'string' ? flags.note : undefined);
        if (!m) throw new Error(`找不到消息 ${id}`);
        console.log(`已 ack ${id}`);
        return;
      }

      case 'send': {
        const wf = resolveWorkflow(flags);
        const lease = readRoleLease(wf.root);
        const fromRole = ((flags.from as string) || lease?.role || 'user') as Role;
        const opsRepo = wf.cfg.repos.find((r) => wf.repoIsOps(r.id))?.id;
        const fromRepo =
          (flags['from-repo'] as string) ||
          (fromRole === 'ops' ? opsRepo || lease?.repo : undefined) ||
          (fromRole === 'plan' || fromRole === 'todo' ? lease?.repo : undefined);
        if (!flags.to)
          throw new Error('用法: mpt-workflow send --to <main|plan|todo|ops> --subject TEXT');
        const toRole = String(flags.to);
        if (toRole === 'user') {
          throw new Error('用户不接收消息；审批、问题和状态请看板或 status/next/questions');
        }
        const kind = (flags.kind as string) || 'alert';
        if (kind !== 'alert') throw new Error('消息只允许 alert 类型');
        const toRepo =
          (flags['to-repo'] as string) ||
          (toRole === 'ops' ? opsRepo || lease?.repo : undefined) ||
          (toRole === 'plan' || toRole === 'todo' ? lease?.repo : undefined);
        let refs: Record<string, string> = {};
        if (typeof flags.refs === 'string') {
          try {
            refs = JSON.parse(flags.refs) as Record<string, string>;
          } catch {
            throw new Error('--refs 必须是 JSON 对象');
          }
        }
        const { message, duplicate } = wf.msgs.send({
          from: { role: fromRole, repo: fromRepo },
          to: { role: toRole as Role, repo: toRepo },
          kind,
          subject: String(flags.subject || '(no subject)'),
          body: typeof flags.body === 'string' ? flags.body : '',
          refs,
          blocking: boolFlag(flags, 'blocking'),
          idempotency_key:
            typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined,
        });
        console.log(
          `${duplicate ? '已存在' : '已发送'} ${message.id} → ${toRole}${toRepo ? '@' + toRepo : ''} [${message.status}]` +
            `（mpt-workflow read ${message.id} 查询 / ack ${message.id} 处理）`,
        );
        return;
      }

      case 'wait': {
        const wf = resolveWorkflow(flags);
        const lease = readRoleLease(wf.root);
        const role = ((flags.role as string) || lease?.role || 'user') as Role;
        const repo = (flags.repo as string) || lease?.repo;
        const target = { role, repo };
        const timeout = typeof flags.timeout === 'string' ? Number(flags.timeout) : 60_000;
        const deadline = Date.now() + Math.min(timeout, 600_000);
        wf.msgs.ping(target);
        while (Date.now() < deadline) {
          wf.msgs.expireDue();
          wf.msgs.promoteQueued(target);
          const [next] = wf.msgs.forActor(target, { unreadOnly: true, limit: 1 });
          if (next) {
            console.log(formatMessage(wf.msgs.markRead(next.id)!, { full: true }));
            return;
          }
          await new Promise((r) => setTimeout(r, 500));
        }
        console.log('timeout: 没有新消息。');
        return;
      }

      case 'watch': {
        const wf = resolveWorkflow(flags);
        const lease = readRoleLease(wf.root);
        const role = ((flags.role as string) || lease?.role || 'user') as Role;
        const repo = (flags.repo as string) || lease?.repo;
        const target = { role, repo };
        const interval = typeof flags.interval === 'string' ? Number(flags.interval) : 2000;
        const seen = new Set<string>();
        wf.msgs.ping(target);
        console.log(`watching ${role}${repo ? '@' + repo : ''} … (Ctrl-C 退出)`);
        // print anything already unread once
        for (;;) {
          wf.msgs.expireDue();
          wf.msgs.promoteQueued(target);
          const list = wf.msgs.forActor(target, { unreadOnly: true, limit: 20 });
          for (const m of list.reverse()) {
            if (seen.has(m.id)) continue;
            seen.add(m.id);
            console.log('\n' + formatMessage(m));
            wf.msgs.markRead(m.id);
          }
          await new Promise((r) => setTimeout(r, interval));
        }
      }

      case 'escalate': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        const reason = typeof flags.reason === 'string' ? flags.reason : '';
        if (!id || !reason) throw new Error('用法: mpt-workflow escalate <msg-id> --reason TEXT');
        const lease = readRoleLease(wf.root);
        const msg = wf.msgs.get(id);
        const by = { role: (lease?.role as Role) || 'user', repo: lease?.repo };
        if (!msg) throw new Error(`找不到消息 ${id}`);
        if (!sameActor(msg.to, by) && by.role !== 'main' && by.role !== 'user') {
          throw new Error('只能升级发给你的消息');
        }
        const m = wf.msgs.escalate(id, reason, by);
        if (!m) throw new Error(`找不到消息 ${id}`);
        console.log(`已升级 → ${m.id}（→ main）`);
        return;
      }

      case 'presence': {
        const wf = resolveWorkflow(flags);
        const lease = readRoleLease(wf.root);
        if (lease)
          wf.msgs.ping(
            { role: lease.role, repo: lease.repo },
            typeof flags.session === 'string' ? flags.session : undefined,
          );
        for (const p of wf.msgs.presence()) {
          console.log(
            `${p.online ? '●' : '○'} ${p.actor.role}${p.actor.repo ? '@' + p.actor.repo : ''}  ${p.last_seen}${p.session ? '  [' + p.session + ']' : ''}`,
          );
        }
        return;
      }

      case 'approve': {
        const wf = resolveWorkflow(flags);
        const ids = positional.slice(1);
        if (!ids.length) throw new Error('用法: mpt-workflow approve <approval-id> [more-ids...]');
        if (ids.length === 1) {
          const a = wf.approve(ids[0]);
          console.log(`已批准 ${a.id}（${a.repo}，${a.files.length} 个文件）。`);
          console.log('agent 现在可以调用 commit。');
          return;
        }
        const results = wf.approveMany(ids);
        for (const r of results) {
          console.log(r.ok ? `已批准 ${r.id}` : `批准失败 ${r.id}: ${r.error}`);
        }
        if (results.some((r) => !r.ok)) process.exitCode = 1;
        return;
      }

      case 'cancel': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow cancel <approval-id> [--reason TEXT]');
        const reason = typeof flags.reason === 'string' ? flags.reason : undefined;
        const a = wf.cancelApproval(id, 'user', reason);
        console.log(`已取消审批 ${a.id}（${a.repo}）。`);
        return;
      }

      case 'approvals': {
        const wf = resolveWorkflow(flags);
        let cleaned: { id: string; repo: string; problem: string }[] = [];
        if (boolFlag(flags, 'cleanup')) {
          cleaned = wf.cleanupStaleApprovals('user');
          logEvent(wf.root, {
            role: 'user',
            tool: 'approval_cleanup',
            ok: true,
            detail: { count: cleaned.length, ids: cleaned.map((r) => r.id) },
          });
        }
        const open = wf.approvals().filter((a) => !a.used_at && !a.canceled_at && !a.superseded_at);
        const rows = open.map((a) => {
          const problem = wf.approvalProblem(a);
          return { ...a, live: !problem, problem: problem || undefined };
        });
        const live = rows.filter((a) => a.live);
        const stale = rows.filter((a) => !a.live);
        if (boolFlag(flags, 'json')) {
          process.stdout.write(
            JSON.stringify(
              { cleaned, live, stale: boolFlag(flags, 'all') ? stale : stale.length },
              null,
              2,
            ) + '\n',
          );
          return;
        }
        if (cleaned.length) {
          console.log(`已清理失效审批 ${cleaned.length} 条：`);
          for (const r of cleaned) console.log(`  - ${r.id} (${r.repo}): ${r.problem}`);
          console.log('');
        }
        console.log(`可操作的提交审批: ${live.length}`);
        for (const a of live) {
          const state = a.approved_at ? '已批准待提交' : '待批准';
          console.log(
            `  ${a.id} [${state}] ${a.repo}${a.milestone ? '/' + a.milestone : ''} · ${a.files.length} 个文件`,
          );
          console.log(`      ${a.message.split('\n')[0].slice(0, 120)}`);
        }
        if (stale.length) {
          console.log(
            `\n失效审批: ${stale.length} 条${boolFlag(flags, 'all') ? '' : '（加 --all 展开，--cleanup 清理）'}`,
          );
          if (boolFlag(flags, 'all')) {
            for (const a of stale) console.log(`  - ${a.id} ${a.repo}: ${a.problem}`);
          }
        }
        return;
      }

      case 'timebox-list': {
        const wf = resolveWorkflow(flags);
        const list = wf.listTimeboxes({ all: boolFlag(flags, 'all') });
        if (boolFlag(flags, 'json')) {
          process.stdout.write(JSON.stringify(list, null, 2) + '\n');
          return;
        }
        if (!list.length) {
          console.log('没有活跃时间盒。');
          const health = wf.timeboxTickHealth();
          if (health) console.log(`WARN: ${health}`);
          return;
        }
        for (const v of list) console.log(formatTimeboxLine(v));
        const health = wf.timeboxTickHealth();
        if (health) console.log(`WARN: ${health}`);
        return;
      }

      case 'timebox-done': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow timebox-done <id> [--note TEXT]');
        const v = wf.doneTimebox({
          id,
          caller: { role: 'user' },
          note: typeof flags.note === 'string' ? flags.note : undefined,
        });
        console.log(formatTimeboxLine(v));
        return;
      }

      case 'timebox-extend': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        const minutes = Number(flags.minutes);
        if (!id || !Number.isFinite(minutes) || minutes <= 0) {
          throw new Error('用法: mpt-workflow timebox-extend <id> --minutes N [--reason TEXT]');
        }
        const v = wf.extendTimebox({
          id,
          caller: { role: 'user' },
          minutes,
          reason: typeof flags.reason === 'string' ? flags.reason : undefined,
        });
        console.log(formatTimeboxLine(v));
        return;
      }

      case 'timebox-approve-extension': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        const approved = boolFlag(flags, 'approve');
        const denied = boolFlag(flags, 'deny');
        if (!id || approved === denied) {
          throw new Error(
            '用法: mpt-workflow timebox-approve-extension <id> --approve|--deny [--note TEXT]',
          );
        }
        const v = wf.approveTimeboxExtension({
          id,
          caller: { role: 'user' },
          approved,
          note: typeof flags.note === 'string' ? flags.note : undefined,
        });
        console.log(formatTimeboxLine(v));
        return;
      }

      case 'timebox-tick': {
        const wf = resolveWorkflow(flags);
        const once = boolFlag(flags, 'once');
        if (flags.interval !== undefined && typeof flags.interval !== 'string') {
          throw new Error('--interval 必须 >= 200 毫秒');
        }
        const interval = flags.interval === undefined ? 10_000 : Number(flags.interval);
        if (!Number.isFinite(interval) || interval < 200) {
          throw new Error('--interval 必须 >= 200 毫秒');
        }
        if (once) {
          const r = wf.tickTimeboxes();
          console.log(`timebox tick: pushed=${r.pushed} changed=${r.changed.length}`);
          return;
        }
        let stopping = false;
        let wake: (() => void) | undefined;
        const stop = () => {
          stopping = true;
          wake?.();
        };
        process.on('SIGINT', stop);
        process.on('SIGTERM', stop);
        console.log(`timebox tick daemon: interval=${interval}ms（Ctrl-C 退出）`);
        while (!stopping) {
          try {
            const r = wf.tickTimeboxes();
            if (r.pushed || r.changed.length) {
              console.log(`timebox tick: pushed=${r.pushed} changed=${r.changed.length}`);
            }
          } catch (e) {
            console.error(`timebox tick error: ${(e as Error).message}`);
          }
          if (stopping) break;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              wake = undefined;
              resolve();
            }, interval);
            wake = () => {
              clearTimeout(timer);
              wake = undefined;
              resolve();
            };
          });
        }
        return;
      }

      case 'ops-list': {
        const wf = resolveWorkflow(flags);
        wf.reconcileOpsJobs();
        const all = wf.opsApprovals();
        if (!all.length) {
          console.log('没有运维审批。');
          return;
        }
        const showAll = boolFlag(flags, 'all');
        const active = all.filter((a) => opsApprovalPendingOrActive(a));
        const recent = all.filter((a) => !active.includes(a)).slice(0, 10);
        const list = showAll ? all : [...active, ...recent];
        if (!showAll && all.length > list.length) {
          console.log(
            `显示 active ${active.length} 条 + 最近历史 ${recent.length} 条（共 ${all.length} 条；--all 查看全部）`,
          );
        }
        for (const a of list) {
          const inFlight = opsInFlight(a);
          const state = inFlight ? 'running' : opsApprovalState(a);
          console.log(
            `${safeText(a.id)} [${state}${a.read_only ? ',read_only' : ''}] ${safeText(a.target)} · ${safeText(a.repo)} · ${safeText(a.requested_by)}`,
          );
          if (a.summary) console.log(`    做什么: ${safeText(a.summary)}`);
          const advisory = [
            ...opsCommandAdvisory(a.command),
            ...opsResourceAdvisory(a.target, a.resources),
          ];
          if (advisory.length) {
            console.log('    命令规范提示:');
            for (const w of advisory) console.log(`      - ${safeText(w)}`);
          }
          console.log('    命令:');
          for (const line of a.command.split(/\r?\n/)) console.log(`      ${safeText(line)}`);
          console.log(`    为什么: ${safeText(a.reason)}`);
          if (a.artifact) console.log(`    artifact: ${safeText(a.artifact)}`);
          if (a.rollback) console.log(`    回滚: ${safeText(a.rollback)}`);
          console.log(`    资源: ${opsResourcesOf(a).map(safeText).join(', ')}`);
          const conflicts = wf.opsConflictsFor(a, { includePending: true });
          if (conflicts.length) {
            console.log(
              `    资源冲突: ${conflicts
                .map((c) => `${c.id}(${c.resources.map(safeText).join('/')})`)
                .join(', ')}`,
            );
          }
          if (a.parallel_confirmed_at) {
            console.log(
              `    已确认并行: ${a.parallel_confirmed_by ?? '?'} @ ${a.parallel_confirmed_at}` +
                (a.parallel_confirm_reason ? `（${safeText(a.parallel_confirm_reason)}）` : ''),
            );
          }
          console.log(`    超时: ${formatOpsTimeout(a.timeout_ms)}  过期: ${a.expires_at}`);
        }
        return;
      }

      case 'ops-approve': {
        const wf = resolveWorkflow(flags);
        const ids = positional.slice(1);
        if (!ids.length) throw new Error('用法: mpt-workflow ops-approve <op-id> [more-ids...]');
        const opts = {
          confirmParallel: boolFlag(flags, 'confirm-parallel'),
          parallelReason:
            typeof flags['parallel-reason'] === 'string' ? flags['parallel-reason'] : undefined,
        };
        if (ids.length === 1) {
          const a = wf.approveOps(ids[0], 'user', undefined, opts);
          console.log(`已批准运维操作 ${a.id}（${a.target}）。`);
          if (a.parallel_confirmed_at) {
            console.log(`已确认并行: ${a.parallel_confirm_reason ?? ''}`);
          }
          console.log('agent 现在可以调用 ops_apply。');
          return;
        }
        const results = wf.approveOpsMany(
          ids.map((id) => ({ id })),
          'user',
          opts,
        );
        for (const r of results) {
          console.log(r.ok ? `已批准 ${r.id}` : `批准失败 ${r.id}: ${r.error}`);
        }
        if (results.some((r) => !r.ok)) process.exitCode = 1;
        return;
      }

      case 'ops-run': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow ops-run <op-id> [--wait-ms N]');
        let waitMs: number | undefined;
        if (typeof flags['wait-ms'] === 'string') {
          const n = Number(flags['wait-ms']);
          if (!Number.isFinite(n) || n < 0) throw new Error('--wait-ms 必须是非负数字');
          waitMs = n;
        }
        // CLI is intentionally foreground by default: if this process exits
        // early there is no MCP server left to finalize, so wait until the
        // command timeout unless the caller explicitly passes --wait-ms.
        const r = await wf.applyOps({ id, role: 'user', waitMs: waitMs ?? 3_700_000 });
        if (r.running) {
          console.log(`${r.approval.id} 正在后台执行（不要重复 ops-run）`);
          console.log(`日志: ${r.logFile}`);
          console.log(`用 mpt-workflow ops-status ${r.approval.id} 查看进度。`);
          if (r.output) console.log(r.output.slice(-2000));
          return;
        }
        console.log(
          `${r.approval.id} exit=${r.exitCode} head=${r.head} tree=${r.tree || '(clean)'} dirty=${r.dirty}`,
        );
        console.log(`证据: ${r.evidenceFile}`);
        console.log(`日志: ${r.logFile}`);
        if (r.output) console.log(r.output.slice(-4000));
        return;
      }

      case 'ops-status': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow ops-status <op-id> [--tail N] [--json]');
        const tailLines =
          typeof flags.tail === 'string' && Number.isFinite(Number(flags.tail))
            ? Math.max(1, Number(flags.tail))
            : 40;
        const r = wf.opsStatus(id, { tailBytes: tailLines * 400 });
        if (boolFlag(flags, 'json')) {
          process.stdout.write(JSON.stringify(r, null, 2) + '\n');
          return;
        }
        const j = r.job;
        console.log(`${safeText(r.approval.id)} [${r.state}] ${safeText(r.approval.target)}`);
        console.log(
          `仓库: ${safeText(r.approval.repo)} · 日志: ${safeText(r.logFile ?? '(未找到)')}`,
        );
        if (j) {
          console.log(
            `开始: ${j.started_at}${j.finished_at ? ` · 结束: ${j.finished_at}` : ''}` +
              ` · exit=${j.exit_code ?? '?'}${j.pid ? ` · pid=${j.pid}` : ''}`,
          );
          if (j.evidence_file) console.log(`证据: ${safeText(j.evidence_file)}`);
        }
        if (r.outputTail) {
          console.log('\n--- 日志尾部 ---');
          console.log(r.outputTail.slice(-tailLines * 400).trimEnd());
        }
        return;
      }

      case 'markdown-list': {
        const wf = resolveWorkflow(flags);
        const globs = wf.mainMarkdownAllow();
        console.log('Markdown 白名单:');
        if (!globs.length) console.log('  （空）');
        for (const g of globs) console.log(`  - ${g}`);
        const list = wf.markdownRequests();
        if (!list.length) {
          console.log('没有 Markdown 审批。');
          return;
        }
        console.log('Markdown 审批:');
        for (const r of list) {
          const state = markdownRequestState(r);
          console.log(
            `${r.id} [${state}] ${r.kind}${r.repo ? ` ${r.repo}:` : ':'} ${r.paths.join(', ')}`,
          );
          console.log(`    reason: ${r.reason}`);
          if (r.grant_expires_at) console.log(`    写权限至: ${r.grant_expires_at}`);
        }
        return;
      }

      case 'markdown-approve': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow markdown-approve <md-id>');
        const r = wf.approveMarkdown(id, 'user');
        console.log(
          r.kind === 'whitelist'
            ? `已应用 Markdown 白名单变更 ${r.id}。记得通过 root commit 提交 program.yaml。`
            : `已批准 Markdown 写权限 ${r.id}（30 分钟）。`,
        );
        return;
      }

      case 'markdown-cancel': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow markdown-cancel <md-id> [--reason TEXT]');
        const reason = typeof flags.reason === 'string' ? flags.reason : undefined;
        const r = wf.cancelMarkdown(id, 'user', reason);
        console.log(`已取消 Markdown 审批 ${r.id}。`);
        return;
      }

      case 'orca-list': {
        const wf = resolveWorkflow(flags);
        const list = wf.orcaRequests();
        if (!list.length) {
          console.log('没有 Orca 例外申请。');
          return;
        }
        for (const r of list) {
          console.log(
            `${r.id} [${orcaRequestState(r)}] ${r.requested_by}${r.repo ? `@${r.repo}` : ''}`,
          );
          console.log(`    command: ${r.command}`);
          console.log(`    reason: ${r.reason}`);
          if (r.approved_by) console.log(`    approved_by: ${r.approved_by}`);
          if (r.grant_expires_at) console.log(`    有效至: ${r.grant_expires_at}`);
          if (r.used_at) console.log(`    used_at: ${r.used_at}`);
        }
        return;
      }

      case 'orca-approve': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow orca-approve <orc-id>');
        const r = wf.approveOrca(id, 'user');
        console.log(`已批准 Orca 例外 ${r.id}（至 ${r.grant_expires_at}）：${r.command}`);
        return;
      }

      case 'orca-cancel': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow orca-cancel <orc-id> [--reason TEXT]');
        const reason = typeof flags.reason === 'string' ? flags.reason : undefined;
        const r = wf.cancelOrca(id, 'user', reason);
        console.log(`已取消 Orca 例外申请 ${r.id}。`);
        return;
      }

      case 'ops-cancel': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow ops-cancel <op-id> [--reason TEXT]');
        const reason = typeof flags.reason === 'string' ? flags.reason : undefined;
        const a = wf.cancelOps(id, 'user', reason);
        console.log(`已取消运维审批 ${a.id}（${a.target}）。`);
        return;
      }

      case 'incident-list': {
        const wf = resolveWorkflow(flags);
        const list = wf.incidents();
        if (!list.length) {
          console.log('没有事故记录。');
          return;
        }
        for (const i of list) {
          console.log(`${i.id} [${incidentState(i)}] ${i.kind} · ${i.summary}`);
          console.log(`    文档: ${i.doc_path}`);
          console.log(`    窗口: ${i.opened_at} → ${i.expires_at}`);
        }
        return;
      }

      case 'incident-open': {
        const wf = resolveWorkflow(flags);
        const role = readRoleLease(wf.root)?.role ?? 'user';
        const kind = flags.kind === 'dev' ? 'dev' : flags.kind === 'ops' ? 'ops' : null;
        const summary = typeof flags.summary === 'string' ? flags.summary : '';
        if (!kind || !summary) {
          throw new Error(
            '用法: mpt-workflow incident-open --kind dev|ops --summary TEXT [--severity S] [--ttl-minutes N]',
          );
        }
        const inc = wf.openIncident({
          kind,
          summary,
          severity: typeof flags.severity === 'string' ? flags.severity : undefined,
          role,
          ttlMinutes:
            typeof flags['ttl-minutes'] === 'string' ? Number(flags['ttl-minutes']) : undefined,
        });
        console.log(`事故已开启: ${inc.id}（${inc.kind}）`);
        console.log(`文档: ${inc.doc_path}`);
        return;
      }

      case 'incident-close': {
        const wf = resolveWorkflow(flags);
        const role = readRoleLease(wf.root)?.role ?? 'user';
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow incident-close <inc-id> [--summary TEXT]');
        const inc = wf.closeIncident(
          id,
          role,
          typeof flags.summary === 'string' ? flags.summary : undefined,
        );
        console.log(`事故已关闭: ${inc.id}`);
        return;
      }

      case 'incident-abort': {
        const wf = resolveWorkflow(flags);
        const role = readRoleLease(wf.root)?.role ?? 'user';
        const id = positional[1];
        if (!id) throw new Error('用法: mpt-workflow incident-abort <inc-id> [--reason TEXT]');
        const inc = wf.abortIncident(
          id,
          role,
          typeof flags.reason === 'string' ? flags.reason : undefined,
        );
        console.log(`事故已中止: ${inc.id}`);
        return;
      }

      case 'commit': {
        const wf = resolveWorkflow(flags);
        const id = positional[1];
        if (!id)
          throw new Error(
            '用法: mpt-workflow commit <approval-id> [--allow-path PATH]... [--reason TEXT]',
          );
        const a = resolveApproval(wf.root, id);
        if (!a) throw new Error(`找不到审批 ${id}`);
        const rawAllow = Array.isArray(flags['allow-path'])
          ? flags['allow-path'].map(String)
          : typeof flags['allow-path'] === 'string'
            ? [flags['allow-path']]
            : [];
        const allowPaths = rawAllow
          .flatMap((p) => p.split(','))
          .map((p) => p.trim())
          .filter(Boolean);
        const allowReason = typeof flags.reason === 'string' ? flags.reason : undefined;
        if (allowPaths.length && !allowReason) {
          throw new Error('使用 --allow-path 时必须同时给出 --reason');
        }
        const r = wf.commitApproved({
          repoId: a.repo,
          approvalId: id,
          role: 'user',
          allowPaths,
          allowReason,
        });
        console.log(`已提交 ${a.repo} @ ${(r as { head: string }).head}`);
        return;
      }

      case 'role': {
        const wf = resolveWorkflow(flags);
        const rawRole = String(positional[1] || '');
        let role = rawRole as Role;
        let domainToken = typeof flags.domain === 'string' ? flags.domain.trim() : '';
        if (rawRole.startsWith('main@')) {
          role = 'main';
          domainToken = rawRole.slice('main@'.length).trim();
        }
        if (!['main', 'plan', 'todo', 'ops', 'test', 'user'].includes(role)) {
          throw new Error(
            '用法: mpt-workflow role <main|main@domain|plan|todo|ops|test|user> [--domain NAME] [--repo NAME] [--lane M3] [--mailbox term_|bot:...] [--session ID]',
          );
        }
        let domain: ReturnType<typeof domainByToken> = null;
        if (domainToken) {
          if (role !== 'main') throw new Error('domain 只适用于 main');
          domain = domainByToken(wf.cfg.orca, domainToken);
          if (!domain) {
            throw new Error(`未知域 ${domainToken}；请在 program.yaml orca.domains 中配置`);
          }
        }
        const repo = domain ? undefined : typeof flags.repo === 'string' ? flags.repo : undefined;
        const session = typeof flags.session === 'string' ? flags.session : undefined;
        const lane = typeof flags.lane === 'string' ? flags.lane : undefined;
        const mailbox =
          (typeof flags.mailbox === 'string' ? flags.mailbox : undefined) ?? domain?.mailbox;
        if (lane && role !== 'todo' && role !== 'test') {
          throw new Error('--lane 只适用于 todo/test');
        }
        const laneState = repo && lane ? wf.laneFor(repo, lane) : null;
        const botHome = botHomeForMailbox(mailbox);
        const lease = setRoleLease(
          wf.root,
          {
            role,
            repo,
            lane,
            mailbox,
            worktree: laneState?.worktree_abs,
            domain: domain?.id,
            repos: domain?.repos,
            botHome,
            at: new Date().toISOString(),
          },
          session,
        );
        const roleLabel = domain ? `main@${domain.id}` : role;
        console.log(
          `会话角色 = ${roleLabel}${domain ? `（${domain.repos.join(', ')}）` : repo ? ` @ ${repo}` : ''}${lane ? ` / ${lane}` : ''}（session ${sessionDisplay(lease.session)}）`,
        );
        try {
          wf.nameSession({ role, repo, lane, domain: domain?.id }, lease.mailbox);
        } catch {
          /* naming is cosmetic */
        }
        console.log(
          describeAcl(role, domain ? { domain: domain.id, repos: domain.repos, botHome } : {}),
        );
        return;
      }

      case 'acl': {
        const role = positional[1] || 'todo';
        if (!isRole(role)) {
          throw new Error('用法: mpt-workflow acl <main|plan|todo|ops|user>');
        }
        console.log(describeAcl(role));
        return;
      }

      case 'web': {
        const wf = resolveWorkflow(flags);
        const port = typeof flags.port === 'string' ? Number(flags.port) : 7788;
        await startWebServer(wf, port);
        return;
      }

      case 'mcp': {
        const rootArg = typeof flags.root === 'string' ? flags.root : process.cwd();
        const root = findRoot(path.resolve(rootArg));
        if (!root) throw new Error(`未找到 .workflow/program.yaml（从 ${rootArg} 向上）`);
        await runMcpServer({
          root,
          role: typeof flags.role === 'string' ? (flags.role as Role) : undefined,
          repo: typeof flags.repo === 'string' ? flags.repo : undefined,
        });
        return;
      }

      case 'orca': {
        const wf = resolveWorkflow(flags);
        const sub = positional[1] || 'status';
        if (sub === 'status') {
          if (boolFlag(flags, 'reconcile')) {
            console.log(wf.agentStatus(true, true));
            return;
          }
          const agents = wf.orcaAgents
            .list()
            .slice()
            .sort((a, b) => a.actor.localeCompare(b.actor));
          const lanes = wf.lanes
            .open()
            .slice()
            .sort((a, b) => a.lane_id.localeCompare(b.lane_id));
          const refresh = boolFlag(flags, 'refresh');
          const tddOn = wf.tddConfigured();
          let workers: Record<string, unknown>[] | null = null;
          let workersError: string | undefined;
          if (refresh) {
            const res = listWorkers(wf.cfg.orca);
            if (!res.ok) {
              workersError = res.error || '未知错误';
            } else {
              const list = (res.json as { result?: { workers?: unknown } } | undefined)?.result
                ?.workers;
              workers = Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
            }
          }
          if (boolFlag(flags, 'json')) {
            process.stdout.write(
              JSON.stringify(
                {
                  enabled: wf.orcaIsEnabled(),
                  tdd: tddOn,
                  agents,
                  lanes,
                  workers,
                  workersError,
                },
                null,
                2,
              ) + '\n',
            );
            return;
          }
          console.log(
            `Orca: ${wf.orcaIsEnabled() ? 'enabled' : 'disabled'}` +
              (wf.cfg.orca ? ` · hierarchy=${wf.cfg.orca.hierarchy ?? 'strict'}` : '') +
              ` · TDD ${tddOn ? 'on' : 'off（orca.tdd: false）'}`,
          );
          console.log(
            tddOn
              ? 'TDD 流程: red → green → verify → commit（1.14 默认；TODO frontmatter tdd: false 单里程碑退出，ops 仓不适用）'
              : 'TDD 流程: off（经典 claim → implement → complete → accept）',
          );
          console.log(`Agents: ${agents.length}`);
          if (!agents.length) console.log('  （没有绑定；bootstrap(role=...) 后出现）');
          for (const a of agents) {
            const where = [a.repo, a.milestone].filter(Boolean).join('/');
            console.log(
              `  ${a.actor}  [${a.state || 'bound'}]  ${a.role}${where ? ` · ${where}` : ''}`,
            );
            console.log(
              `      邮箱 ${a.mailbox ?? '未绑定'} · dispatch ${a.dispatch ?? '—'}${a.parent ? ` · parent ${a.parent}` : ''}`,
            );
            console.log(
              `      最近活跃 ${relTime(a.last_seen)}${a.session ? ` · session ${a.session}` : ''}`,
            );
          }
          console.log('');
          console.log(`Lanes: ${lanes.length}`);
          if (!lanes.length) {
            console.log('  （没有 lane；plan 调用 agent_spawn(todo, milestone=...) 后出现）');
          }
          for (const l of lanes) printLaneDetail(l, wf.orcaAgents.get(l.actor), tddOn);
          if (refresh) {
            console.log('');
            if (workersError) {
              console.log(`Orca workers: 查询失败（${workersError}）`);
            } else {
              const list = workers || [];
              console.log(`Orca workers: ${list.length}`);
              for (const w of list.slice(0, 30)) {
                console.log(
                  `  ${String(w.dispatchId ?? w.dispatch ?? w.id ?? '?')}  ${String(w.state ?? w.liveness ?? '?')}  ${String(w.taskTitle ?? '')}`,
                );
              }
            }
          }
          return;
        }
        if (sub === 'stop') {
          const roleArg = positional[2] as Role | undefined;
          const laneFlag = typeof flags.lane === 'string' ? flags.lane : undefined;
          const repoFlag = typeof flags.repo === 'string' ? flags.repo : undefined;
          const milestoneFlag = typeof flags.milestone === 'string' ? flags.milestone : undefined;
          if (!roleArg && !laneFlag && !(repoFlag && milestoneFlag)) {
            throw new Error(
              '用法: mpt-workflow orca stop <todo|test> [--lane LANE | --repo NAME --milestone M] [--reason TEXT]',
            );
          }
          let res: ReturnType<Workflow['agentStop']>;
          try {
            res = wf.agentStop({
              caller: { role: 'user' },
              role: roleArg,
              repoId: repoFlag,
              milestone: milestoneFlag,
              laneId: laneFlag,
              reason: typeof flags.reason === 'string' ? flags.reason : undefined,
            });
          } catch (e) {
            throw new Error(
              `${(e as Error).message}；用 mpt-workflow orca status 查看 lane 与 dispatch`,
            );
          }
          if (res.stopped) {
            console.log(
              res.lane
                ? `已停止 lane ${res.lane.lane_id}（${res.lane.actor}）`
                : `已停止 dispatch ${res.dispatch ?? '?'}`,
            );
            return;
          }
          if (res.pending) {
            console.log(`停止请求已交给父 agent：${res.error ?? '等待父 agent 执行 agent_stop'}`);
            process.exitCode = 1;
            return;
          }
          throw new Error(
            `停止失败：${res.error ?? '未知错误'}${res.dispatch ? `（dispatch ${res.dispatch}）` : ''}；` +
              '用 mpt-workflow orca status 查看 lane 与 dispatch',
          );
        }
        if (sub === 'lane') {
          const action = positional[2] || 'list';
          if (action === 'list') {
            const lanes = wf.lanes
              .open()
              .slice()
              .sort((a, b) => a.lane_id.localeCompare(b.lane_id));
            if (boolFlag(flags, 'json')) {
              process.stdout.write(
                JSON.stringify(
                  lanes.map((l) => ({
                    ...l,
                    worker: wf.orcaAgents.get(l.actor) ?? null,
                  })),
                  null,
                  2,
                ) + '\n',
              );
              return;
            }
            const tddOn = wf.tddConfigured();
            if (!lanes.length) {
              console.log(`没有 lane。TDD ${tddOn ? 'on' : 'off（orca.tdd: false）'}`);
              return;
            }
            console.log(
              `Lanes: ${lanes.length} · TDD ${tddOn ? 'on（red → green → verify → commit）' : 'off（orca.tdd: false）'}`,
            );
            for (const l of lanes)
              printLaneDetail(l, wf.orcaAgents.get(l.actor), tddOn && !wf.repoIsOps(l.repo));
            return;
          }
          if (action === 'merge') {
            const target = positional[3];
            const { laneId, repoId } = resolveLaneTarget(
              wf,
              target,
              typeof flags.lane === 'string' ? flags.lane : undefined,
              typeof flags.repo === 'string' ? flags.repo : undefined,
            );
            const mode = flags.mode === 'record' ? 'record' : 'local';
            let lane: LaneState;
            try {
              lane = wf.laneMerge({
                caller: { role: 'user' },
                laneId,
                repoId,
                milestone: typeof flags.milestone === 'string' ? flags.milestone : undefined,
                mode,
                mergedSha:
                  typeof flags['merged-sha'] === 'string' ? flags['merged-sha'] : undefined,
                force: boolFlag(flags, 'force'),
              });
            } catch (e) {
              throw new Error(
                `${(e as Error).message}；用 mpt-workflow orca lane list 查看可用 lane`,
              );
            }
            console.log(`lane ${lane.lane_id} 已合并（${mode}）`);
            console.log(`  sha ${lane.merged_sha ?? '?'} · 分支 ${lane.branch}`);
            console.log(`  下一步: mpt-workflow orca lane release ${lane.lane_id}`);
            return;
          }
          if (action === 'release') {
            const target = positional[3];
            const { laneId, repoId } = resolveLaneTarget(
              wf,
              target,
              typeof flags.lane === 'string' ? flags.lane : undefined,
              typeof flags.repo === 'string' ? flags.repo : undefined,
            );
            let lane: LaneState;
            try {
              lane = wf.laneRelease({
                caller: { role: 'user' },
                laneId,
                repoId,
                milestone: typeof flags.milestone === 'string' ? flags.milestone : undefined,
                force: boolFlag(flags, 'force'),
              });
            } catch (e) {
              throw new Error(
                `${(e as Error).message}；用 mpt-workflow orca lane list 查看可用 lane`,
              );
            }
            console.log(`lane ${lane.lane_id} 已释放（worktree 已删除）`);
            return;
          }
          throw new Error('用法: mpt-workflow orca lane list|merge|release');
        }
        throw new Error('用法: mpt-workflow orca status|stop|lane ...');
      }

      case 'hook': {
        const sub = positional[1];
        if (sub === 'pretool') process.exitCode = runPretool();
        else if (sub === 'session-start') process.exitCode = runSessionStart();
        else if (sub === 'pre-commit') process.exitCode = runPreCommit();
        else throw new Error('用法: mpt-workflow hook pretool|session-start|pre-commit');
        return;
      }

      default:
        console.log(usage());
        process.exitCode = 1;
    }
  } catch (e) {
    console.error(`错误: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}

main();
