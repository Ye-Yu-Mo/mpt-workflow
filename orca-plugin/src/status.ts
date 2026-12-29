import path from 'node:path';
import type { LaneFocus } from './root';

export interface StatusMilestone {
  id: string;
  title?: string;
  status: string;
}

export interface StatusRepo {
  id: string;
  path?: string;
  absPath?: string;
  currentMilestone?: StatusMilestone | null;
  milestones?: StatusMilestone[];
}

export interface StatusPhase {
  id: string;
  title?: string;
  status: string;
  repos?: string[];
}

export interface StatusQuestion {
  id?: string;
  status?: string;
  blocking?: boolean;
}

export interface StatusNext {
  actor?: string;
  action?: string;
  detail?: string;
  repo?: string;
  milestone?: string;
  blocking?: boolean;
}

export interface StatusJson {
  program: string;
  root: string;
  phases?: StatusPhase[];
  repos: StatusRepo[];
  questions?: StatusQuestion[];
  blockingQuestions?: unknown[];
  next?: StatusNext[];
}

export interface InboxJson {
  unread?: number;
  total?: number;
}

export type StatusTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface StatusView {
  visible: boolean;
  text: string;
  tone: StatusTone;
  tooltip: string;
}

export interface StatusInput {
  status: StatusJson;
  inbox?: InboxJson | null;
  focusPath?: string | null;
  lane?: LaneFocus | null;
}

export function hiddenStatusView(): StatusView {
  return {
    visible: false,
    text: 'mpt',
    tone: 'neutral',
    tooltip: 'mpt-workflow: 当前工作区不是 mpt-workflow 根目录',
  };
}

export function errorStatusView(message: string): StatusView {
  return {
    visible: true,
    text: 'mpt 错误',
    tone: 'danger',
    tooltip: truncate(`mpt-workflow 状态读取失败\n${message}`, TOOLTIP_MAX),
  };
}

function normalize(p: string): string {
  const resolved = path.resolve(p);
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved;
}

function within(repoPath: string, focusPath: string): boolean {
  const repo = normalize(repoPath);
  const focus = normalize(focusPath);
  return focus === repo || focus.startsWith(repo + path.sep);
}

/** Pick the repo/milestone the focused Orca workspace belongs to. */
export function selectFocus(
  status: StatusJson,
  focusPath?: string | null,
  lane?: LaneFocus | null,
): { repo: StatusRepo | null; milestone: StatusMilestone | null } {
  const repos = status.repos ?? [];
  if (lane) {
    const repo = repos.find((r) => r.id === lane.repo) ?? null;
    const milestone =
      repo?.milestones?.find((m) => m.id === lane.milestone) ?? repo?.currentMilestone ?? null;
    return { repo, milestone };
  }
  if (focusPath) {
    let best: StatusRepo | null = null;
    let bestLen = -1;
    for (const repo of repos) {
      const abs = repo.absPath || repo.path;
      if (!abs) continue;
      const absPath = path.isAbsolute(abs) ? abs : path.resolve(status.root, abs);
      if (within(absPath, focusPath)) {
        const len = normalize(absPath).length;
        if (len > bestLen) {
          best = repo;
          bestLen = len;
        }
      }
    }
    if (best) {
      return { repo: best, milestone: best.currentMilestone ?? null };
    }
  }
  // Focused workspace is the umbrella root (or unknown): prefer the repo the
  // first next action names, then the first repo with a current milestone.
  const nextRepo = status.next?.find((n) => n.repo)?.repo;
  if (nextRepo) {
    const repo = repos.find((r) => r.id === nextRepo);
    if (repo) return { repo, milestone: repo.currentMilestone ?? null };
  }
  const active = repos.find((r) => r.currentMilestone);
  if (active) return { repo: active, milestone: active.currentMilestone ?? null };
  return { repo: repos[0] ?? null, milestone: repos[0]?.currentMilestone ?? null };
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}

/** Orca validates status bar tooltips at <=256 characters. */
const TOOLTIP_MAX = 256;

export function buildStatusView(input: StatusInput): StatusView {
  const { status, inbox, focusPath, lane } = input;
  const repos = status.repos ?? [];
  const { repo, milestone } = selectFocus(status, focusPath, lane);
  const questions = status.questions ?? [];
  const openQuestions = questions.filter(
    (q) => q.status === 'open' || q.status === 'answered',
  ).length;
  const blocking = status.blockingQuestions?.length ?? 0;
  const unread = typeof inbox?.unread === 'number' ? inbox.unread : null;

  const total = repo?.milestones?.length ?? 0;
  const done =
    repo?.milestones?.filter((m) => m.status === 'accepted' || m.status === 'committed').length ??
    0;
  const allDone = Boolean(repo && total > 0 && done === total && !milestone);

  let base: string;
  if (milestone) base = `${milestone.id} ${milestone.status}`;
  else if (repo) base = allDone ? '全部完成' : '无活跃 M';
  else base = status.program || 'mpt';

  const parts = [base];
  if (unread !== null && unread > 0) parts.push(`${unread} 未读`);
  if (blocking > 0) parts.push(`${blocking} 阻塞`);
  const text = parts.join(' · ');

  let tone: StatusTone = 'neutral';
  if (blocking > 0 || milestone?.status === 'rejected') tone = 'danger';
  else if ((unread !== null && unread > 0) || openQuestions > 0) tone = 'warning';
  else if (allDone) tone = 'success';
  else if (milestone) tone = 'accent';

  const lines: string[] = [`mpt-workflow · ${status.program}`, status.root];
  if (status.phases?.length) {
    lines.push(
      `阶段: ${status.phases.map((p) => `${p.id}「${p.title ?? ''}」${p.status}`).join(' · ')}`,
    );
  }
  for (const r of repos) {
    const cur = r.currentMilestone;
    const rTotal = r.milestones?.length ?? 0;
    const rDone =
      r.milestones?.filter((m) => m.status === 'accepted' || m.status === 'committed').length ?? 0;
    lines.push(
      `${r.id}: ${cur ? `${cur.id} ${cur.status}` : rTotal > 0 && rDone === rTotal ? '全部完成' : '无活跃 M'}（${rDone}/${rTotal}）`,
    );
  }
  if (lane) {
    lines.push(`Lane: ${lane.laneId || `${lane.repo}/${lane.milestone}`}`);
  }
  lines.push(
    `未读: ${unread === null ? '未知' : unread} · 待处理问题: ${openQuestions}（阻塞 ${blocking}）`,
  );
  for (const n of (status.next ?? []).slice(0, 3)) {
    const where = [n.repo, n.milestone].filter(Boolean).join('/');
    lines.push(
      `下一步: [${n.actor ?? '?'}] ${n.action ?? ''}${where ? ` (${where})` : ''}`.trimEnd(),
    );
  }
  return { visible: true, text, tone, tooltip: truncate(lines.join('\n'), TOOLTIP_MAX) };
}
