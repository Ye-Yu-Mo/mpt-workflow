export interface SnapshotMilestone {
  id: string;
  title: string;
  status: string;
  lane?: string;
}

export interface SnapshotRepo {
  id: string;
  phase?: string;
  current: SnapshotMilestone | null;
  total: number;
  done: number;
  branch?: string;
  shortHead?: string;
  dirty: boolean;
  milestones: SnapshotMilestone[];
}

export interface SnapshotPhase {
  id: string;
  title: string;
  status: string;
}

export interface SnapshotNext {
  actor: string;
  action: string;
  detail: string;
  repo?: string;
  milestone?: string;
  lane?: string;
  blocking: boolean;
}

export interface SnapshotQuestion {
  id: string;
  status: string;
  from: string;
  to: string;
  repo?: string;
  lane?: string;
  blocking: boolean;
  context: string;
  recommendation?: string;
  answer?: string;
  resolution?: string;
  date?: string;
}

export interface SnapshotMessage {
  id: string;
  from: string;
  to: string;
  kind: string;
  subject: string;
  body: string;
  status: string;
  blocking: boolean;
  createdAt: string;
  repo?: string;
}

export interface SnapshotApproval {
  id: string;
  repo: string;
  milestone?: string;
  message: string;
  requestedBy?: string;
  files: number;
  createdAt: string;
  approved: boolean;
  stale: boolean;
  problem?: string;
}

export interface SnapshotTimebox {
  id: string;
  title: string;
  owner: string;
  assigner: string;
  state: string;
  status: string;
  startAt: string;
  dueAt: string;
  remainingMs: number;
  elapsedMs: number;
  windowSec: number;
  extensionPending: boolean;
  extensionMinutes?: number;
}

export interface DashboardData {
  root: string;
  program: string;
  generatedAt: string;
  phases: SnapshotPhase[];
  repos: SnapshotRepo[];
  next: SnapshotNext[];
  questions: SnapshotQuestion[];
  blockingQuestions: number;
  messages: SnapshotMessage[];
  unread: number;
  inboxTotal: number;
  approvals: SnapshotApproval[];
  staleApprovals: number;
  timeboxes: SnapshotTimebox[];
  errors: string[];
}

export type DashboardSnapshot = ({ ok: true } & DashboardData) | { ok: false; error: string };

export interface ActionResult {
  ok: boolean;
  message: string;
  snapshot?: DashboardSnapshot;
}

declare module 'orca' {
  interface PluginRequests {
    /** Read-only snapshot for the sidebar dashboard panel. */
    'dashboard.get': { output: DashboardSnapshot };
    'approval.approve': { input: { id: string }; output: ActionResult };
    'approval.cancel': { input: { id: string; reason?: string }; output: ActionResult };
    'question.answer': {
      input: { id: string; answer: string; resolution?: string };
      output: ActionResult;
    };
    'message.read': { input: { id: string }; output: ActionResult };
    'message.ack': { input: { id: string; note?: string }; output: ActionResult };
    'timebox.done': { input: { id: string; note?: string }; output: ActionResult };
    'timebox.extend': {
      input: { id: string; minutes: number; reason?: string };
      output: ActionResult;
    };
    'timebox.approve-extension': {
      input: { id: string; approved: boolean; note?: string };
      output: ActionResult;
    };
  }
}
