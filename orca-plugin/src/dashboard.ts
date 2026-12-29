import { runCliJson } from './cli';
import type {
  DashboardData,
  SnapshotApproval,
  SnapshotMessage,
  SnapshotMilestone,
  SnapshotNext,
  SnapshotPhase,
  SnapshotQuestion,
  SnapshotRepo,
  SnapshotTimebox,
} from './protocol';

interface RawMilestone {
  id: string;
  title?: string;
  status: string;
  lane?: { lane_id?: string } | null;
}

interface RawRepo {
  id: string;
  phase?: string;
  currentMilestone?: RawMilestone | null;
  milestones?: RawMilestone[];
  git?: { branch?: string; shortHead?: string; dirty?: boolean };
}

interface RawStatus {
  program: string;
  root: string;
  generatedAt?: string;
  phases?: { id: string; title?: string; status: string }[];
  repos: RawRepo[];
  next?: {
    actor: string;
    action: string;
    detail?: string;
    repo?: string;
    milestone?: string;
    lane?: string;
    blocking?: boolean;
  }[];
  questions?: unknown[];
  blockingQuestions?: unknown[];
}

interface RawQuestion {
  id: string;
  status: string;
  from?: unknown;
  to?: unknown;
  blocking?: boolean;
  context?: string;
  recommendation?: string;
  answer?: string;
  resolution?: string;
  date?: string;
  repo?: string;
  lane?: string;
}

interface RawMessage {
  id: string;
  from?: unknown;
  to?: unknown;
  kind?: string;
  subject?: string;
  body?: string;
  status?: string;
  blocking?: boolean;
  created_at?: string;
  repo?: string;
}

interface RawInbox {
  unread?: number;
  total?: number;
  messages?: RawMessage[];
}

interface RawApproval {
  id: string;
  repo: string;
  milestone?: string;
  message?: string;
  requested_by?: string;
  files?: unknown[];
  created_at?: string;
  approved_at?: string;
  live?: boolean;
  problem?: string;
}

interface RawApprovals {
  live?: RawApproval[];
  stale?: RawApproval[];
}

interface RawTimebox {
  id: string;
  title?: string;
  owner?: unknown;
  assigner?: unknown;
  state?: string;
  status?: string;
  start_at?: string;
  due_at?: string;
  remaining_ms?: number;
  elapsed_ms?: number;
  window_sec?: number;
  extension_request?: { minutes?: number } | null;
}

function actorText(value: unknown): string {
  if (typeof value === 'string') return value || '?';
  if (value && typeof value === 'object') {
    const o = value as { role?: unknown; repo?: unknown; lane?: unknown };
    const role = typeof o.role === 'string' ? o.role : '?';
    const repo = typeof o.repo === 'string' ? `@${o.repo}` : '';
    const lane = typeof o.lane === 'string' ? `/${o.lane}` : '';
    return `${role}${repo}${lane}`;
  }
  return '?';
}

function mapMilestone(m: RawMilestone): SnapshotMilestone {
  const laneId = m.lane && typeof m.lane.lane_id === 'string' ? m.lane.lane_id : undefined;
  return { id: m.id, title: m.title ?? '', status: m.status, lane: laneId };
}

function mapRepo(r: RawRepo): SnapshotRepo {
  const milestones = (r.milestones ?? []).map(mapMilestone);
  const done = milestones.filter((m) => m.status === 'accepted' || m.status === 'committed').length;
  return {
    id: r.id,
    phase: r.phase,
    current: r.currentMilestone ? mapMilestone(r.currentMilestone) : null,
    total: milestones.length,
    done,
    branch: r.git?.branch,
    shortHead: r.git?.shortHead,
    dirty: Boolean(r.git?.dirty),
    milestones,
  };
}

function mapQuestion(q: RawQuestion): SnapshotQuestion {
  return {
    id: q.id,
    status: q.status,
    from: actorText(q.from),
    to: actorText(q.to),
    repo: q.repo,
    lane: q.lane,
    blocking: Boolean(q.blocking),
    context: q.context ?? '',
    recommendation: q.recommendation,
    answer: q.answer,
    resolution: q.resolution,
    date: q.date,
  };
}

function mapMessage(m: RawMessage): SnapshotMessage {
  return {
    id: m.id,
    from: actorText(m.from),
    to: actorText(m.to),
    kind: m.kind ?? '',
    subject: m.subject ?? '',
    body: m.body ?? '',
    status: m.status ?? '',
    blocking: Boolean(m.blocking),
    createdAt: m.created_at ?? '',
    repo: m.repo,
  };
}

function mapApproval(a: RawApproval, stale: boolean): SnapshotApproval {
  return {
    id: a.id,
    repo: a.repo,
    milestone: a.milestone,
    message: a.message ?? '',
    requestedBy: a.requested_by,
    files: Array.isArray(a.files) ? a.files.length : 0,
    createdAt: a.created_at ?? '',
    approved: Boolean(a.approved_at),
    stale,
    problem: a.problem,
  };
}

function mapTimebox(t: RawTimebox): SnapshotTimebox {
  const pending = Boolean(t.extension_request);
  return {
    id: t.id,
    title: t.title ?? '',
    owner: actorText(t.owner),
    assigner: actorText(t.assigner),
    state: t.state ?? t.status ?? '',
    status: t.status ?? '',
    startAt: t.start_at ?? '',
    dueAt: t.due_at ?? '',
    remainingMs: t.remaining_ms ?? 0,
    elapsedMs: t.elapsed_ms ?? 0,
    windowSec: t.window_sec ?? 0,
    extensionPending: pending,
    extensionMinutes: pending ? t.extension_request?.minutes : undefined,
  };
}

function mapRepoList(status: RawStatus): SnapshotRepo[] {
  return (status.repos ?? []).map(mapRepo);
}

function mapPhaseList(status: RawStatus): SnapshotPhase[] {
  return (status.phases ?? []).map((p) => ({
    id: p.id,
    title: p.title ?? '',
    status: p.status,
  }));
}

function mapNextList(status: RawStatus): SnapshotNext[] {
  return (status.next ?? []).map((n) => ({
    actor: n.actor,
    action: n.action,
    detail: n.detail ?? '',
    repo: n.repo,
    milestone: n.milestone,
    lane: n.lane,
    blocking: Boolean(n.blocking),
  }));
}

async function optional<T>(
  command: string,
  args: string[],
  label: string,
  errors: string[],
): Promise<T | null> {
  try {
    return await runCliJson<T>(command, args);
  } catch (e) {
    errors.push(`${label}: ${(e as Error).message}`);
    return null;
  }
}

export async function fetchDashboard(root: string, command: string): Promise<DashboardData> {
  const errors: string[] = [];
  const status = await runCliJson<RawStatus>(command, ['status', '--root', root, '--json']);
  const [questions, inbox, approvals, timeboxes] = await Promise.all([
    optional<RawQuestion[]>(command, ['questions', '--root', root, '--json'], 'questions', errors),
    optional<RawInbox>(
      command,
      ['inbox', '--root', root, '--all', '--role', 'user', '--limit', '100', '--json'],
      'inbox',
      errors,
    ),
    optional<RawApprovals>(
      command,
      ['approvals', '--root', root, '--all', '--json'],
      'approvals',
      errors,
    ),
    optional<RawTimebox[]>(
      command,
      ['timebox-list', '--root', root, '--all', '--json'],
      'timebox-list',
      errors,
    ),
  ]);

  const liveApprovals = (approvals?.live ?? []).map((a) => mapApproval(a, false));
  const staleApprovals = (approvals?.stale ?? []).map((a) => mapApproval(a, true));
  return {
    root: status.root || root,
    program: status.program,
    generatedAt: status.generatedAt ?? new Date().toISOString(),
    phases: mapPhaseList(status),
    repos: mapRepoList(status),
    next: mapNextList(status),
    questions: (questions ?? []).map(mapQuestion),
    blockingQuestions: status.blockingQuestions?.length ?? 0,
    messages: (inbox?.messages ?? []).map(mapMessage),
    unread: inbox?.unread ?? 0,
    inboxTotal: inbox?.total ?? 0,
    approvals: [...liveApprovals, ...staleApprovals],
    staleApprovals: (approvals?.stale ?? []).length,
    timeboxes: (timeboxes ?? []).map(mapTimebox),
    errors,
  };
}
