import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkAcl } from './acl.js';
import { opsMutationMessage, opsMutationReason } from './command-guard.js';
import {
  configPath,
  evidenceDir,
  findRoot,
  loadConfig,
  ROOT_REPO_ID,
  runtimeDir,
  saveConfig,
} from './config.js';
import {
  appendEvidenceFile,
  listTodoFiles,
  markAcceptanceDone,
  parseEvidence,
  parseEvidenceFile,
  parsePlan,
  parseTodo,
  setTodoSha,
  setTodoStatus,
  statusLabel,
} from './docs.js';
import {
  ensureDir,
  exists,
  isoNow,
  readText,
  readTextRequired,
  truncate,
  within,
  writeAtomic,
} from './fsutil.js';
import { dirSize, formatBytes } from './gc.js';
import {
  allChangedFiles,
  changedPathsBetween,
  diffStatStaged,
  commit as gitCommit,
  gitlinkPaths,
  isAncestor,
  overlayTree,
  pathsInTree,
  gitInfo as readGitInfo,
  readTreeToIndex,
  renamedFiles,
  resetPaths,
  stageAll,
  stagedFileHashes,
  stagedFiles,
  stagedGitlinkPaths,
  stagedTreeHash,
  stagedTreeOid,
  stagePaths,
  treeExists,
  treeGitlinkPaths,
  workingTreeHash,
  workingTreeOid,
} from './git.js';
import { matchGlob } from './glob.js';
import {
  activeIncident,
  createIncident,
  type Incident,
  incidentState,
  listIncidents,
  readIncident,
  resolveIncident,
  validateIncidentDoc,
  writeIncident,
} from './incidents.js';
import { appendToSection } from './markdown.js';
import {
  createMarkdownRequest,
  grantWindowMs,
  listMarkdownRequests,
  type MarkdownRequest,
  type MarkdownWhitelistAction,
  markdownAllowedBy,
  markdownGrantFor,
  markdownRequestState,
  resolveMarkdownRequest,
  touchMarkdownGrant,
  validateMarkdownGlobs,
  validateMarkdownWritePaths,
  writeMarkdownRequest,
} from './markdown-allow.js';
import { type Actor, actorFromRole, actorKey, MessageStore } from './messages.js';
import {
  appendOpsEvidence,
  createOpsApproval,
  listOpsApprovals,
  type OpsApproval,
  opsApprovalState,
  opsContentIntact,
  resolveOpsApproval,
  writeOpsApproval,
} from './ops.js';
import { parseQuestionsFile, questionsFile, updateQuestion } from './questions.js';
import { readRoleLease, sessionDisplay } from './session.js';
import {
  type Approval,
  acquireLock,
  createApproval,
  listApprovals,
  logEvent,
  resolveApproval,
  withLock,
  writeApproval,
} from './state.js';
import type {
  DoctorFinding,
  GitInfo,
  MilestoneState,
  NextAction,
  ProgramConfig,
  ProgramStatus,
  Question,
  RepoState,
  Role,
  TodoDoc,
} from './types.js';
import { isRole } from './types.js';

export interface RepoRef {
  id: string;
  abs: string;
}

const MS_ID_RE = /^M\d+$/;

export class Workflow {
  root: string;
  cfg: ProgramConfig;
  private _msgs?: MessageStore;
  private cfgMtimeMs = 0;
  private cfgSize = 0;
  private cfgIno = 0;
  private cfgVersion = '';
  private cfgLoadedAt = '';
  private cfgMtime = '';
  private cfgError?: string;
  /** Request-scoped cache used by the web overview endpoint. */
  private gitCache?: Map<string, GitInfo>;

  constructor(root: string, cfg?: ProgramConfig) {
    this.root = path.resolve(root);
    const loaded = cfg || loadConfig(this.root);
    if (!loaded) throw new Error(`未找到 ${path.join(this.root, '.workflow/program.yaml')}`);
    this.cfg = loaded;
    this.trackConfigState();
  }

  /** Share one git status result across the sections of a dashboard snapshot. */
  withGitCache<T>(fn: () => T): T {
    const previous = this.gitCache;
    if (!previous) this.gitCache = new Map();
    try {
      return fn();
    } finally {
      if (!previous) this.gitCache = undefined;
    }
  }

  private gitInfo(repoAbs: string): GitInfo {
    if (!this.gitCache) return readGitInfo(repoAbs);
    const cached = this.gitCache.get(repoAbs);
    if (cached) return cached;
    const info = readGitInfo(repoAbs);
    this.gitCache.set(repoAbs, info);
    return info;
  }

  /** Public read used by the dashboard; respects an active withGitCache scope. */
  gitInfoFor(repoAbs: string): GitInfo {
    return this.gitInfo(repoAbs);
  }

  /** Record the current file stat/hash without replacing the in-memory config. */
  private trackConfigState(): void {
    const p = configPath(this.root);
    try {
      const text = fs.readFileSync(p, 'utf8');
      const st = fs.statSync(p);
      this.cfgVersion = crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
      this.cfgMtimeMs = st.mtimeMs;
      this.cfgSize = st.size;
      this.cfgIno = st.ino;
      this.cfgMtime = new Date(st.mtimeMs).toISOString();
      this.cfgLoadedAt = isoNow();
      this.cfgError = undefined;
    } catch {
      /* missing/unreadable config: leave the error to refreshConfig */
    }
  }

  /**
   * Reload program.yaml when its mtime/size/inode changed. Every MCP tool call
   * and status read calls this, so a second agent's config edit is visible
   * without restarting the process. On a parse error the last good config is
   * kept and the error is reported in `status.config.error`.
   */
  refreshConfig(): { changed: boolean; error?: string } {
    const p = configPath(this.root);
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      this.cfgError = 'program.yaml 不存在';
      return { changed: false, error: this.cfgError };
    }
    if (st.mtimeMs === this.cfgMtimeMs && st.size === this.cfgSize && st.ino === this.cfgIno) {
      return { changed: false, error: this.cfgError };
    }
    const loaded = loadConfig(this.root);
    this.cfgMtimeMs = st.mtimeMs;
    this.cfgSize = st.size;
    this.cfgIno = st.ino;
    this.cfgMtime = new Date(st.mtimeMs).toISOString();
    if (!loaded) {
      this.cfgError = 'program.yaml 无法解析（保留上次有效配置）';
      return { changed: false, error: this.cfgError };
    }
    this.cfg = loaded;
    try {
      this.cfgVersion = crypto
        .createHash('sha256')
        .update(fs.readFileSync(p))
        .digest('hex')
        .slice(0, 12);
    } catch {
      /* the file changed again between load and hash; keep the old version */
    }
    this.cfgLoadedAt = isoNow();
    this.cfgError = undefined;
    // Program/repo changes invalidate the cached message store.
    this._msgs = undefined;
    try {
      logEvent(this.root, {
        role: 'system',
        tool: 'config_reloaded',
        ok: true,
        detail: { version: this.cfgVersion, mtime: this.cfgMtime },
      });
    } catch {
      /* the audit log is best-effort */
    }
    return { changed: true };
  }

  sessionIdentity(): { role: Role; repo?: string; id?: string } | null {
    const lease = readRoleLease(this.root);
    if (!lease || !isRole(lease.role)) return null;
    return { role: lease.role, repo: lease.repo, id: sessionDisplay(lease.session) };
  }

  /** Message store for this program (lazy). */
  get msgs(): MessageStore {
    if (!this._msgs) {
      this._msgs = new MessageStore({
        root: this.root,
        project: this.cfg.program,
        repos: this.cfg.repos.map((r) => r.id),
      });
    }
    return this._msgs;
  }

  actor(role: Role, repo?: string): Actor {
    return { role, repo };
  }

  /**
   * Workflow transitions no longer emit messages. Agents read status/next/
   * questions; the only message type left is an explicit agent alert.
   */
  private notifyEvent(_input: {
    from: Role;
    repo?: string;
    to: Actor[];
    kind: 'event' | 'alert' | 'approval_request';
    subject: string;
    body?: string;
    refs?: Record<string, string | string[]>;
    blocking?: boolean;
    key: string;
  }): void {
    // intentionally empty
  }

  /** Unacked blocking messages for an actor; used to gate transitions. */
  private assertNotBlocked(role: Role, repoId: string): void {
    const blockedMessages = this.msgs.blockingFor({ role, repo: repoId });
    if (blockedMessages.length) {
      throw new Error(
        `有未处理的 blocking 告警，先读并 ack：${blockedMessages.map((m) => m.id).join(', ')}\n` +
          blockedMessages.map((m) => `  ${m.id}  ${m.subject}`).join('\n'),
      );
    }
    // Questions are the source of truth; blocking ones gate both the addressee
    // and the role waiting on that answer.
    const waitingOn: Partial<Record<Role, string>> = {
      todo: 'plan',
      ops: 'main',
      main: 'user',
    };
    const blocked = this.allQuestions().filter((q) => {
      if (!q.blocking || q.status !== 'open') return false;
      const to = String(q.to).toLowerCase().split('@')[0];
      if (to !== role && to !== waitingOn[role]) return false;
      return role === 'main' ? true : !q.repo || q.repo === repoId;
    });
    if (blocked.length) {
      throw new Error(
        `有未回答的 blocking 问题，先回答或关闭：${blocked.map((q) => q.id).join(', ')}\n` +
          blocked.map((q) => `  ${q.id}  ${q.context.split('\n')[0].slice(0, 120)}`).join('\n'),
      );
    }
  }

  static discover(start: string): Workflow | null {
    const root = findRoot(start);
    if (!root) return null;
    return new Workflow(root);
  }

  /* ------------------------------ repos ------------------------------ */

  repoRefs(): RepoRef[] {
    return this.cfg.repos
      .filter((r) => r.id !== ROOT_REPO_ID)
      .map((r) => ({
        id: r.id,
        abs: path.isAbsolute(r.path) ? r.path : path.join(this.root, r.path),
      }));
  }

  repoRef(id: string): RepoRef {
    if (id === ROOT_REPO_ID) return { id, abs: this.root };
    const r = this.repoRefs().find((x) => x.id === id);
    if (!r)
      throw new Error(`未知仓库 ${id}；已配置: ${this.cfg.repos.map((x) => x.id).join(', ')}`);
    return r;
  }

  repoConfig(id: string) {
    if (id === ROOT_REPO_ID) {
      throw new Error(`'${ROOT_REPO_ID}' 是伞仓保留 id，不是配置中的仓库`);
    }
    const c = this.cfg.repos.find((r) => r.id === id);
    if (!c) throw new Error(`未知仓库 ${id}`);
    return c;
  }

  /** Is this a dedicated ops repo? `role: ops` in config, or the conventional id. */
  repoIsOps(repoId: string): boolean {
    // Deployment is a dedicated repo named `ops` or `infra`. Other repos do
    // not get their own ops role.
    return repoId === 'ops' || repoId === 'infra';
  }

  /** Map an absolute path to the repo that owns it. */
  repoForPath(absPath: string): RepoRef | null {
    for (const r of this.repoRefs()) {
      if (within(r.abs, absPath)) return r;
    }
    return null;
  }

  save(): void {
    saveConfig(this.root, this.cfg);
    this.refreshConfig();
  }

  /* --------------------------- questions ---------------------------- */

  questionFiles(): { abs: string; repo?: string }[] {
    const out: { abs: string; repo?: string }[] = [];
    for (const r of this.repoRefs()) {
      const f = questionsFile(r.abs);
      if (exists(f)) out.push({ abs: f, repo: r.id });
    }
    const rootF = path.join(this.root, 'docs', 'agent-questions.md');
    if (exists(rootF)) out.push({ abs: rootF });
    return out;
  }

  allQuestions(): Question[] {
    return this.questionFiles().flatMap((f) => parseQuestionsFile(f.abs, f.repo));
  }

  findQuestion(id: string): Question | null {
    return this.allQuestions().find((q) => q.id === id) || null;
  }

  /** Answer a question: update the file and clear the blocker. */
  answerQuestion(q: Question, answer: string, resolution: string | undefined, by: Actor): void {
    withLock(this.root, 'questions', () =>
      updateQuestion(q.file, q.id, { status: 'answered', answer, resolution }),
    );
    // Clear the blocker for whoever the question was addressed to, even when a
    // human answered on their behalf (e.g. the user answering a PLAN question).
    this.msgs.ackByRef(by, 'question_id', q.id);
    const addressee = actorFromRole(String(q.to), q.repo);
    if (actorKey(addressee) !== actorKey(by)) {
      this.msgs.ackByRef(addressee, 'question_id', q.id);
    }
  }

  /** Close a question: update the file and clear both sides. */
  closeQuestion(q: Question, resolution: string | undefined, by: Actor): void {
    withLock(this.root, 'questions', () =>
      updateQuestion(q.file, q.id, { status: 'closed', resolution }),
    );
    const asker = actorFromRole(String(q.from), q.repo);
    const addressee = actorFromRole(String(q.to), q.repo);
    // Closing (even without an answer) must clear the blocking message on both
    // sides; otherwise the addressee stays gated by a question that is gone.
    for (const actor of [by, asker, addressee]) {
      try {
        this.msgs.ackByRef(actor, 'question_id', q.id);
      } catch {
        /* message cleanup is best-effort */
      }
    }
  }

  /* -------------------------- repo state ---------------------------- */

  repoState(id: string): RepoState {
    const ref = this.repoRef(id);
    const conf = this.repoConfig(id);
    const plan = parsePlan(ref.abs); // PlanDoc | null
    const todoFiles = listTodoFiles(ref.abs);
    const todos = new Map<string, TodoDoc>();
    for (const f of todoFiles) {
      const doc = parseTodo(path.join(ref.abs, f));
      if (doc) todos.set(doc.id, doc);
    }

    const ids = new Set<string>();
    for (const m of plan?.milestoneIds || []) ids.add(m);
    for (const m of todos.keys()) ids.add(m);

    const git = this.gitInfo(ref.abs);

    const milestones: MilestoneState[] = [...ids]
      .sort((a, b) => Number(/(\d+)/.exec(a)?.[1]) - Number(/(\d+)/.exec(b)?.[1]))
      .map((mid) => {
        const todo = todos.get(mid);
        const evidence = todo ? this.evidenceFor(id, mid, todo) : [];
        let status: MilestoneState['status'] = todo ? todo.status : 'planned';
        // `committed` is derived, never written: an accepted TODO whose record is
        // clean in git means the acceptance itself has landed in history.
        if (status === 'accepted' && todo && git.available) {
          const rel = path.relative(ref.abs, todo.file).split(path.sep).join('/');
          if (!git.changed.includes(rel) && !git.untracked.includes(rel)) {
            status = 'committed';
          }
        }
        return {
          id: mid,
          title: todo?.title || plan?.milestoneTitles[mid] || mid,
          status,
          statusRaw: todo ? todo.statusRaw : '无 TODO',
          repo: id,
          todoFile: todo ? path.relative(this.root, todo.file) : undefined,
          sha: todo?.sha,
          acceptance: todo?.acceptance || [],
          evidence: evidence.map((e) => ({
            id: e.id,
            at: e.at,
            command: e.command,
            exitCode: e.exitCode,
            head: e.head,
            tree: e.tree,
            dirty: e.dirty,
            outputTail: e.outputTail,
          })),
          planRef: todo?.planRef,
        };
      });

    const current = milestones.find((m) => !['accepted', 'committed'].includes(m.status)) || null;

    const questions = exists(questionsFile(ref.abs))
      ? parseQuestionsFile(questionsFile(ref.abs), id)
      : [];

    const problems: string[] = [];
    if (!plan) problems.push('缺少 PLAN.md');
    if (milestones.length === 0) problems.push('PLAN 中未解析到任何 M，且无 TODO-Mn.md');
    if (git.dirty)
      problems.push(`工作区有未提交改动: ${git.changed.length + git.untracked.length} 个文件`);
    const acceptedMilestones = milestones.filter((m) => m.status === 'accepted');
    if (acceptedMilestones.length) {
      problems.push(`${acceptedMilestones.map((m) => m.id).join(', ')} 已验收但尚未提交`);
    }
    for (const q of questions.filter((q) => q.blocking && q.status === 'open')) {
      problems.push(`阻塞问题未回答: ${q.id}`);
    }

    // phase: explicit PLAN phase, else the phase that lists this repo
    const phase = plan?.phase || this.cfg.phases.find((p) => p.repos.includes(id))?.id;

    return {
      id,
      path: conf.path,
      absPath: ref.abs,
      branch: conf.branch,
      phase,
      plan: plan
        ? {
            file: path.relative(this.root, plan.file),
            title: plan.title,
            version: plan.version,
            statusRaw: plan.statusRaw,
            phase: plan.phase,
            milestoneIds: plan.milestoneIds,
          }
        : undefined,
      milestones,
      currentMilestone: current,
      questions,
      git,
      problems,
    };
  }

  /* --------------------------- program ------------------------------ */

  programStatus(): ProgramStatus {
    const refresh = this.refreshConfig();
    try {
      this.msgs.expireDue();
    } catch {
      /* expiry is best-effort */
    }
    const repos = this.repoRefs().map((r) => this.repoState(r.id));
    const questions = this.allQuestions();
    const blocking = questions.filter((q) => q.blocking && q.status === 'open');
    const next = this.nextActions(repos, blocking, questions);
    const rootFiles = this.rootPendingFiles();
    if (rootFiles.length) {
      next.push({
        actor: 'main',
        action: '提交伞仓文档',
        detail: `${rootFiles.length} 个文件待提交：${rootFiles.slice(0, 5).join(', ')}${
          rootFiles.length > 5 ? ' …' : ''
        }；commit_request(repo="root")`,
        blocking: false,
      });
    }
    return {
      program: this.cfg.program,
      root: this.root,
      session: this.sessionIdentity(),
      config: {
        path: configPath(this.root),
        version: this.cfgVersion || '(unknown)',
        loaded_at: this.cfgLoadedAt,
        mtime: this.cfgMtime,
        error: refresh.error ?? this.cfgError,
      },
      phases: this.cfg.phases,
      repos,
      questions,
      blockingQuestions: blocking,
      next,
      generatedAt: isoNow(),
    };
  }

  /** Effective umbrella commit whitelist (config overrides the built-in default). */
  rootCommitAllow(): string[] {
    return this.cfg.root_commit_allow ?? ROOT_COMMIT_ALLOW;
  }

  /** main/user only; the tool layer enforces the role before calling this. */
  setRootCommitAllow(paths: string[], role: Role = 'main'): string[] {
    return withLock(this.root, 'program', () => {
      const fresh = loadConfig(this.root);
      if (fresh) this.cfg = fresh;
      const next = validateRootCommitAllow(paths);
      this.cfg.root_commit_allow = next;
      this.save();
      logEvent(this.root, { role, tool: 'commit_whitelist', ok: true });
      return next;
    });
  }

  /** Optional intake gate: new PLAN/TODO needs an answered user question. */
  requireIntake(): boolean {
    return this.cfg.governance?.require_intake === true;
  }

  /** Global repo-relative Markdown globs main may write without a grant. */
  mainMarkdownAllow(): string[] {
    return this.cfg.main_markdown_allow ?? [];
  }

  setMainMarkdownAllow(paths: string[], role: Role = 'main'): string[] {
    return withLock(this.root, 'program', () => {
      const fresh = loadConfig(this.root);
      if (fresh) this.cfg = fresh;
      const next = validateMarkdownGlobs(paths);
      this.cfg.main_markdown_allow = next;
      this.save();
      logEvent(this.root, { role, tool: 'markdown_whitelist', ok: true });
      return next;
    });
  }

  private changeMainMarkdownAllow(
    action: MarkdownWhitelistAction,
    paths: string[],
    role: Role,
  ): string[] {
    return withLock(this.root, 'program', () => {
      const fresh = loadConfig(this.root);
      if (fresh) this.cfg = fresh;
      const current = this.mainMarkdownAllow();
      const next =
        action === 'add'
          ? [...new Set([...current, ...paths])]
          : action === 'remove'
            ? current.filter((g) => !paths.includes(g))
            : paths;
      const checked = validateMarkdownGlobs(next);
      this.cfg.main_markdown_allow = checked;
      this.save();
      logEvent(this.root, { role, tool: 'markdown_whitelist', ok: true });
      return checked;
    });
  }

  markdownRequests(): MarkdownRequest[] {
    return listMarkdownRequests(this.root);
  }

  requestMarkdown(input: {
    kind: 'write' | 'whitelist';
    repoId?: string;
    paths: string[];
    whitelistAction?: MarkdownWhitelistAction;
    reason: string;
    role: Role;
  }): MarkdownRequest {
    if (input.role !== 'main' && input.role !== 'user') {
      throw new Error(`只有 main/user 能申请 Markdown 权限；当前角色 ${input.role}`);
    }
    const reason = input.reason.trim();
    if (!reason) throw new Error('Markdown 审批需要 reason');
    if (input.kind === 'write') {
      if (!input.repoId) throw new Error('write 审批需要 repo');
      this.repoRef(input.repoId);
      const paths = validateMarkdownWritePaths(input.paths);
      const rec = createMarkdownRequest(this.root, {
        kind: 'write',
        repo: input.repoId,
        paths,
        reason,
        requested_by: input.role,
      });
      this.notifyEvent({
        from: input.role,
        repo: input.repoId,
        to: [{ role: 'user' }],
        kind: 'approval_request',
        subject: `Markdown 写审批：${input.repoId}/${paths.join(', ')}`,
        body: reason,
        refs: { repo: input.repoId, markdown_request_id: rec.id },
        key: `markdown:write:${rec.id}`,
      });
      logEvent(this.root, {
        role: input.role,
        tool: 'markdown_write_request',
        repo: input.repoId,
        ok: true,
      });
      return rec;
    }
    const paths = validateMarkdownGlobs(input.paths);
    const action = input.whitelistAction ?? 'add';
    const rec = createMarkdownRequest(this.root, {
      kind: 'whitelist',
      paths,
      whitelist_action: action,
      reason,
      requested_by: input.role,
    });
    this.notifyEvent({
      from: input.role,
      to: [{ role: 'user' }],
      kind: 'approval_request',
      subject: `Markdown 白名单审批：${action} ${paths.join(', ')}`,
      body: reason,
      refs: { markdown_request_id: rec.id },
      key: `markdown:whitelist:${rec.id}`,
    });
    logEvent(this.root, { role: input.role, tool: 'markdown_whitelist_request', ok: true });
    return rec;
  }

  approveMarkdown(id: string, by = 'user'): MarkdownRequest {
    const initial = resolveMarkdownRequest(this.root, id);
    if (!initial) throw new Error(`Markdown 审批 ${id} 不存在`);
    const lock = acquireLock(this.root, `md-${initial.id}`, 60_000);
    if (!lock) throw new Error(`Markdown 审批 ${initial.id} 正在由另一个进程更新`);
    try {
      const req = resolveMarkdownRequest(this.root, initial.id);
      if (!req) throw new Error(`Markdown 审批 ${initial.id} 不存在`);
      const state = markdownRequestState(req);
      if (state === 'canceled') throw new Error(`Markdown 审批 ${req.id} 已取消`);
      if (state === 'expired') throw new Error(`Markdown 审批 ${req.id} 已过期；请重新申请`);
      if (state === 'approved') return req;
      req.approved_at = isoNow();
      req.approved_by = by;
      if (req.kind === 'write') {
        req.grant_expires_at = new Date(Date.now() + grantWindowMs()).toISOString();
      } else {
        this.changeMainMarkdownAllow(req.whitelist_action ?? 'add', req.paths, 'user');
      }
      writeMarkdownRequest(this.root, req);
      try {
        this.msgs.ackByRef({ role: 'user' }, 'markdown_request_id', req.id);
      } catch {
        /* best-effort */
      }
      logEvent(this.root, {
        role: 'user',
        tool: 'markdown_approve',
        ok: true,
        detail: { request: req.id },
      });
      return req;
    } finally {
      lock.release();
    }
  }

  cancelMarkdown(id: string, by = 'user', reason?: string): MarkdownRequest {
    const initial = resolveMarkdownRequest(this.root, id);
    if (!initial) throw new Error(`Markdown 审批 ${id} 不存在`);
    const lock = acquireLock(this.root, `md-${initial.id}`, 60_000);
    if (!lock) throw new Error(`Markdown 审批 ${initial.id} 正在由另一个进程更新`);
    try {
      const req = resolveMarkdownRequest(this.root, initial.id);
      if (!req) throw new Error(`Markdown 审批 ${initial.id} 不存在`);
      if (req.kind === 'whitelist' && req.approved_at && !req.canceled_at) {
        throw new Error('白名单已生效；如需撤销，请申请 remove/set 变更');
      }
      if (!req.canceled_at) {
        req.canceled_at = isoNow();
        req.cancel_reason = reason;
        writeMarkdownRequest(this.root, req);
      }
      try {
        this.msgs.ackByRef({ role: 'user' }, 'markdown_request_id', req.id);
      } catch {
        /* best-effort */
      }
      logEvent(this.root, {
        role: by as Role,
        tool: 'markdown_cancel',
        ok: true,
        detail: { request: req.id, reason },
      });
      return req;
    } finally {
      lock.release();
    }
  }

  /* ----------------------------- incidents ---------------------------- */

  incidents(): Incident[] {
    return listIncidents(this.root);
  }

  private cancelIncidentOps(incidentId: string, reason: string): void {
    const at = isoNow();
    for (const a of listOpsApprovals(this.root)) {
      if (a.incident_id !== incidentId || a.used_at || a.canceled_at || a.started_at) continue;
      a.canceled_at = at;
      a.cancel_reason = reason;
      writeOpsApproval(this.root, a);
    }
  }

  openIncident(input: {
    kind: 'dev' | 'ops';
    summary: string;
    severity?: string;
    role: Role;
    ttlMinutes?: number;
  }): Incident {
    return withLock(this.root, 'incident', () => this.openIncidentLocked(input));
  }

  private openIncidentLocked(input: {
    kind: 'dev' | 'ops';
    summary: string;
    severity?: string;
    role: Role;
    ttlMinutes?: number;
  }): Incident {
    if (input.role !== 'main' && input.role !== 'user') {
      throw new Error(`只有 main/user 能开启事故；当前角色 ${input.role}`);
    }
    const summary = input.summary.trim();
    if (!summary) throw new Error('事故 summary 不能为空');
    const inc = createIncident(this.root, {
      kind: input.kind,
      summary: summary.split('\n')[0],
      severity: input.severity,
      opened_by: input.role,
      ttlMs: input.ttlMinutes ? Math.min(Math.max(input.ttlMinutes, 1), 480) * 60_000 : undefined,
    });
    this.notifyEvent({
      from: input.role,
      to: [{ role: 'user' }],
      kind: 'event',
      subject: `事故开启 ${inc.id}（${inc.kind}）：${inc.summary}`,
      body: [
        `main 在事故窗口内可直接执行运维操作；窗口至 ${inc.expires_at}。`,
        `事故文档：${inc.doc_path}`,
        `用户可执行: mpt-workflow incident-abort ${inc.id} --reason ...`,
      ].join('\n'),
      refs: { incident_id: inc.id },
      key: `incident:open:${inc.id}`,
    });
    logEvent(this.root, {
      role: input.role,
      tool: 'incident_open',
      ok: true,
      detail: { incident: inc.id, kind: inc.kind },
    });
    return inc;
  }

  closeIncident(id: string, by: Role = 'main', summary?: string): Incident {
    return withLock(this.root, 'incident', () => this.closeIncidentLocked(id, by, summary));
  }

  private closeIncidentLocked(id: string, by: Role, summary?: string): Incident {
    const inc = resolveIncident(this.root, id);
    if (!inc) throw new Error(`事故 ${id} 不存在`);
    if (by !== 'main' && by !== 'user') throw new Error('只有 main/user 能关闭事故');
    const state = incidentState(inc);
    if (state === 'closed') return inc;
    if (state === 'aborted') throw new Error(`事故 ${inc.id} 已中止`);
    const expectedDoc = `docs/incidents/${inc.id}.md`;
    if (inc.doc_path !== expectedDoc) {
      throw new Error(`事故文档路径非法: ${inc.doc_path}（应为 ${expectedDoc}）`);
    }
    const docAbs = path.join(this.root, inc.doc_path);
    if (!within(this.root, docAbs)) throw new Error(`事故文档路径逃出工作区: ${inc.doc_path}`);
    if (!exists(docAbs)) throw new Error(`缺少事故文档: ${inc.doc_path}`);
    const errors = validateIncidentDoc(readText(docAbs));
    if (errors.length) {
      throw new Error(
        `事故文档未完成（${inc.doc_path}）:\n` + errors.map((e) => `- ${e}`).join('\n'),
      );
    }
    inc.closed_at = isoNow();
    inc.close_summary = summary?.trim() || undefined;
    writeIncident(this.root, inc);
    this.cancelIncidentOps(inc.id, 'incident closed');
    this.notifyEvent({
      from: by,
      to: [{ role: 'user' }],
      kind: 'event',
      subject: `事故关闭 ${inc.id}`,
      body: `文档：${inc.doc_path}${summary ? `\n${summary}` : ''}`,
      refs: { incident_id: inc.id },
      key: `incident:close:${inc.id}`,
    });
    logEvent(this.root, {
      role: by,
      tool: 'incident_close',
      ok: true,
      detail: { incident: inc.id, doc: inc.doc_path },
    });
    return inc;
  }

  abortIncident(id: string, by: Role = 'user', reason?: string): Incident {
    return withLock(this.root, 'incident', () => this.abortIncidentLocked(id, by, reason));
  }

  private abortIncidentLocked(id: string, by: Role, reason?: string): Incident {
    const inc = resolveIncident(this.root, id);
    if (!inc) throw new Error(`事故 ${id} 不存在`);
    if (by !== 'main' && by !== 'user') throw new Error('只有 main/user 能中止事故');
    if (!inc.aborted_at && !inc.closed_at) {
      inc.aborted_at = isoNow();
      inc.abort_reason = reason;
      writeIncident(this.root, inc);
      this.cancelIncidentOps(inc.id, 'incident aborted');
    }
    this.notifyEvent({
      from: by,
      to: [{ role: 'user' }],
      kind: 'event',
      subject: `事故已中止 ${inc.id}`,
      body: reason || 'incident aborted',
      refs: { incident_id: inc.id },
      key: `incident:abort:${inc.id}`,
    });
    logEvent(this.root, {
      role: by,
      tool: 'incident_abort',
      ok: true,
      detail: { incident: inc.id, reason },
    });
    return inc;
  }

  /** Does main have a whitelist match or a live write grant for this path? */
  markdownWriteAllowed(repoId: string, rel: string): { allowed: boolean; reason: string } {
    if (markdownAllowedBy(this.mainMarkdownAllow(), rel)) {
      return { allowed: true, reason: 'whitelist' };
    }
    const grant = markdownGrantFor(this.root, repoId, rel);
    if (grant) {
      touchMarkdownGrant(this.root, grant);
      return { allowed: true, reason: `grant ${grant.id}` };
    }
    return { allowed: false, reason: 'not whitelisted' };
  }

  /** Allowlisted umbrella files with uncommitted changes (empty without a git root). */
  rootPendingFiles(): string[] {
    if (!this.gitInfo(this.root).available) return [];
    return allChangedFiles(this.root).filter((f) => isRootCommitAllowed(f, this.rootCommitAllow()));
  }

  nextActions(repos: RepoState[], blocking: Question[], questions: Question[]): NextAction[] {
    const out: NextAction[] = [];

    for (const q of blocking) {
      out.push({
        actor: nextActor(String(q.to)),
        action: '回答阻塞问题',
        detail: `${q.id} (${q.from} → ${q.to})：${q.context.split('\n')[0].slice(0, 120)}`,
        repo: q.repo,
        question: q.id,
        blocking: true,
      });
    }

    // Answered questions belong to the asker: apply the decision, then close.
    for (const q of questions) {
      if (q.status === 'answered') {
        out.push({
          actor: nextActor(String(q.from)),
          action: '应用回答并 close',
          detail: `${q.id} 已回答：先把结论回写到 PLAN/TODO/decisions，再 close(${q.id}, resolution=...)；只 answer 不 close 会一直未闭合`,
          repo: q.repo,
          question: q.id,
          blocking: false,
        });
      } else if (q.status === 'open' && !q.blocking) {
        out.push({
          actor: nextActor(String(q.to)),
          action: '回答非阻塞问题',
          detail: `${q.id} (${q.from} → ${q.to})：${q.context.split('\n')[0].slice(0, 120)}`,
          repo: q.repo,
          question: q.id,
          blocking: false,
        });
      }
    }

    // Every repo advances independently; there is no global active-repo lock.
    for (const repo of repos) {
      const repoId = repo.id;
      const pendingCommit = repo.milestones.filter((x) => x.status === 'accepted');
      if (pendingCommit.length) {
        out.push({
          actor: 'user',
          action: '评审并 commit',
          detail: `${pendingCommit.map((x) => x.id).join(', ')} 已验收，等待 review diff 后批准提交`,
          repo: repoId,
          milestone: pendingCommit[pendingCommit.length - 1].id,
          blocking: false,
        });
        continue;
      }

      if (repo.milestones.length === 0) {
        out.push({
          actor: 'plan',
          action: '补 PLAN.md / 里程碑',
          detail: `${repoId} 没有解析到任何 M；先写 PLAN 的里程碑总览和 TODO-M1`,
          repo: repoId,
          blocking: false,
        });
        continue;
      }

      const m = repo.currentMilestone;
      if (!m) {
        out.push({
          actor: 'main',
          action: '仓内里程碑收尾',
          detail: `${repoId} 所有 M 已验收；确认后进入阶段验收`,
          repo: repoId,
          blocking: false,
        });
        continue;
      }

      const worker: Role = this.repoIsOps(repoId) ? 'ops' : 'todo';
      const planner: Role = this.repoIsOps(repoId) ? 'ops' : 'plan';
      const base = { repo: repoId, milestone: m.id, blocking: false };
      switch (m.status) {
        case 'planned':
          out.push({
            ...base,
            actor: planner,
            action: `写 TODO-${m.id}.md`,
            detail: `${repoId} / ${m.id}「${m.title}」还没有 TODO；${planner} agent 按 PLAN 生成`,
          });
          break;
        case 'todo_ready':
          out.push({
            ...base,
            actor: worker,
            action: `claim 并实现 ${m.id}`,
            detail: `${repoId} / ${m.id}「${m.title}」TODO 已就绪`,
          });
          break;
        case 'implementing':
          out.push({
            ...base,
            actor: worker,
            action: `实现并用 evidence_run 记录证据`,
            detail: `${repoId} / ${m.id}「${m.title}」实现中；完成后调用 milestone_complete`,
          });
          break;
        case 'review':
          out.push({
            ...base,
            actor: this.repoIsOps(repoId) ? 'main' : 'plan',
            action: `验收 ${m.id}`,
            detail: `${repoId} / ${m.id}「${m.title}」待验收；证据 ${m.evidence.length} 条`,
          });
          break;
        case 'rejected':
          out.push({
            ...base,
            actor: worker,
            action: `按打回意见返工 ${m.id}`,
            detail: `${repoId} / ${m.id}「${m.title}」已被打回`,
          });
          break;
        case 'accepted':
        case 'committed':
          out.push({
            ...base,
            actor: 'user',
            action: '评审并通过 commit',
            detail: `${repoId} / ${m.id} 已验收，等待用户 review diff 后提权提交`,
          });
          break;
      }
    }

    if (repos.length === 0) {
      out.push({
        actor: 'main',
        action: '配置仓库',
        detail: 'program.yaml 还没有 repos',
        blocking: true,
      });
    }

    return out;
  }

  /* --------------------------- mutations ---------------------------- */

  /** Validate a phase activation without writing. */
  assertPhaseActivation(id: string, acceptPrevious = false): void {
    const p = this.cfg.phases.find((x) => x.id === id);
    if (!p) throw new Error(`未知阶段 ${id}`);
    if (acceptPrevious) return;
    const previous = this.cfg.phases.filter((q) => q.status === 'active' && q.id !== id);
    if (previous.length) {
      throw new Error(
        `阶段 ${previous.map((q) => q.id).join(', ')} 仍为 active；` +
          `加 accept_previous=true 明确接受旧阶段，或先单独设置其状态`,
      );
    }
  }

  updatePhase(
    id: string,
    status: 'planned' | 'active' | 'accepted' | 'done',
    opts: { acceptPrevious?: boolean } = {},
  ): { id: string; from: string; to: string; auto: boolean }[] {
    return withLock(this.root, 'program', () => {
      const fresh = loadConfig(this.root);
      if (fresh) this.cfg = fresh;
      const p = this.cfg.phases.find((x) => x.id === id);
      if (!p) throw new Error(`未知阶段 ${id}`);
      const changes: { id: string; from: string; to: string; auto: boolean }[] = [];
      // Activating a phase is explicit: by default it never changes another
      // phase. The caller must opt in to accepting the previously active one.
      if (status === 'active') {
        this.assertPhaseActivation(id, opts.acceptPrevious);
        const previous = this.cfg.phases.filter((q) => q.status === 'active' && q.id !== id);
        if (opts.acceptPrevious) {
          for (const q of previous) {
            changes.push({ id: q.id, from: q.status, to: 'accepted', auto: true });
            q.status = 'accepted';
          }
        }
      }
      if (p.status !== status) {
        changes.push({ id: p.id, from: p.status, to: status, auto: false });
      }
      p.status = status;
      this.save();
      return changes;
    });
  }

  private assertMilestoneId(milestone: string): void {
    if (!MS_ID_RE.test(milestone)) {
      throw new Error(`非法里程碑编号: ${milestone}（应形如 M1）`);
    }
  }

  todoPath(repoId: string, milestone: string): string {
    this.assertMilestoneId(milestone);
    return path.join(this.repoRef(repoId).abs, `TODO-${milestone}.md`);
  }

  requireTodo(repoId: string, milestone: string): { abs: string; doc: TodoDoc } {
    const abs = this.todoPath(repoId, milestone);
    const doc = parseTodo(abs);
    if (!doc) throw new Error(`${repoId} 缺少 TODO-${milestone}.md；先由 PLAN agent 生成`);
    return { abs, doc };
  }

  claim(repoId: string, milestone: string, role: Role): MilestoneState {
    this.assertMilestoneId(milestone);
    return withLock(this.root, `todo-${repoId}-${milestone}`, () =>
      this.claimUnlocked(repoId, milestone, role),
    );
  }

  private claimUnlocked(repoId: string, milestone: string, role: Role): MilestoneState {
    this.assertNotBlocked(role, repoId);
    const { abs, doc } = this.requireTodo(repoId, milestone);
    if (!['todo_ready', 'rejected', 'planned'].includes(doc.status)) {
      throw new Error(`${milestone} 当前状态为 ${doc.statusRaw}，不能 claim（需 待实现/已打回）`);
    }
    const attempts = (doc.body.match(/^\s*-\s.*\*\*(?:通过|打回)\*\*/gm) ?? []).length;
    writeAtomic(abs, setTodoStatus(readTextRequired(abs), 'implementing'));
    logEvent(this.root, { role, tool: 'milestone_claim', repo: repoId, milestone, ok: true });
    this.notifyEvent({
      from: role,
      repo: repoId,
      to: [role === 'ops' ? { role: 'main' } : { role: 'plan', repo: repoId }],
      kind: 'event',
      subject: `${repoId}/${milestone} 开始实现`,
      refs: { repo: repoId, milestone },
      key: `${repoId}:${milestone}:claim:${attempts}`,
    });
    return this.milestone(repoId, milestone);
  }

  complete(repoId: string, milestone: string, role: Role): MilestoneState {
    this.assertMilestoneId(milestone);
    return withLock(this.root, `todo-${repoId}-${milestone}`, () =>
      this.completeUnlocked(repoId, milestone, role),
    );
  }

  private completeUnlocked(repoId: string, milestone: string, role: Role): MilestoneState {
    this.assertNotBlocked(role, repoId);
    const { abs, doc } = this.requireTodo(repoId, milestone);
    if (doc.status !== 'implementing') {
      throw new Error(`${milestone} 当前状态为 ${doc.statusRaw}，不能 complete（需 实现中）`);
    }
    const evidence = this.evidenceFor(repoId, milestone, doc);
    if (evidence.length === 0) {
      throw new Error(`${milestone} 没有任何证据；先调用 evidence_run 运行测试/构建`);
    }
    const latest = evidence[evidence.length - 1];
    let text = readTextRequired(abs);
    text = setTodoStatus(text, 'review');
    // Record the SHA that was actually verified now, not only at accept time.
    const verifiedSha = latest?.head || this.gitInfo(this.repoRef(repoId).abs).head;
    if (verifiedSha) text = setTodoSha(text, verifiedSha);
    writeAtomic(abs, text);
    logEvent(this.root, { role, tool: 'milestone_complete', repo: repoId, milestone, ok: true });
    this.notifyEvent({
      from: role,
      repo: repoId,
      to: [role === 'ops' ? { role: 'main' } : { role: 'plan', repo: repoId }],
      kind: 'event',
      subject: `${repoId}/${milestone} 实现完成，待验收`,
      body: `证据 ${evidence.length} 条；最后一条 ${evidence[evidence.length - 1]?.command || '-'}`,
      refs: {
        repo: repoId,
        milestone,
        evidence_id: evidence[evidence.length - 1]?.id || '',
      },
      key: `${repoId}:${milestone}:complete:${evidence.length}`,
    });
    return this.milestone(repoId, milestone);
  }

  milestone(repoId: string, milestone: string): MilestoneState {
    const st = this.repoState(repoId);
    const m = st.milestones.find((x) => x.id === milestone);
    if (!m) throw new Error(`${repoId} 没有里程碑 ${milestone}`);
    return m;
  }

  accept(
    repoId: string,
    milestone: string,
    role: Role,
    opts: { note?: string; force?: boolean } = {},
  ): MilestoneState {
    this.assertMilestoneId(milestone);
    return withLock(this.root, `todo-${repoId}-${milestone}`, () =>
      this.acceptUnlocked(repoId, milestone, role, opts),
    );
  }

  private acceptUnlocked(
    repoId: string,
    milestone: string,
    role: Role,
    opts: { note?: string; force?: boolean } = {},
  ): MilestoneState {
    if (role !== 'plan' && role !== 'main') {
      throw new Error(`只有 PLAN/主 agent 能验收；当前角色 ${role}`);
    }
    this.assertNotBlocked(role, repoId);
    const { abs, doc } = this.requireTodo(repoId, milestone);
    if (doc.status !== 'review' && !opts.force) {
      throw new Error(
        `${milestone} 当前状态为 ${doc.statusRaw}，需先 milestone_complete 进入待验收`,
      );
    }
    const evidence = this.evidenceFor(repoId, milestone, doc);
    const latest = evidence[evidence.length - 1];
    if (!opts.force) {
      if (!latest) throw new Error(`${milestone} 没有证据；拒绝验收`);
      if (latest.exitCode !== 0) {
        throw new Error(`${milestone} 最新证据 exit=${latest.exitCode}；拒绝验收`);
      }
    }

    const ref = this.repoRef(repoId);
    const gi = this.gitInfo(ref.abs);
    const currentHash = workingTreeHash(ref.abs);
    let note = opts.note || '';
    if (latest?.tree && latest.tree !== workingTreeOid(ref.abs)) {
      note += '\n注意：最新证据之后工作区又发生了变化，建议重新跑 evidence_run。';
    }

    let text = readTextRequired(abs);
    text = setTodoStatus(text, 'accepted');
    text = setTodoSha(text, gi.head || 'working-tree');
    text = markAcceptanceDone(text);
    text = appendReview(text, {
      at: isoNow(),
      action: 'accept',
      by: role,
      note: note.trim(),
      head: gi.shortHead,
      dirty: gi.dirty,
      evidence: latest ? `${latest.command} (exit ${latest.exitCode})` : '(force)',
    });
    writeAtomic(abs, text);
    logEvent(this.root, {
      role,
      tool: 'milestone_accept',
      repo: repoId,
      milestone,
      ok: true,
      detail: { head: gi.head, tree_hash: currentHash, evidence: evidence.length },
    });
    this.notifyEvent({
      from: role,
      repo: repoId,
      to: [{ role: 'main' }, { role: 'user' }],
      kind: 'event',
      subject: `${repoId}/${milestone} 已验收，待 review/提交`,
      body: `受验 SHA ${gi.head || 'working-tree'}；证据 ${evidence.length} 条。`,
      refs: { repo: repoId, milestone, sha: gi.head || '' },
      key: `${repoId}:${milestone}:accept:${gi.head || 'wt'}`,
    });
    return this.milestone(repoId, milestone);
  }

  reject(repoId: string, milestone: string, role: Role, reason: string): MilestoneState {
    this.assertMilestoneId(milestone);
    return withLock(this.root, `todo-${repoId}-${milestone}`, () =>
      this.rejectUnlocked(repoId, milestone, role, reason),
    );
  }

  private rejectUnlocked(
    repoId: string,
    milestone: string,
    role: Role,
    reason: string,
  ): MilestoneState {
    if (role !== 'plan' && role !== 'main') {
      throw new Error(`只有 PLAN/主 agent 能打回；当前角色 ${role}`);
    }
    if (!reason.trim()) throw new Error('打回必须写原因');
    this.assertNotBlocked(role, repoId);
    const { abs, doc } = this.requireTodo(repoId, milestone);
    if (doc.status !== 'review') {
      throw new Error(`${milestone} 当前状态为 ${doc.statusRaw}，只有待验收的 M 可以打回`);
    }
    const gi = this.gitInfo(this.repoRef(repoId).abs);
    let text = readTextRequired(abs);
    text = setTodoStatus(text, 'rejected');
    text = appendReview(text, {
      at: isoNow(),
      action: 'reject',
      by: role,
      note: reason,
      head: gi.shortHead,
      dirty: gi.dirty,
      evidence: '',
    });
    writeAtomic(abs, text);
    logEvent(this.root, {
      role,
      tool: 'milestone_reject',
      repo: repoId,
      milestone,
      ok: true,
      detail: { reason },
    });
    this.notifyEvent({
      from: role,
      repo: repoId,
      to: [{ role: this.repoIsOps(repoId) ? 'ops' : 'todo', repo: repoId }],
      kind: 'event',
      subject: `${repoId}/${milestone} 被打回`,
      body: reason,
      refs: { repo: repoId, milestone, reason },
      key: `${repoId}:${milestone}:reject:${Date.now()}`,
    });
    return this.milestone(repoId, milestone);
  }

  /** Evidence from the tracked JSONL file plus legacy TODO entries. */
  private evidenceFor(repoId: string, milestone: string, doc: TodoDoc) {
    const legacy = parseEvidence(doc);
    const tracked = parseEvidenceFile(this.repoRef(repoId).abs, milestone);
    return [...legacy, ...tracked].sort((a, b) => a.at.localeCompare(b.at));
  }

  /* ---------------------------- evidence ----------------------------- */

  async runEvidence(input: {
    repoId: string;
    milestone: string;
    command: string;
    role: Role;
    cwd?: string;
    timeoutMs?: number;
  }): Promise<{
    id: string;
    exitCode: number;
    head: string;
    tree: string;
    dirty: boolean;
    output: string;
    todoFile: string;
    evidenceFile: string;
  }> {
    const { repoId, milestone, command, role } = input;
    if (role !== 'user') {
      const mutation = opsMutationReason(command);
      if (mutation) throw new Error(opsMutationMessage(mutation.reason));
    }
    const ref = this.repoRef(repoId);
    this.requireTodo(repoId, milestone); // validate early
    const cwd = input.cwd ? path.resolve(ref.abs, input.cwd) : ref.abs;
    if (!within(ref.abs, cwd)) throw new Error(`evidence cwd 必须在仓库内: ${cwd}`);

    const started = Date.now();
    const result = await runCommand(command, cwd, input.timeoutMs ?? 900_000);
    const gi = this.gitInfo(ref.abs);
    const tree = workingTreeOid(ref.abs);

    const recorded = withLock(this.root, `todo-${repoId}-${milestone}`, () => {
      const { abs, doc } = this.requireTodo(repoId, milestone);
      const list = this.evidenceFor(repoId, milestone, doc);
      const nextId = Math.max(0, ...list.map((e) => Number(/^E(\d+)$/.exec(e.id)?.[1] ?? 0))) + 1;
      const id = `E${nextId}`;
      const at = isoNow();
      const fullOutput = [
        `$ ${command}`,
        `exit: ${result.code}`,
        `head: ${gi.head}`,
        `tree: ${tree}`,
        `dirty: ${gi.dirty}`,
        '',
        '--- stdout ---',
        result.stdout,
        '--- stderr ---',
        result.stderr,
      ].join('\n');

      const dir = path.join(evidenceDir(this.root), repoId, milestone);
      ensureDir(dir);
      writeAtomic(path.join(dir, `${id}-${Date.now()}.log`), fullOutput);

      const tail = truncate([result.stdout, result.stderr].filter(Boolean).join('\n'), 4000);
      const evidenceFile = appendEvidenceFile(ref.abs, milestone, {
        id,
        at,
        command,
        exitCode: result.code,
        head: gi.shortHead,
        tree,
        dirty: gi.dirty,
        outputTail: tail,
      });
      return {
        id,
        output: tail,
        todoFile: path.relative(this.root, abs),
        evidenceFile: path.relative(this.root, evidenceFile),
      };
    });

    logEvent(this.root, {
      role,
      tool: 'evidence_run',
      repo: repoId,
      milestone,
      ok: result.code === 0,
      detail: { command, exit: result.code, ms: Date.now() - started },
    });

    return {
      id: recorded.id,
      exitCode: result.code,
      head: gi.shortHead,
      tree,
      dirty: gi.dirty,
      output: recorded.output,
      todoFile: recorded.todoFile,
      evidenceFile: recorded.evidenceFile,
    };
  }

  /* --------------------------- scope check --------------------------- */

  scopeCheck(
    repoId: string,
    milestone?: string,
    role: Role = 'todo',
    opts: { enforceAcl?: boolean; files?: string[] } = {},
  ) {
    const enforceAcl = opts.enforceAcl ?? (role === 'todo' || role === 'ops');
    const ref = this.repoRef(repoId);
    const changed = opts.files ?? allChangedFiles(ref.abs);
    const st = this.repoState(repoId);
    const m = milestone ? st.milestones.find((x) => x.id === milestone) : st.currentMilestone;
    const todo = m ? parseTodo(path.join(ref.abs, `TODO-${m.id}.md`)) : null;
    const allowed = todo?.allowedFiles || [];
    const violations: { file: string; reason: string }[] = [];
    const outOfScope: string[] = [];
    const warnings: string[] = [];

    const repos = this.repoRefs().map((r) => ({ id: r.id, abs: r.abs }));
    if (enforceAcl) {
      for (const f of changed) {
        if (isWorkflowManaged(f)) continue; // workflow tools maintain these by design
        const abs = path.join(ref.abs, f);
        const acl = checkAcl(
          role,
          abs,
          this.root,
          repoId,
          ref.abs,
          repos,
          this.mainMarkdownAllow(),
        );
        if (!acl.allowed) violations.push({ file: f, reason: acl.reason });
      }
    }

    if (allowed.length > 0) {
      for (const f of changed) {
        if (isWorkflowManaged(f)) continue;
        const ok = allowed.some((a) => matchGlob(f, a.replace(/^\.\//, '')));
        if (!ok) {
          outOfScope.push(f);
          warnings.push(`${f} 不在 TODO 声明的「影响文件」里`);
        }
      }
    } else if (changed.length > 0) {
      warnings.push('TODO 未声明可修改文件清单，只能按角色 ACL 判断');
    }

    return {
      repo: repoId,
      milestone: m?.id,
      changed: changed.filter((f) => !isWorkflowManaged(f)),
      allowedFiles: allowed,
      outOfScope,
      violations,
      warnings,
      pass:
        violations.length === 0 && !((role === 'todo' || role === 'ops') && outOfScope.length > 0),
    };
  }

  /* ----------------------------- commit ------------------------------ */

  /** The milestone being committed: explicit, accepted-but-uncommitted, or current. */
  private milestoneForCommit(repoId: string, explicit?: string): MilestoneState | null {
    const st = this.repoState(repoId);
    if (explicit) {
      const found = st.milestones.find((m) => m.id === explicit);
      if (!found) throw new Error(`${repoId} 没有里程碑 ${explicit}`);
      return found;
    }
    const accepted = st.milestones.filter((m) => m.status === 'accepted');
    if (accepted.length) return accepted[accepted.length - 1];
    return st.currentMilestone;
  }

  /**
   * Commit exactly the approval's tree through a temporary index. The real
   * index is untouched during the commit; afterwards only the approved paths
   * are synced to the new HEAD, leaving unrelated staged/worktree changes
   * alone.
   */
  private commitSnapshot(
    a: Approval,
    repoAbs: string,
    files: string[],
    allow: { allowPaths?: string[]; allowReason?: string } = {},
  ): string {
    // Serialize the final check + overlay + commit so a concurrent commit
    // cannot slip between them and drop its files.
    return withLock(this.root, `commit-${a.repo}`, () =>
      this.commitSnapshotLocked(a, repoAbs, files, allow),
    );
  }

  private commitSnapshotLocked(
    a: Approval,
    repoAbs: string,
    files: string[],
    allow: { allowPaths?: string[]; allowReason?: string } = {},
  ): string {
    if (!a.staged_tree) throw new Error(`审批 ${a.id} 没有暂存快照`);
    this.assertSnapshotApplicable(a, repoAbs);
    const indexPath = this.makeTempIndex();
    try {
      const env: NodeJS.ProcessEnv = {
        GIT_INDEX_FILE: indexPath,
        WF_APPROVAL_ID: a.id,
      };
      if (allow.allowPaths?.length) env.WF_ALLOW_PATHS = allow.allowPaths.join(',');
      if (allow.allowReason) env.WF_ALLOW_REASON = allow.allowReason;
      // If HEAD moved (including unborn -> born), apply only the approved paths
      // on top of the current commit; newer commits must be disjoint.
      const headBefore = this.gitInfo(repoAbs).head;
      let tree = a.staged_tree;
      if (headBefore !== a.base_head) {
        const merged = overlayTree(repoAbs, headBefore, a.staged_tree, a.files, env);
        if (!merged.ok) throw new Error(`git update-index 失败: ${merged.err || merged.out}`);
        tree = merged.out.trim();
        if (!tree) throw new Error('无法构造并行提交的 tree');
      }
      // The pre-commit hook checks the tree that will actually be recorded,
      // not the original snapshot, when the base moved.
      env.WF_APPROVAL_TREE = tree;
      const read = readTreeToIndex(repoAbs, tree, env);
      if (!read.ok) throw new Error(`git read-tree 失败: ${read.err}`);
      const res = gitCommit(repoAbs, a.message, env);
      if (!res.ok) throw new Error(`git commit 失败: ${res.err || res.out}`);
      const head = this.gitInfo(repoAbs).head;
      // Keep the user's real index consistent for the committed paths only.
      const reset = resetPaths(repoAbs, files);
      if (!reset.ok) {
        logEvent(this.root, {
          role: 'system',
          tool: 'commit_index_sync',
          repo: a.repo,
          ok: false,
          detail: { approval: a.id, error: reset.err || reset.out },
        });
      }
      return head;
    } finally {
      this.cleanupTempIndex(indexPath);
    }
  }

  /** The tree a snapshot commit would create, including a moved-base overlay. */
  private mergedSnapshotTree(a: Approval, repoAbs: string): string {
    if (!a.staged_tree) throw new Error(`审批 ${a.id} 没有暂存快照`);
    const head = this.gitInfo(repoAbs).head;
    if (head === a.base_head) return a.staged_tree;
    const indexPath = this.makeTempIndex();
    try {
      const env: NodeJS.ProcessEnv = { GIT_INDEX_FILE: indexPath };
      const merged = overlayTree(repoAbs, head, a.staged_tree, a.files, env);
      if (!merged.ok) throw new Error(`git update-index 失败: ${merged.err || merged.out}`);
      const tree = merged.out.trim();
      if (!tree) throw new Error('无法构造并行提交的 tree');
      return tree;
    } finally {
      this.cleanupTempIndex(indexPath);
    }
  }

  /** Temp index so a request/commit never touches the user's real index. */
  private makeTempIndex(): string {
    const dir = path.join(runtimeDir(this.root), 'tmp');
    ensureDir(dir);
    return path.join(dir, `index-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  }

  private cleanupTempIndex(indexPath: string): void {
    try {
      fs.rmSync(indexPath, { force: true });
    } catch {
      /* temp index cleanup is best-effort */
    }
  }

  private normalizeSelected(files: string[] | undefined): string[] {
    if (!files?.length) return [];
    return files.map((raw) => {
      const f = raw.trim().replace(/\\/g, '/');
      if (!f) throw new Error('files 不能包含空路径');
      if (path.isAbsolute(f)) throw new Error(`files 必须是仓库相对路径: ${raw}`);
      const norm = path.posix.normalize(f);
      if (norm === '..' || norm.startsWith('../')) {
        throw new Error(`files 不能逃出仓库: ${raw}`);
      }
      return norm;
    });
  }

  private assertRootCommitFiles(
    files: string[],
    opts: { staged?: boolean; env?: NodeJS.ProcessEnv; tree?: string } = {},
  ): void {
    const gi = this.gitInfo(this.root);
    if (!gi.available && gi.error !== 'no commits yet') {
      throw new Error(`伞仓不是 git 仓库: ${this.root}`);
    }
    if (files.length === 0) throw new Error('伞仓没有可提交的改动');
    const allow = this.rootCommitAllow();
    const bad = files.filter((f) => !isRootCommitAllowed(f, allow));
    if (bad.length) {
      throw new Error(
        `伞仓提交包含不允许的路径（当前白名单：${allow.join(', ') || '空'}）:\n` +
          bad.map((f) => `- ${f}`).join('\n'),
      );
    }
    const links = opts.tree
      ? treeGitlinkPaths(this.root, opts.tree)
      : opts.staged
        ? stagedGitlinkPaths(this.root, opts.env)
        : gitlinkPaths(this.root);
    // Untracked nested repositories are not gitlinks yet; `git add` would turn
    // them into one (or refuse), so reject the directory by its `.git` entry.
    const nested = files.filter((f) => exists(path.join(this.root, f, '.git')));
    if (links.length || nested.length) {
      const bad = [...new Set([...links, ...nested])];
      throw new Error(
        `伞仓包含 gitlink/嵌套仓库，拒绝提交:\n${bad.map((f) => `- ${f}`).join('\n')}`,
      );
    }
  }

  /** A partial selection that only names the new side would leave the old file. */
  private assertRenameSelection(repoAbs: string, selected: string[]): void {
    const missing = renamedFiles(repoAbs)
      .filter((r) => selected.includes(r.to) && !selected.includes(r.from))
      .map((r) => r.from);
    if (missing.length) {
      throw new Error(
        `所选路径包含重命名；请同时传入旧路径: ${missing.join(', ')}；或省略 files 提交全部改动`,
      );
    }
  }

  requestCommit(input: {
    repoId: string;
    message: string;
    role: Role;
    milestone?: string;
    /** Optional repo-relative paths to include; omit for all changes. */
    files?: string[];
  }): {
    approval: Approval;
    diffStat: string;
    files: string[];
  } {
    if (input.repoId === ROOT_REPO_ID) {
      if (input.role !== 'main' && input.role !== 'user') {
        throw new Error(`只有 main/user 能提交伞仓；当前角色 ${input.role}`);
      }
      const gi = this.gitInfo(this.root);
      if (!gi.available && gi.error !== 'no commits yet') {
        throw new Error(`伞仓不是 git 仓库: ${this.root}`);
      }
      const changed = allChangedFiles(this.root);
      if (changed.length === 0) throw new Error('伞仓没有可提交的改动');
      const selected = this.normalizeSelected(input.files);
      if (selected.length) {
        this.assertRenameSelection(this.root, selected);
        const candidates = changed.filter((f) =>
          selected.some((p) => f === p || f.startsWith(p.replace(/\/+$/, '') + '/')),
        );
        this.assertRootCommitFiles(candidates);
      } else {
        this.assertRootCommitFiles(changed);
      }
      const indexPath = this.makeTempIndex();
      try {
        const env = { GIT_INDEX_FILE: indexPath };
        const base = gi.head;
        const read = readTreeToIndex(this.root, base, env);
        if (!read.ok) throw new Error(`git read-tree 失败: ${read.err}`);
        const stage = stagePaths(this.root, selected.length ? selected : [], env);
        if (!stage.ok) throw new Error(`git add 失败: ${stage.err}`);
        const files = stagedFiles(this.root, env);
        this.assertRootCommitFiles(files, { staged: true, env });
        const stagedTree = stagedTreeOid(this.root, env);
        if (!stagedTree) throw new Error('无法写入暂存快照（是否有未解决的冲突？）');
        const stat = diffStatStaged(this.root, env);
        const a = withLock(this.root, `approvals-${ROOT_REPO_ID}`, () => {
          const created = createApproval(this.root, {
            repo: ROOT_REPO_ID,
            tree_hash: workingTreeHash(this.root),
            staged_tree: stagedTree,
            base_head: base,
            file_hashes: stagedFileHashes(this.root, env),
            message: input.message,
            files,
            requested_by: input.role,
          });
          return created;
        });
        logEvent(this.root, {
          role: input.role,
          tool: 'commit_request',
          repo: ROOT_REPO_ID,
          ok: true,
          detail: { approval: a.id, files: files.length, root: true, partial: selected.length > 0 },
        });
        this.notifyEvent({
          from: input.role,
          repo: ROOT_REPO_ID,
          to: [{ role: 'user' }],
          kind: 'approval_request',
          subject: `root（伞仓文档）请求提交：${input.message}`,
          body: `${files.length} 个文件\n${stat}`,
          refs: { repo: ROOT_REPO_ID, approval_id: a.id, files },
          key: `${ROOT_REPO_ID}:commit-request:${a.id}`,
        });
        return { approval: a, diffStat: stat, files };
      } finally {
        this.cleanupTempIndex(indexPath);
      }
    }

    const ref = this.repoRef(input.repoId);
    const changed = allChangedFiles(ref.abs);
    if (changed.length === 0) throw new Error('没有可提交的改动');
    const selected = this.normalizeSelected(input.files);
    if (selected.length) this.assertRenameSelection(ref.abs, selected);
    const milestone = this.milestoneForCommit(input.repoId, input.milestone);
    const base = this.gitInfo(ref.abs).head;
    const indexPath = this.makeTempIndex();
    try {
      const env = { GIT_INDEX_FILE: indexPath };
      const read = readTreeToIndex(ref.abs, base, env);
      if (!read.ok) throw new Error(`git read-tree 失败: ${read.err}`);
      const stage = stagePaths(ref.abs, selected.length ? selected : [], env);
      if (!stage.ok) throw new Error(`git add 失败: ${stage.err}`);
      const files = stagedFiles(ref.abs, env);
      if (files.length === 0) throw new Error('所选路径没有可提交的改动');
      const scopeRole = this.repoIsOps(input.repoId) ? 'ops' : input.role;
      const scope = this.scopeCheck(input.repoId, milestone?.id, scopeRole, {
        enforceAcl: false,
        files,
      });
      assertCommitScope(scope, scopeRole);
      const stagedTree = stagedTreeOid(ref.abs, env);
      if (!stagedTree) throw new Error('无法写入暂存快照（是否有未解决的冲突？）');
      const stat = diffStatStaged(ref.abs, env);
      const a = withLock(this.root, `approvals-${input.repoId}`, () => {
        const created = createApproval(this.root, {
          repo: input.repoId,
          milestone: milestone?.id,
          tree_hash: workingTreeHash(ref.abs),
          staged_tree: stagedTree,
          base_head: base,
          file_hashes: stagedFileHashes(ref.abs, env),
          message: input.message,
          files,
          requested_by: input.role,
        });
        return created;
      });
      logEvent(this.root, {
        role: input.role,
        tool: 'commit_request',
        repo: input.repoId,
        ok: true,
        detail: { approval: a.id, files: files.length, partial: selected.length > 0 },
      });
      this.notifyEvent({
        from: input.role,
        repo: input.repoId,
        to: [{ role: 'user' }],
        kind: 'approval_request',
        subject: `${input.repoId} 请求提交：${input.message}`,
        body: `${files.length} 个文件\n${stat}`,
        refs: {
          repo: input.repoId,
          approval_id: a.id,
          files,
        },
        key: `${input.repoId}:commit-request:${a.id}`,
      });
      return { approval: a, diffStat: stat, files };
    } finally {
      this.cleanupTempIndex(indexPath);
    }
  }

  /**
   * Why an approval can no longer be applied, or null when it is still valid.
   * Snapshot approvals survive a moved HEAD when disjoint files changed.
   */
  approvalProblem(a: Approval): string | null {
    if (a.used_at) return '已提交';
    if (a.canceled_at) return '已取消';
    if (a.superseded_at) return `已被 ${a.superseded_by ?? '新的 commit_request'} 取代`;
    const ref = this.repoRef(a.repo);
    if (!a.staged_tree) {
      const current = workingTreeHash(ref.abs);
      return current === a.tree_hash ? null : `工作区内容已变化（审批时 ${a.tree_hash}）`;
    }
    if (!treeExists(ref.abs, a.staged_tree)) return '审批快照不存在';
    const head = this.gitInfo(ref.abs).head;
    if (!a.base_head) {
      // The approval was created against an unborn HEAD. If HEAD has since been
      // born, every path in it arrived after the request; any approved path
      // that now exists would be overwritten.
      if (!head) return null;
      const changed = pathsInTree(ref.abs, head);
      const overlap = overlappingPaths(a.files, changed);
      return overlap.length
        ? `文件已被新的首个提交修改：${overlap.join(', ')}；请重新 commit_request`
        : null;
    }
    if (head === a.base_head) return null;
    if (!isAncestor(ref.abs, a.base_head, head)) return '分支历史已变化';
    const changed = new Set(changedPathsBetween(ref.abs, a.base_head, head));
    const overlap = overlappingPaths(a.files, changed);
    if (overlap.length) {
      return `文件已被其他提交修改：${overlap.join(', ')}；请重新 commit_request`;
    }
    return null;
  }

  /**
   * A snapshot approval can still be applied when HEAD moved, as long as the
   * commits in between touched paths disjoint from the approved snapshot.
   */
  private assertSnapshotApplicable(a: Approval, _repoAbs: string): void {
    const problem = this.approvalProblem(a);
    if (problem && problem !== '已提交' && problem !== '已取消') {
      throw new Error(problem);
    }
  }

  approve(id: string, by = 'user'): Approval {
    const a = resolveApproval(this.root, id);
    if (!a) throw new Error(`审批 ${id} 不存在`);
    if (a.used_at) throw new Error(`审批 ${id} 已使用`);
    if (a.canceled_at) throw new Error(`审批 ${id} 已被用户取消`);
    if (a.superseded_at) {
      throw new Error(
        `审批 ${id} 已被 ${a.superseded_by ?? '新的 commit_request'} 取代；请使用新审批`,
      );
    }
    const ref = this.repoRef(a.repo);
    if (a.staged_tree) {
      // The reviewed snapshot is an immutable tree object. The branch may have
      // advanced, but only if the newer commits touched disjoint files.
      this.assertSnapshotApplicable(a, ref.abs);
      if (!treeExists(ref.abs, a.staged_tree)) {
        throw new Error(`审批快照 ${a.staged_tree.slice(0, 8)} 不存在；请重新 commit_request`);
      }
    } else {
      const current = workingTreeHash(ref.abs);
      if (current !== a.tree_hash) {
        throw new Error(
          `工作区内容已变化（审批时 ${a.tree_hash}，现在 ${current}）；请重新 commit_request`,
        );
      }
    }
    a.approved_at = isoNow();
    a.approved_by = by;
    writeApproval(this.root, a);
    logEvent(this.root, {
      role: 'user',
      tool: 'approve',
      repo: a.repo,
      ok: true,
      detail: { approval: id },
    });
    // Approving is how the human handles the notification; clear it from the inbox.
    try {
      this.msgs.ackByRef({ role: 'user' }, 'approval_id', id);
    } catch {
      /* the approval is recorded; notification cleanup is best-effort */
    }
    return a;
  }

  /** Approve several commit snapshots in one action; each result is reported. */
  approveMany(ids: string[], by = 'user'): { id: string; ok: boolean; error?: string }[] {
    return Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean))).map((id) => {
      try {
        this.approve(id, by);
        return { id, ok: true };
      } catch (e) {
        return { id, ok: false, error: (e as Error).message };
      }
    });
  }

  /** Cancel every pending approval that can no longer be applied. */
  cleanupStaleApprovals(by = 'user'): { id: string; repo: string; problem: string }[] {
    const out: { id: string; repo: string; problem: string }[] = [];
    for (const a of this.approvals()) {
      if (a.used_at || a.canceled_at || a.superseded_at) continue;
      const problem = this.approvalProblem(a);
      if (!problem) continue;
      this.cancelApproval(a.id, by, `stale approval cleanup: ${problem}`.slice(0, 240));
      out.push({ id: a.id, repo: a.repo, problem });
    }
    return out;
  }

  /** Cancel a pending approval (user action); it can no longer be approved/committed. */
  cancelApproval(id: string, by = 'user', reason?: string): Approval {
    const a = resolveApproval(this.root, id);
    if (!a) throw new Error(`审批 ${id} 不存在`);
    if (a.used_at) throw new Error(`审批 ${id} 已使用，不能取消`);
    if (a.canceled_at) return a;
    a.canceled_at = isoNow();
    a.canceled_by = by;
    a.cancel_reason = reason;
    writeApproval(this.root, a);
    try {
      this.msgs.ackByRef({ role: 'user' }, 'approval_id', a.id);
    } catch {
      /* best-effort */
    }
    logEvent(this.root, {
      role: 'user',
      tool: 'approval_cancel',
      repo: a.repo,
      ok: true,
      detail: { approval: a.id, reason },
    });
    return a;
  }

  commitApproved(input: {
    repoId: string;
    approvalId: string;
    role: Role;
    dryRun?: boolean;
    /** User-only narrow escape hatch for specific paths. */
    allowPaths?: string[];
    allowReason?: string;
  }) {
    const ref = this.repoRef(input.repoId);
    const a = resolveApproval(this.root, input.approvalId);
    if (!a) throw new Error(`审批 ${input.approvalId} 不存在`);
    if (a.repo !== input.repoId) throw new Error(`审批属于 ${a.repo}，不是 ${input.repoId}`);
    if (a.canceled_at) throw new Error(`审批 ${a.id} 已被用户取消`);
    if (a.superseded_at) {
      throw new Error(
        `审批 ${a.id} 已被 ${a.superseded_by ?? '新的 commit_request'} 取代；请使用新审批`,
      );
    }
    if (!a.approved_at)
      throw new Error(`审批 ${a.id} 尚未由用户批准（mpt-workflow approve ${a.id}）`);
    if (a.used_at) throw new Error(`审批 ${a.id} 已在 ${a.used_at} 使用`);

    const snapshot = Boolean(a.staged_tree);
    let files: string[];
    let dryHash: string;
    if (a.staged_tree) {
      this.assertSnapshotApplicable(a, ref.abs);
      if (!treeExists(ref.abs, a.staged_tree)) {
        throw new Error(`审批快照 ${a.staged_tree.slice(0, 8)} 不存在；请重新 commit_request`);
      }
      files = a.files;
      if (input.repoId === ROOT_REPO_ID) {
        if (input.role !== 'main' && input.role !== 'user') {
          throw new Error(`只有 main/user 能提交伞仓；当前角色 ${input.role}`);
        }
        this.assertRootCommitFiles(files, { tree: a.staged_tree });
      } else {
        // Scope follows the role that requested the approval, not whoever
        // happens to execute the commit.
        const judgeRole = this.repoIsOps(a.repo) ? 'ops' : (a.requested_by ?? input.role);
        const scope = this.scopeCheck(
          input.repoId,
          a.milestone ?? this.milestoneForCommit(input.repoId)?.id,
          judgeRole,
          { enforceAcl: false, files },
        );
        assertCommitScope(filterAllowedScope(scope, input.allowPaths), judgeRole);
      }
      dryHash = a.staged_tree;
    } else {
      const hash = workingTreeHash(ref.abs);
      if (hash !== a.tree_hash) {
        throw new Error(
          `工作区内容已变化（审批时 ${a.tree_hash}，现在 ${hash}）；请重新 commit_request 并批准`,
        );
      }
      if (input.repoId === ROOT_REPO_ID) {
        if (input.role !== 'main' && input.role !== 'user') {
          throw new Error(`只有 main/user 能提交伞仓；当前角色 ${input.role}`);
        }
        files = allChangedFiles(this.root);
        this.assertRootCommitFiles(files);
      } else {
        const judgeRole = this.repoIsOps(a.repo) ? 'ops' : (a.requested_by ?? input.role);
        const scope = this.scopeCheck(
          input.repoId,
          a.milestone ?? this.milestoneForCommit(input.repoId)?.id,
          judgeRole,
          { enforceAcl: false },
        );
        assertCommitScope(filterAllowedScope(scope, input.allowPaths), judgeRole);
        files = allChangedFiles(ref.abs);
      }
      dryHash = hash;
    }
    if (input.dryRun) {
      let reportTree = dryHash;
      if (a.staged_tree) {
        const head = this.gitInfo(ref.abs).head;
        if (head !== a.base_head) reportTree = this.mergedSnapshotTree(a, ref.abs);
      }
      return {
        dryRun: true,
        files,
        message: a.message,
        tree_hash: reportTree,
        snapshot_tree: a.staged_tree,
        snapshot,
      };
    }

    let head: string;
    if (a.staged_tree) {
      head = this.commitSnapshot(a, ref.abs, files, input);
    } else {
      const stage = stageAll(ref.abs);
      if (!stage.ok) throw new Error(`git add 失败: ${stage.err}`);
      if (input.repoId === ROOT_REPO_ID) {
        this.assertRootCommitFiles(allChangedFiles(this.root));
      }
      if (a.staged_hash) {
        const staged = stagedTreeHash(ref.abs);
        if (staged !== a.staged_hash) {
          throw new Error(
            `暂存区内容已变化（审批时 ${a.staged_hash}，现在 ${staged}）；请重新 commit_request 并批准`,
          );
        }
      }
      const env: NodeJS.ProcessEnv = {};
      if (input.allowPaths?.length) env.WF_ALLOW_PATHS = input.allowPaths.join(',');
      if (input.allowReason) env.WF_ALLOW_REASON = input.allowReason;
      const res = gitCommit(ref.abs, a.message, Object.keys(env).length ? env : undefined);
      if (!res.ok) throw new Error(`git commit 失败: ${res.err || res.out}`);
      head = this.gitInfo(ref.abs).head;
    }

    a.used_at = isoNow();
    writeApproval(this.root, a);
    logEvent(this.root, {
      role: input.role,
      tool: 'commit',
      repo: input.repoId,
      ok: true,
      detail: {
        approval: a.id,
        head,
        files: files.length,
        requested_by: a.requested_by ?? input.role,
      },
    });
    this.notifyEvent({
      from: input.role,
      repo: input.repoId,
      to: [{ role: 'main' }, { role: 'user' }],
      kind: 'event',
      subject: `${input.repoId} 已提交 @ ${head.slice(0, 8)}`,
      body: a.message,
      refs: { repo: input.repoId, commit: head, sha: head, approval_id: a.id },
      key: `${input.repoId}:commit:${head}`,
    });
    return { ok: true, head, files, message: a.message };
  }

  approvals(): Approval[] {
    return listApprovals(this.root);
  }

  /* ----------------------------- ops actions -------------------------- */

  requestOps(input: {
    repoId: string;
    target: string;
    command: string;
    reason: string;
    role: Role;
    summary?: string;
    artifact?: string;
    rollback?: string;
    timeoutMs?: number;
  }): OpsApproval {
    if (input.role !== 'todo' && input.role !== 'ops' && input.role !== 'main') {
      throw new Error(`只有 ops agent(todo)/main 能请求运维操作；当前角色 ${input.role}`);
    }
    this.repoRef(input.repoId);
    const target = input.target.trim();
    const command = input.command.trim();
    const reason = input.reason.trim();
    if (!target) throw new Error('ops target 不能为空（例如 staging / prod / host）');
    if (!command) throw new Error('ops command 不能为空');
    if (!reason) throw new Error('ops reason 不能为空；用户需要知道为什么现在执行');
    if (command.length > 8000) throw new Error('ops command 过长（上限 8000 字符）');
    const incident = input.role === 'main' ? activeIncident(this.root) : null;
    const a = createOpsApproval(this.root, {
      repo: input.repoId,
      target,
      command,
      reason,
      summary: input.summary?.trim() || undefined,
      artifact: input.artifact?.trim() || undefined,
      rollback: input.rollback?.trim() || undefined,
      timeout_ms: Math.min(Math.max(input.timeoutMs ?? 600_000, 1_000), 3_600_000),
      requested_by: input.role,
      incident_id: incident?.id,
    });
    if (incident) {
      a.approved_at = isoNow();
      a.approved_by = 'main:incident';
      writeOpsApproval(this.root, a);
    }
    logEvent(this.root, {
      role: input.role,
      tool: 'ops_request',
      repo: input.repoId,
      ok: true,
      detail: { approval: a.id, target, artifact: a.artifact, incident: a.incident_id },
    });
    this.notifyEvent({
      from: input.role,
      repo: input.repoId,
      to: [{ role: 'user' }],
      kind: 'approval_request',
      subject: `ops: ${target} — ${command.split('\n')[0].slice(0, 100)}`,
      body: [
        a.incident_id ? `事故: ${a.incident_id}（main 自动批准）` : '',
        a.summary ? `做什么: ${a.summary}` : '',
        command,
        a.artifact ? `artifact: ${a.artifact}` : '',
        a.rollback ? `rollback: ${a.rollback}` : '',
        `reason: ${reason}`,
      ]
        .filter(Boolean)
        .join('\n'),
      refs: {
        repo: input.repoId,
        ops_approval_id: a.id,
        target,
        ...(a.incident_id ? { incident_id: a.incident_id } : {}),
      },
      key: `ops:request:${a.id}`,
    });
    return a;
  }

  approveOps(id: string, by = 'user', expectedHash?: string): OpsApproval {
    const initial = resolveOpsApproval(this.root, id);
    if (!initial) throw new Error(`运维审批 ${id} 不存在`);
    const lock = acquireLock(this.root, `ops-${initial.id}`, 60_000);
    if (!lock) throw new Error(`运维审批 ${initial.id} 正在由另一个进程更新`);
    try {
      const a = resolveOpsApproval(this.root, initial.id);
      if (!a) throw new Error(`运维审批 ${initial.id} 不存在`);
      if (!opsContentIntact(a)) {
        throw new Error(`运维审批 ${a.id} 的内容在请求后被修改；请取消后重新 request`);
      }
      if (expectedHash && a.content_hash && expectedHash !== a.content_hash) {
        throw new Error(`运维审批 ${a.id} 的内容与页面显示不一致；请刷新后重新审阅`);
      }
      const state = opsApprovalState(a);
      if (state === 'used') throw new Error(`运维审批 ${a.id} 已执行`);
      if (state === 'canceled') throw new Error(`运维审批 ${a.id} 已取消`);
      if (state === 'expired') throw new Error(`运维审批 ${a.id} 已过期；请重新 request`);
      if (!a.approved_at) {
        a.approved_at = isoNow();
        a.approved_by = by;
        writeOpsApproval(this.root, a);
      }
      try {
        this.msgs.ackByRef({ role: 'user' }, 'ops_approval_id', a.id);
      } catch {
        /* best-effort */
      }
      logEvent(this.root, {
        role: 'user',
        tool: 'ops_approve',
        repo: a.repo,
        ok: true,
        detail: { approval: a.id, target: a.target },
      });
      return a;
    } finally {
      lock.release();
    }
  }

  /** Approve several ops requests in one action; each result is reported. */
  approveOpsMany(
    items: { id: string; hash?: string }[],
    by = 'user',
  ): { id: string; ok: boolean; error?: string }[] {
    const seen = new Set<string>();
    const out: { id: string; ok: boolean; error?: string }[] = [];
    for (const item of items) {
      const id = item.id.trim();
      if (!id) {
        out.push({ id: '', ok: false, error: '空 id' });
        continue;
      }
      if (seen.has(id)) {
        out.push({ id, ok: false, error: '重复 id' });
        continue;
      }
      seen.add(id);
      try {
        this.approveOps(id, by, item.hash);
        out.push({ id, ok: true });
      } catch (e) {
        out.push({ id, ok: false, error: (e as Error).message });
      }
    }
    return out;
  }

  cancelOps(id: string, by = 'user', reason?: string): OpsApproval {
    const initial = resolveOpsApproval(this.root, id);
    if (!initial) throw new Error(`运维审批 ${id} 不存在`);
    const lock = acquireLock(this.root, `ops-${initial.id}`, 60_000);
    if (!lock) throw new Error(`运维审批 ${initial.id} 正在由另一个进程更新`);
    try {
      const a = resolveOpsApproval(this.root, initial.id);
      if (!a) throw new Error(`运维审批 ${initial.id} 不存在`);
      if (a.used_at) throw new Error(`运维审批 ${a.id} 已执行，不能取消`);
      // started_at is written before the command runs. Refuse while the command
      // may still be running; allow cleanup after the timeout plus a grace window
      // so a crashed record does not become permanently stuck.
      if (a.started_at && !a.canceled_at) {
        const started = Date.parse(a.started_at);
        const grace = (a.timeout_ms ?? 600_000) + 300_000;
        if (!Number.isFinite(started) || Date.now() - started < grace) {
          throw new Error(`运维审批 ${a.id} 已开始执行，不能取消`);
        }
      }
      if (!a.canceled_at) {
        a.canceled_at = isoNow();
        a.cancel_reason = reason;
        writeOpsApproval(this.root, a);
      }
      try {
        this.msgs.ackByRef({ role: 'user' }, 'ops_approval_id', a.id);
      } catch {
        /* best-effort */
      }
      logEvent(this.root, {
        role: by as Role,
        tool: 'ops_cancel',
        repo: a.repo,
        ok: true,
        detail: { approval: a.id, reason },
      });
      return a;
    } finally {
      lock.release();
    }
  }

  opsApprovals(): OpsApproval[] {
    return listOpsApprovals(this.root);
  }

  async applyOps(input: { id: string; role: Role; repo?: string }) {
    const initial = resolveOpsApproval(this.root, input.id);
    if (!initial) throw new Error(`运维审批 ${input.id} 不存在`);
    // One execution per approval, even with two sessions polling at once.
    const lock = acquireLock(this.root, `ops-${initial.id}`, 60_000);
    if (!lock) throw new Error(`运维审批 ${initial.id} 正在由另一个进程执行`);
    try {
      return await this.applyOpsLocked({ ...input, id: initial.id });
    } finally {
      lock.release();
    }
  }

  private async applyOpsLocked(input: { id: string; role: Role; repo?: string }): Promise<{
    approval: OpsApproval;
    exitCode: number;
    output: string;
    head: string;
    tree: string;
    dirty: boolean;
    evidenceFile: string;
  }> {
    if (!['todo', 'ops', 'main', 'user'].includes(input.role)) {
      throw new Error(`角色 ${input.role} 不能执行运维操作`);
    }
    const a = resolveOpsApproval(this.root, input.id);
    if (!a) throw new Error(`运维审批 ${input.id} 不存在`);
    if (!opsContentIntact(a)) {
      throw new Error(`运维审批 ${a.id} 的内容在请求后被修改；拒绝执行`);
    }
    if (a.incident_id) {
      const inc = readIncident(this.root, a.incident_id);
      if (!inc || incidentState(inc) !== 'open') {
        throw new Error(`事故 ${a.incident_id} 已结束或不存在；该运维审批不能执行`);
      }
    }
    if (input.repo && input.repo !== a.repo) {
      throw new Error(`运维审批属于 ${a.repo}，不是 ${input.repo}`);
    }
    const state = opsApprovalState(a);
    if (state === 'pending') throw new Error(`运维审批 ${a.id} 尚未由用户批准`);
    if (state === 'used') throw new Error(`运维审批 ${a.id} 已执行`);
    if (state === 'canceled') throw new Error(`运维审批 ${a.id} 已取消`);
    if (state === 'expired') throw new Error(`运维审批 ${a.id} 已过期；请重新 request`);

    const ref = this.repoRef(a.repo);
    // Consume the one-shot approval before the command starts; a crash after
    // this point must not allow a second execution.
    a.started_at = isoNow();
    writeOpsApproval(this.root, a);
    const started = Date.now();
    const result = await runCommand(a.command, ref.abs, a.timeout_ms ?? 600_000);
    const gi = this.gitInfo(ref.abs);
    const tree = workingTreeOid(ref.abs);
    const fullOutput = [
      `$ ${a.command}`,
      `target: ${a.target}`,
      a.artifact ? `artifact: ${a.artifact}` : '',
      `exit: ${result.code}`,
      `head: ${gi.head}`,
      `tree: ${tree}`,
      `dirty: ${gi.dirty}`,
      '',
      '--- stdout ---',
      result.stdout,
      '--- stderr ---',
      result.stderr,
    ]
      .filter((l) => l !== '')
      .join('\n');
    const dir = path.join(runtimeDir(this.root), 'ops');
    ensureDir(dir);
    writeAtomic(path.join(dir, `${a.id}-${Date.now()}.log`), fullOutput);

    const tail = truncate([result.stdout, result.stderr].filter(Boolean).join('\n'), 4000);
    const evidenceFile = withLock(this.root, 'ops-evidence', () =>
      appendOpsEvidence(ref.abs, {
        id: a.id,
        at: isoNow(),
        target: a.target,
        command: a.command,
        artifact: a.artifact,
        rollback: a.rollback,
        incident_id: a.incident_id,
        exit: result.code,
        head: gi.shortHead,
        tree,
        dirty: gi.dirty,
        output: tail,
      }),
    );
    a.used_at = isoNow();
    a.exit_code = result.code;
    a.head = gi.shortHead;
    a.tree = tree;
    // Re-read before the final write: a stale copy must not drop a cancel or
    // another state change that happened while the command was running.
    const final = resolveOpsApproval(this.root, a.id) ?? a;
    final.used_at = a.used_at;
    final.exit_code = a.exit_code;
    final.head = a.head;
    final.tree = a.tree;
    writeOpsApproval(this.root, final);
    logEvent(this.root, {
      role: input.role,
      tool: 'ops_apply',
      repo: a.repo,
      ok: result.code === 0,
      detail: {
        approval: a.id,
        target: a.target,
        incident: a.incident_id,
        exit: result.code,
        ms: Date.now() - started,
      },
    });
    this.notifyEvent({
      from: input.role,
      repo: a.repo,
      to: [{ role: 'main' }, { role: 'user' }],
      kind: 'event',
      subject: `ops ${a.target} exit=${result.code}`,
      body: a.command.split('\n')[0],
      refs: { repo: a.repo, ops_approval_id: a.id, target: a.target },
      key: `ops:apply:${a.id}`,
    });
    return {
      approval: a,
      exitCode: result.code,
      output: tail,
      head: gi.shortHead,
      tree,
      dirty: gi.dirty,
      evidenceFile: path.relative(this.root, evidenceFile),
    };
  }

  /* ----------------------------- doctor ------------------------------ */

  doctor(): DoctorFinding[] {
    const out: DoctorFinding[] = [];
    const push = (f: DoctorFinding) => out.push(f);

    // config
    if (!exists(path.join(this.root, '.workflow/program.yaml'))) {
      push({ level: 'FAIL', code: 'config', message: '缺少 .workflow/program.yaml' });
    }
    const schemaVersion = this.cfg.schema_version ?? 1;
    if (schemaVersion > 1) {
      push({
        level: 'WARN',
        code: 'schema-version',
        message: `program.yaml schema_version=${schemaVersion} 高于当前支持（1）`,
        hint: '升级 mpt-workflow；旧版本不会自动降级配置',
      });
    }
    if (this.cfg.repos.some((r) => r.id === ROOT_REPO_ID)) {
      push({
        level: 'FAIL',
        code: 'reserved-repo',
        message: `repos 不能使用保留 id '${ROOT_REPO_ID}'`,
        hint: `把该仓库改名为其他 id；'${ROOT_REPO_ID}' 专指伞仓文档`,
      });
    }
    const legacyLease = path.join(runtimeDir(this.root), 'role.json');
    if (exists(legacyLease)) {
      push({
        level: 'WARN',
        code: 'legacy-lease',
        message: '存在旧的全局角色文件 runtime/role.json',
        hint: '1.0 起角色按会话存储；可删除该文件，改用 bootstrap 或 WF_ROLE/WF_REPO',
      });
    }

    for (const ref of this.repoRefs()) {
      if (!exists(ref.abs)) {
        push({
          level: 'FAIL',
          code: 'repo-missing',
          repo: ref.id,
          message: `仓库目录不存在: ${ref.abs}`,
        });
        continue;
      }
      const conf = this.repoConfig(ref.id);
      const gi = this.gitInfo(ref.abs);
      if (!gi.available) {
        push({
          level: 'FAIL',
          code: 'git',
          repo: ref.id,
          message: '不是 git 仓库或无法读取 HEAD',
          hint: gi.error,
        });
        continue;
      }
      if (conf.branch && gi.branch && conf.branch !== gi.branch) {
        push({
          level: 'WARN',
          code: 'branch',
          repo: ref.id,
          message: `配置分支 ${conf.branch}，当前 ${gi.branch}`,
        });
      }
      if (gi.dirty) {
        const lock = gi.changed.filter((f) => f.endsWith('Cargo.lock'));
        push({
          level: lock.length ? 'FAIL' : 'WARN',
          code: 'dirty',
          repo: ref.id,
          message: `工作区有未提交改动 ${gi.changed.length + gi.untracked.length} 个`,
          hint: gi.changed.concat(gi.untracked).slice(0, 8).join(', '),
        });
        if (lock.length) {
          push({
            level: 'FAIL',
            code: 'cargo-lock',
            repo: ref.id,
            message: 'Cargo.lock 被修改；依赖版本漂移会破坏跨仓契约',
            hint: 'git diff Cargo.lock 确认后回滚或显式锁定',
          });
        }
      }

      if (!exists(path.join(ref.abs, 'PLAN.md'))) {
        push({ level: 'WARN', code: 'plan', repo: ref.id, message: '缺少 PLAN.md' });
      }
      if (!exists(questionsFile(ref.abs))) {
        push({
          level: 'WARN',
          code: 'questions',
          repo: ref.id,
          message: '缺少 docs/agent-questions.md（CLAUDE.md 要求 agent 写这里）',
          hint: 'mpt-workflow init --adopt 会创建',
        });
      }
      if (exists(path.join(ref.abs, 'rust-toolchain.toml'))) {
        const tc = readText(path.join(ref.abs, 'rust-toolchain.toml'));
        const ch = /channel\s*=\s*"([^"]+)"/.exec(tc)?.[1];
        if (ch?.includes('nightly')) {
          push({ level: 'OK', code: 'toolchain', repo: ref.id, message: `rust-toolchain: ${ch}` });
        }
      }
      if (exists(path.join(ref.abs, 'Cargo.toml')) && !exists(path.join(ref.abs, 'Cargo.lock'))) {
        push({
          level: 'WARN',
          code: 'cargo-lock-missing',
          repo: ref.id,
          message: 'Cargo.toml 存在但没有 Cargo.lock',
        });
      }
      // questions parse health
      const qs = exists(questionsFile(ref.abs))
        ? parseQuestionsFile(questionsFile(ref.abs), ref.id)
        : [];
      const openBlocking = qs.filter((q) => q.blocking && q.status === 'open');
      if (openBlocking.length) {
        push({
          level: 'FAIL',
          code: 'blocking-question',
          repo: ref.id,
          message: `${openBlocking.length} 个阻塞问题未回答: ${openBlocking.map((q) => q.id).join(', ')}`,
        });
      }
      const st = this.repoState(ref.id);
      if (st.milestones.length === 0) {
        push({
          level: 'WARN',
          code: 'milestones',
          repo: ref.id,
          message: '没有 M（PLAN 表未解析到，也没有 TODO）',
        });
      }
      const acceptedDirty = st.milestones.filter((m) => m.status === 'accepted');
      if (acceptedDirty.length && gi.dirty) {
        push({
          level: 'WARN',
          code: 'accepted-uncommitted',
          repo: ref.id,
          message: `${acceptedDirty.map((m) => m.id).join(', ')} 已验收但工作区未提交`,
        });
      }
    }

    for (const inc of listIncidents(this.root)) {
      const state = incidentState(inc);
      if (state === 'open' || state === 'expired') {
        push({
          level: 'WARN',
          code: 'incident',
          message:
            state === 'open'
              ? `事故 ${inc.id} 进行中：${inc.summary}`
              : `事故 ${inc.id} 窗口已过期但尚未关闭`,
          hint: `补全 ${inc.doc_path} 后运行 mpt-workflow incident-close ${inc.id}`,
        });
      }
    }

    for (const a of this.approvals().filter(
      (x) => !x.used_at && !x.canceled_at && !x.superseded_at,
    )) {
      push({
        level: a.approved_at ? 'WARN' : 'OK',
        code: 'approval',
        repo: a.repo,
        message: a.approved_at ? `审批 ${a.id} 已批准但未使用` : `审批 ${a.id} 等待用户批准`,
        hint: a.approved_at ? undefined : `mpt-workflow approve ${a.id}`,
      });
    }

    const runtimeBytes = dirSize(runtimeDir(this.root));
    push(
      runtimeBytes > 100 * 1024 * 1024
        ? {
            level: 'WARN',
            code: 'runtime-size',
            message: `runtime 已占用 ${formatBytes(runtimeBytes)}`,
            hint: 'mpt-workflow gc --apply 清理已处理的旧消息/审批',
          }
        : {
            level: 'OK',
            code: 'runtime-size',
            message: `runtime ${formatBytes(runtimeBytes)}`,
          },
    );

    const stale = staleCliPaths(
      this.root,
      this.repoRefs().map((r) => r.abs),
    );
    if (stale.length) {
      push({
        level: 'WARN',
        code: 'stale-cli',
        message: `配置指向不存在的 CLI: ${stale.join(', ')}`,
        hint: '重新运行 mpt-workflow init --install-hooks，或先 npm run build',
      });
    }

    if (!out.some((f) => f.level === 'FAIL')) {
      push({ level: 'OK', code: 'overall', message: '没有阻断性问题' });
    }
    return out;
  }
}

/* ------------------------------ helpers ------------------------------ */

/** Keep `next` focused for repo-bound roles; blocking items always surface. */
export function nextForRole(next: NextAction[], role: Role, repo?: string | null): NextAction[] {
  if (role !== 'plan' && role !== 'todo' && role !== 'ops') return next;
  return next.filter((n) => {
    if (n.blocking) return true;
    if (n.repo) return n.repo === repo;
    return n.actor === role;
  });
}

/** Map a question's from/to label (PLAN, TODO@repo, system, …) to a Role. */
function nextActor(label: string): Role {
  const [role, repo] = String(label).split('@');
  const actor = actorFromRole(role, repo);
  return actor.role === 'system' ? 'main' : actor.role;
}

/** Exact or file/directory structural overlap between approved and changed paths. */
function overlappingPaths(files: string[], changed: Iterable<string>): string[] {
  const out: string[] = [];
  for (const f of files) {
    for (const c of changed) {
      if (c === f || c.startsWith(`${f}/`) || f.startsWith(`${c}/`)) {
        out.push(f);
        break;
      }
    }
  }
  return out;
}

export const ROOT_COMMIT_ALLOW = [
  'CLAUDE.md',
  'docs/**',
  'milestone/**',
  '.workflow/program.yaml',
  '.workflow/.gitignore',
];

/** Paths that stay refused even if the editable whitelist includes them. */
export const ROOT_COMMIT_DENY = ['.git/**', '.claude/**', '.mcp.json', '.workflow/runtime/**'];

export function isRootCommitAllowed(file: string, allow: string[] = ROOT_COMMIT_ALLOW): boolean {
  if (ROOT_COMMIT_DENY.some((g) => matchGlob(file, g))) return false;
  return allow.some((g) => matchGlob(file, g));
}

/** Validate user-edited whitelist globs. Protected paths stay refused. */
export function validateRootCommitAllow(paths: string[]): string[] {
  const out = [...new Set(paths.map((p) => String(p).trim()).filter(Boolean))];
  const protectedPrefixes = ['.git/', '.claude/', '.workflow/runtime/'];
  for (const g of out) {
    if (g.startsWith('/') || g.includes('\\') || g.split('/').includes('..')) {
      throw new Error(`白名单路径必须是仓库相对 glob，不能包含 .. 或反斜杠: ${g}`);
    }
    if (
      g === '.mcp.json' ||
      protectedPrefixes.some((prefix) => g === prefix.slice(0, -1) || g.startsWith(prefix))
    ) {
      throw new Error(`白名单不能包含受保护路径: ${g}`);
    }
  }
  return out;
}

/**
 * Files the workflow tools themselves maintain. They are excluded from scope
 * checks and from the pre-commit ACL backstop: the TODO status line and the
 * questions board change as a normal part of the workflow.
 */
export function isMachineManagedFile(file: string): boolean {
  return (
    /^TODO-M\d+\.md$/.test(file) ||
    file === 'docs/agent-questions.md' ||
    /^docs\/evidence\/(?:M\d+|OPS)\.jsonl$/.test(file)
  );
}

/** Machine-managed files plus the plan itself (derived-scope checks only). */
export function isWorkflowManaged(file: string): boolean {
  return file === 'PLAN.md' || isMachineManagedFile(file);
}

/**
 * Find absolute CLI paths in generated MCP/hook config that no longer exist.
 * This catches an evicted npx cache, a moved checkout, or a missing build.
 */
function staleCliPaths(root: string, repoDirs: string[]): string[] {
  const targets = ['.mcp.json', '.claude/settings.json', '.git/hooks/pre-commit'];
  const missing = new Set<string>();
  for (const dir of [root, ...repoDirs]) {
    for (const rel of targets) {
      const p = path.join(dir, rel);
      if (!exists(p)) continue;
      const text = readText(p);
      for (const m of text.matchAll(/["']?(\/[^"'\s]+?cli\.js)["']?/g)) {
        if (!exists(m[1])) missing.add(m[1]);
      }
    }
  }
  return [...missing];
}

function filterAllowedScope<
  T extends { violations: { file: string; reason: string }[]; outOfScope: string[] },
>(scope: T, allowPaths?: string[]): T {
  if (!allowPaths?.length) return scope;
  const allowed = (f: string) =>
    allowPaths.some((p) => f === p || matchGlob(f, p.replace(/^\.\//, '')));
  return {
    ...scope,
    violations: scope.violations.filter((v) => !allowed(v.file)),
    outOfScope: scope.outOfScope.filter((f) => !allowed(f)),
  };
}

function assertCommitScope(
  scope: {
    violations: { file: string; reason: string }[];
    outOfScope: string[];
  },
  role: Role,
): void {
  // The TODO file list describes implementation scope. A plan/main commit that
  // adds planning docs is not scope creep, so only enforce it for the implementer.
  const outOfScope = role === 'todo' || role === 'ops' ? scope.outOfScope : [];
  if (!scope.violations.length && !outOfScope.length) return;
  const lines = [
    ...scope.violations.map((v) => `${v.file}: ${v.reason}`),
    ...outOfScope.map((f) => `${f}: 不在当前 TODO 的「影响文件」清单内`),
  ];
  throw new Error(
    'scope 检查未通过，不能提交:\n' +
      lines.map((l) => `- ${l}`).join('\n') +
      '\n把相关文件加入 TODO 的「影响文件」，或撤销这些改动后重新 commit_request。',
  );
}

function runCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // `detached` gives the shell its own process group, so a timeout can kill
    // the whole tree instead of leaving orphaned test/build processes behind.
    const child = spawn('/bin/bash', ['-lc', command], {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const maxBytes = 64 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (code: number, extra = '') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (extra) stderr += extra;
      resolve({ code, stdout, stderr });
    };

    const collect = (chunk: Buffer, into: 'out' | 'err') => {
      if (bytes >= maxBytes) return;
      bytes += chunk.length;
      if (into === 'out') stdout += chunk.toString('utf8');
      else stderr += chunk.toString('utf8');
    };
    child.stdout?.on('data', (chunk: Buffer) => collect(chunk, 'out'));
    child.stderr?.on('data', (chunk: Buffer) => collect(chunk, 'err'));

    timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      // A daemon that escaped the process group can keep the stdio pipes open
      // forever. Stop waiting for them after a short grace period.
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      const hard = setTimeout(() => finish(124, `\n[timeout after ${timeoutMs}ms]`), 1000);
      hard.unref();
    }, timeoutMs);

    child.on('error', (err) => finish(1, `${stderr}${err.message}`));
    child.on('close', (code) =>
      finish(
        timedOut ? 124 : typeof code === 'number' ? code : 1,
        timedOut ? `\n[timeout after ${timeoutMs}ms]` : '',
      ),
    );
  });
}

function appendReview(
  text: string,
  r: {
    at: string;
    action: 'accept' | 'reject';
    by: string;
    note: string;
    head: string;
    dirty: boolean;
    evidence: string;
  },
): string {
  const header = '## 验收记录';
  const line = [
    `- ${r.at} **${r.action === 'accept' ? '通过' : '打回'}** by ${r.by} — head ${r.head}${r.dirty ? ' (dirty)' : ''}`,
    r.evidence ? `  - 依据: ${r.evidence}` : '',
    r.note ? `  - 说明: ${r.note.replace(/\n/g, ' ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const withHeader = /^##\s+验收记录/m.test(text)
    ? text
    : text.replace(/\s*$/, '\n\n') + `${header}\n`;
  return appendToSection(withHeader, /验收记录/, line);
}

export { statusLabel };
