/**
 * Shared domain types for the workflow tool.
 *
 * Source of truth for state lives in Markdown (PLAN.md / TODO-Mn.md /
 * docs/agent-questions.md). Everything here is a derived, in-memory view.
 */

export type Role = 'main' | 'plan' | 'todo' | 'ops' | 'test' | 'user';

export const ROLES: readonly Role[] = ['main', 'plan', 'todo', 'ops', 'test', 'user'];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export type MilestoneStatus =
  | 'planned'
  | 'todo_ready'
  | 'implementing'
  | 'review'
  | 'accepted'
  | 'rejected'
  | 'committed';

export type QuestionStatus = 'open' | 'answered' | 'applied' | 'closed' | 'canceled';

export type PhaseStatus = 'planned' | 'active' | 'accepted' | 'done';

/**
 * Document layout. `flat` is PLAN.md/TODO-Mn.md at the repo root (the 1.0
 * contract); `docs` moves them under `docs/` and stores questions one file at
 * a time. Selected by `program.yaml` `doc_layout`; absent means `flat`.
 */
export type DocLayout = 'flat' | 'docs';

export interface RepoConfig {
  id: string;
  path: string;
  branch?: string;
  role?: string;
  notes?: string;
  /** Optional Orca repo id; otherwise resolved by matching the canonical path. */
  orca_repo_id?: string;
  /** Per-repo layout override; defaults to the program-level value. */
  doc_layout?: DocLayout;
}

/** Roles a worker can run as; `main` is usually launched manually. */
export type SpawnAgentRole = 'main' | 'plan' | 'todo' | 'test' | 'ops';

export const SPAWN_AGENT_ROLES: readonly SpawnAgentRole[] = ['main', 'plan', 'todo', 'test', 'ops'];

/** Per-role Orca agent ids (e.g. main=codex, todo=claude, test=dsh). */
export type SpawnAgentMap = Partial<Record<SpawnAgentRole, string>>;

export interface OrcaSpawnConfig {
  /** Orca agent id used for spawned workers (default: claude). */
  agent?: string;
  /** Optional per-role agent id override; falls back to `agent`. */
  agents?: SpawnAgentMap;
  /** plan/ops are long-lived; todo is a disposable per-milestone worker. */
  plan?: 'worker' | 'agent';
  ops?: 'worker' | 'agent';
  todo?: 'worker' | 'lane';
  worktree?: 'current' | 'lane';
  keep_open?: boolean;
  timeout_ms?: number;
}

export interface OrcaMailConfig {
  /** Default Orca mail type for mpt alerts. */
  type?: 'question' | 'handoff' | 'status';
  priority_blocking?: 'high' | 'urgent';
  timeout_ms?: number;
}

export interface OrcaDomainConfig {
  /** Domain id, e.g. data / ft / console / air. */
  id: string;
  /** Orca mailbox for this domain's main actor (bot:<name> or orca_session_id:<id>). */
  mailbox?: string;
  /** Repos owned by this domain main. */
  repos: string[];
}

export interface OrcaConfig {
  /** Optional multi-domain mains: main@<domain> owns the listed repos. */
  domains?: OrcaDomainConfig[];
  /** `auto` enables when Orca env vars are present and the CLI works. */
  enabled?: boolean | 'auto';
  cli?: string;
  environment?: string;
  /** Per-repo Orca environment/host override, e.g. `{ repo-a: vps-1 }`. */
  hosts?: Record<string, string>;
  hierarchy?: 'strict' | 'legacy';
  lanes?: boolean;
  lanes_for_ops?: boolean;
  auto_add_repos?: boolean;
  /**
   * TDD flow (1.14 default on): red (test) → green (todo) → verify (test) →
   * accept. `false` disables it globally; a TODO's `tdd: false` opts one
   * milestone out, and ops repos are exempt unless their TODO opts in.
   */
  tdd?: boolean;
  /** Rename Orca terminal tabs/tabs on bootstrap and worker start (default true). */
  session_names?: boolean;
  spawn?: OrcaSpawnConfig;
  mail?: OrcaMailConfig;
  timeout_ms?: number;
}

export type LanePhase =
  | 'preparing'
  | 'active'
  | 'review'
  | 'accepted'
  | 'committed'
  | 'merged'
  | 'stopping'
  | 'stopped'
  | 'released'
  | 'failed';

/** Runtime record for one milestone worktree lane. Never written to program.yaml. */
export interface LaneState {
  lane_id: string;
  repo: string;
  milestone: string;
  actor: string;
  worktree_abs: string;
  worktree_id?: string;
  branch: string;
  base_head: string;
  state: LanePhase;
  /** Orca environment/host this lane runs on (default: local). */
  environment?: string;
  dispatch_id?: string;
  run_id?: string;
  parent?: string;
  owner?: string;
  committed_sha?: string;
  merged_sha?: string;
  /** TDD phase for the current lane handoff. */
  tdd_phase?: 'red' | 'green' | 'verify' | 'commit';
  /** Frozen red-phase test hashes; runtime-only, not agent-writable. */
  handoff_hashes?: Record<string, string>;
  /** True once a red handoff was recorded (an empty pin is still a pin). */
  handoff_recorded?: boolean;
  handoff_red_evidence?: string;
  created_at: string;
  updated_at: string;
  error?: string;
}

export interface MilestoneLaneInfo {
  lane_id: string;
  actor: string;
  worktree: string;
  branch: string;
  state: LanePhase;
  dispatch_id?: string;
}

/** Registry entry for an Orca agent binding, keyed by actor. */
export interface AgentBinding {
  actor: string;
  role: Role;
  repo?: string;
  milestone?: string;
  mailbox?: string;
  kind?: 'terminal' | 'chat' | 'dispatch' | 'manual' | 'bot';
  /** Domain id for a domain main binding (main@<domain>). */
  domain?: string;
  /** Repo scope for a domain main binding. */
  repos?: string[];
  dispatch?: string;
  run?: string;
  parent?: string;
  reserved_role?: Role;
  reserved_repo?: string;
  reserved_milestone?: string;
  state?: string;
  session?: string;
  last_seen: string;
  takeover?: boolean;
  /** Reservation token this binding claimed. */
  reservation?: string;
  /** Orca environment/host this binding belongs to. */
  environment?: string;
}

export interface PhaseConfig {
  id: string;
  title: string;
  status: PhaseStatus;
  repos: string[];
  exit_criteria?: string[];
}

export interface ContractConfig {
  name: string;
  ref: string;
  pinned_sha?: string | null;
  repos?: string[];
}

export interface ProgramConfig {
  /** Configuration schema version; missing means 1. See docs/design-1.0-contract.md. */
  schema_version?: number;
  program: string;
  root: string;
  repos: RepoConfig[];
  phases: PhaseConfig[];
  contracts: ContractConfig[];
  /**
   * Globs allowed in umbrella (`root`) commits. Editable by main/user through
   * `commit_whitelist` or `program.yaml`; absent means the built-in defaults.
   */
  root_commit_allow?: string[];
  /** Global repo-relative globs main may write as Markdown (whitelist). */
  main_markdown_allow?: string[];
  /** Optional governance gates. */
  governance?: { require_intake?: boolean };
  /** Optional Orca orchestration settings. */
  orca?: OrcaConfig;
  /** Program-wide document layout; absent means `flat`. */
  doc_layout?: DocLayout;
}

export interface OptionItem {
  id: string;
  text: string;
}

export interface Question {
  id: string;
  status: QuestionStatus;
  to: Role | string;
  from: Role | string;
  blocking: boolean;
  blockingRaw: string;
  date?: string;
  context: string;
  options: OptionItem[];
  recommendation?: string;
  answer?: string;
  resolution?: string;
  file: string;
  lineStart: number;
  lineEnd: number;
  repo?: string;
  /** Milestone lane that asked the question (e.g. M3). */
  lane?: string;
}

export interface EvidenceItem {
  id: string;
  at: string;
  command: string;
  exitCode: number;
  head: string;
  tree: string;
  dirty: boolean;
  outputTail: string;
  /** Lane that produced this evidence; absent for canonical evidence. */
  lane?: string;
  /** Role that ran the evidence command. */
  role?: Role;
}

export interface TodoDoc {
  id: string;
  file: string;
  title: string;
  status: MilestoneStatus;
  statusRaw: string;
  planRef?: string;
  phase?: string;
  sha?: string;
  allowedFiles: string[];
  acceptance: string[];
  /** TDD commands declared by the TODO (optional). */
  testCommand?: string;
  regressionCommand?: string;
  body: string;
  frontMatter: Record<string, unknown>;
}

export interface MilestoneState {
  id: string;
  title: string;
  status: MilestoneStatus;
  statusRaw: string;
  repo: string;
  todoFile?: string;
  sha?: string;
  acceptance: string[];
  evidence: EvidenceItem[];
  planRef?: string;
  /** When this milestone is running in a worktree lane. */
  lane?: MilestoneLaneInfo;
}

export interface GitInfo {
  available: boolean;
  branch: string;
  head: string;
  shortHead: string;
  dirty: boolean;
  changed: string[];
  untracked: string[];
  error?: string;
}

export interface RepoState {
  id: string;
  path: string;
  absPath: string;
  branch?: string;
  phase?: string;
  plan?: {
    file: string;
    title: string;
    version?: string;
    statusRaw?: string;
    phase?: string;
    milestoneIds: string[];
  };
  milestones: MilestoneState[];
  currentMilestone: MilestoneState | null;
  questions: Question[];
  git: GitInfo;
  problems: string[];
  /** Active and historical lanes for this repo. */
  lanes?: LaneState[];
}

export interface NextAction {
  actor: Role | string;
  action: string;
  detail: string;
  repo?: string;
  milestone?: string;
  question?: string;
  blocking: boolean;
  /** Lane id when the action targets a lane actor (e.g. todo@repo/M3). */
  lane?: string;
}

export interface SessionIdentity {
  role: Role;
  repo?: string;
  /** Short session id for display (full id stays in the lease file). */
  id?: string;
  lane?: string;
  mailbox?: string;
}

export interface ConfigStatus {
  /** Absolute path of the loaded program.yaml. */
  path: string;
  /** Content hash of program.yaml (12 chars). */
  version: string;
  /** When this process last loaded it. */
  loaded_at: string;
  /** File mtime at the last load/stat. */
  mtime: string;
  error?: string;
}

export interface ProgramStatus {
  program: string;
  root: string;
  /** Role/repo of the calling session (not a global lock). */
  session: SessionIdentity | null;
  /** Version/timestamp of the loaded program.yaml, for staleness detection. */
  config: ConfigStatus;
  phases: PhaseConfig[];
  repos: RepoState[];
  questions: Question[];
  blockingQuestions: Question[];
  next: NextAction[];
  lanes?: LaneState[];
  agents?: AgentBinding[];
  generatedAt: string;
}

export interface DoctorFinding {
  level: 'OK' | 'WARN' | 'FAIL';
  code: string;
  message: string;
  hint?: string;
  repo?: string;
}

export interface EvidenceRecord {
  item: EvidenceItem;
  fullOutputPath?: string;
}
