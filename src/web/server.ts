import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exists, readText, realPath, within } from '../core/fsutil.js';
import {
  diffStat,
  diffStatStaged,
  diffStatTree,
  diffUnified,
  diffUnifiedStaged,
  diffUnifiedTree,
  recentLog,
  workingTreeHash,
} from '../core/git.js';
import { incidentState } from '../core/incidents.js';
import { markdownRequestState } from '../core/markdown-allow.js';
import { type Actor, actorKey, relayPrompt, sameActor } from '../core/messages.js';
import { opsApprovalState, opsCommandAdvisory, opsConflicts, readOpsJob } from '../core/ops.js';
import { logEvent, readEvents } from '../core/state.js';
import type { Workflow } from '../core/workflow.js';
import { VERSION } from '../version.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Prefer the build output (dist/web/public); fall back to the source tree when
// running through tsx during development.
const PUBLIC_DIR =
  [path.resolve(here, 'public'), path.resolve(here, '..', '..', 'src', 'web', 'public')].find((p) =>
    exists(p),
  ) || path.resolve(here, 'public');

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function dashboardStatus(wf: Workflow) {
  const st = wf.programStatus();
  for (const repo of st.repos) {
    for (const m of repo.milestones) {
      if (m.evidence) m.evidence = m.evidence.map((e) => ({ ...e, outputTail: '' }));
    }
  }
  return { ...st, version: VERSION };
}

function dashboardApprovals(wf: Workflow) {
  return wf
    .approvals()
    .filter((a) => !a.used_at && !a.canceled_at)
    .map((a) => {
      const rest = { ...a } as typeof a & { file_hashes?: unknown };
      delete rest.file_hashes;
      if (a.superseded_at) return rest;
      try {
        const repoAbs = wf.approvalWorktree(a);
        const problem = wf.approvalProblem(a);
        return {
          ...rest,
          stale: Boolean(problem),
          stale_reason: problem,
          // Worktree-only edits are not part of a snapshot approval.
          worktree_changed: workingTreeHash(repoAbs) !== a.tree_hash,
        };
      } catch {
        return { ...rest, stale: true, stale_reason: '无法读取仓库', worktree_changed: true };
      }
    });
}

function dashboardRelay(wf: Workflow) {
  const targets: Actor[] = [{ role: 'main' }];
  for (const r of wf.cfg.repos) {
    if (wf.repoIsOps(r.id)) {
      targets.push({ role: 'ops', repo: r.id });
      continue;
    }
    targets.push({ role: 'plan', repo: r.id });
    targets.push({ role: 'todo', repo: r.id });
    for (const lane of wf.lanes.active(r.id)) {
      targets.push({
        role: lane.actor.startsWith('test@') ? 'test' : 'todo',
        repo: r.id,
        lane: lane.milestone,
      });
    }
  }
  const infoCache = new Map<string, { path: string; branch: string }>();
  const infoFor = (repo?: string, lane?: string): { path: string; branch: string } => {
    const key = `${repo ?? ''}/${lane ?? ''}`;
    const cached = infoCache.get(key);
    if (cached) return cached;
    const laneState = repo && lane ? wf.laneFor(repo, lane) : null;
    const repoPath = laneState ? laneState.worktree_abs : repo ? wf.repoRef(repo).abs : wf.root;
    const gi = wf.gitInfoFor(repoPath);
    const info = { path: repoPath, branch: laneState?.branch || (gi.available ? gi.branch : '') };
    infoCache.set(key, info);
    return info;
  };
  const ACTIONABLE = new Set(['question', 'answer', 'alert', 'approval_request', 'handoff']);
  const out = [];
  for (const target of targets) {
    // Relay cards are exact: lane mail on the lane card, legacy repo-level
    // mail on the repo card. The agent's inbox still sees both.
    const unread = wf.msgs.forActor(target, { unreadOnly: true, exact: true });
    const blocking = wf.msgs.blockingFor(target).filter((m) => sameActor(m.to, target));
    const byId = new Map([...unread, ...blocking].map((m) => [m.id, m]));
    const allMessages = [...byId.values()]
      .filter((m) => m.blocking || ACTIONABLE.has(m.kind))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (allMessages.length === 0) continue;
    const MAX_RELAY_MESSAGES = 100;
    const messages =
      allMessages.length > MAX_RELAY_MESSAGES
        ? allMessages.slice(-MAX_RELAY_MESSAGES)
        : allMessages;
    const info = infoFor(target.repo, target.lane);
    const binding = wf.orcaAgents.get(actorKey(target));
    out.push({
      actor: target,
      repoPath: info.path,
      branch: info.branch,
      mailbox: binding?.dispatch ? `dispatch:${binding.dispatch}` : binding?.mailbox,
      count: allMessages.length,
      truncated: allMessages.length > messages.length,
      blocking: allMessages.filter((m) => m.blocking).length,
      delivered: messages.filter((m) => m.deliveries?.orca?.state === 'delivered').length,
      messages,
      prompt: relayPrompt({
        role: target.role,
        repo: target.repo,
        lane: target.lane,
        repoPath: info.path,
        branch: info.branch || undefined,
        messages,
      }),
    });
  }
  return { targets: out };
}

function dashboardMessages(
  wf: Workflow,
  role: 'main' | 'plan' | 'todo' | 'ops' | 'user',
  repo: string | undefined,
  all: boolean,
  limit: number,
) {
  const target = { role, repo };
  return {
    actor: target,
    unread: wf.msgs.unreadCount(target),
    blocking: wf.msgs.blockingFor(target),
    messages: wf.msgs.forActor(target, {
      includeAcked: all,
      includeCanceled: all,
      limit,
    }),
  };
}

function dashboardOps(wf: Workflow) {
  const approvals = wf.opsApprovals();
  return approvals.map((a) => ({
    ...a,
    state: opsApprovalState(a),
    conflicts: opsConflicts(a, approvals, { includePending: true }),
    advisory: opsCommandAdvisory(a.command),
    job: readOpsJob(wf.root, a.id),
  }));
}

function dashboardMarkdown(wf: Workflow) {
  return {
    whitelist: wf.mainMarkdownAllow(),
    requests: wf.markdownRequests().map((r) => ({
      ...r,
      state: markdownRequestState(r),
    })),
  };
}

function dashboardIncidents(wf: Workflow) {
  return wf.incidents().map((i) => ({ ...i, state: incidentState(i) }));
}

/** Host header without the port, for loopback-only enforcement. */
function hostName(req: http.IncomingMessage): string {
  return (req.headers.host || '').replace(/:\d+$/, '');
}

/**
 * Reject a different loopback port too: another local dev server must not be
 * able to write as the user just because its hostname is 127.0.0.1.
 */
function isCrossOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

function json(res: http.ServerResponse, data: unknown, code = 200) {
  // Compact JSON keeps dashboard payloads ~35% smaller than pretty-printing.
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  });
  res.end(body);
}

async function readJsonObjectBody(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = await readBody(req);
  } catch (e) {
    json(res, { error: `无效的 JSON 请求体：${(e as Error).message}` }, 400);
    return null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    json(res, { error: '请求体必须是 JSON 对象' }, 400);
    return null;
  }
  return body as Record<string, unknown>;
}

function timeboxErrorStatus(e: unknown): number {
  const msg = (e as Error).message || '';
  if (/不存在/.test(msg)) return 404;
  if (/已有待审批|已(?:完成|取消)/.test(msg)) return 409;
  return 400;
}

function jsonTimeboxError(res: http.ServerResponse, e: unknown) {
  return json(res, { error: (e as Error).message }, timeboxErrorStatus(e));
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error('body too large'));
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data) as Record<string, unknown>);
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res: http.ServerResponse, rel: string) {
  const cleaned = rel.replace(/^\/+/, '') || 'index.html';
  const abs = path.resolve(PUBLIC_DIR, cleaned);
  const realAbs = realPath(abs);
  if (
    !within(realPath(PUBLIC_DIR), realAbs) ||
    !exists(realAbs) ||
    fs.statSync(realAbs).isDirectory()
  ) {
    res.writeHead(404).end('not found');
    return;
  }
  const ext = path.extname(realAbs);
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
  };
  res.writeHead(200, {
    'content-type': types[ext] || 'application/octet-stream',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'content-security-policy':
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  fs.createReadStream(realAbs).pipe(res);
}

export interface WebHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

export function startWebServer(wf: Workflow, port: number): Promise<WebHandle> {
  const server = http.createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('bad request');
      return;
    }
    const p = url.pathname;

    // Another agent may have edited program.yaml; refresh before serving.
    const refresh = wf.refreshConfig();
    if (refresh.error && p.startsWith('/api/')) {
      return json(res, { error: `配置不可用：${refresh.error}` }, 500);
    }

    // Loopback-only + same-origin. The server has no authentication, so DNS
    // rebinding, cross-site form posts and other localhost ports must be refused.
    if (!LOCAL_HOSTS.has(hostName(req))) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('forbidden');
      return;
    }
    const site = String(req.headers['sec-fetch-site'] || '');
    if (site && site !== 'same-origin' && site !== 'none') {
      res
        .writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        .end('cross-site request rejected');
      return;
    }
    if (isCrossOrigin(req)) {
      res
        .writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        .end('cross-origin request rejected');
      return;
    }

    try {
      if (p.startsWith('/api/')) {
        if (req.method === 'GET' && p === '/api/status') {
          return json(res, dashboardStatus(wf));
        }
        if (req.method === 'GET' && p === '/api/overview') {
          // One synchronous pass, sharing git status across every section.
          const payload = wf.withGitCache(() => {
            const safe = <T>(fn: () => T, fallback: T): T => {
              try {
                return fn();
              } catch {
                return fallback;
              }
            };
            return {
              status: dashboardStatus(wf),
              approvals: safe(() => dashboardApprovals(wf), []),
              messages: safe(() => dashboardMessages(wf, 'user', undefined, true, 100), {
                actor: { role: 'user', repo: undefined },
                unread: 0,
                blocking: [],
                messages: [],
              }),
              relay: safe(() => dashboardRelay(wf), null),
              doctor: safe(() => wf.doctor(), null),
              events: safe<ReturnType<typeof readEvents> | null>(
                () => readEvents(wf.root, 120),
                null,
              ),
              ops: safe(() => dashboardOps(wf), null),
              markdown: safe(() => dashboardMarkdown(wf), null),
              incidents: safe(() => dashboardIncidents(wf), null),
              agents: safe(() => wf.orcaAgents.list(), []),
              lanes: safe(() => wf.lanes.open(), []),
              timeboxes: safe(() => wf.listTimeboxes({ all: true }), []),
              // 1.14 enables TDD by default; only orca.tdd: false disables it.
              tdd: wf.tddConfigured(),
              version: VERSION,
            };
          });
          return json(res, payload);
        }
        if (req.method === 'GET' && p === '/api/agents') {
          return json(res, wf.orcaAgents.list());
        }
        if (req.method === 'GET' && p === '/api/lanes') {
          return json(res, wf.lanes.open());
        }
        if (req.method === 'GET' && p === '/api/timeboxes') {
          return json(res, wf.listTimeboxes({ all: true }));
        }
        if (req.method === 'POST' && p === '/api/timeboxes/assign') {
          const body = await readJsonObjectBody(req, res);
          if (!body) return;
          try {
            let checkpointsMin: number[] | undefined;
            if (body.checkpoints_min !== undefined) {
              if (!Array.isArray(body.checkpoints_min)) {
                return json(res, { error: 'checkpoints_min 必须是数字数组' }, 400);
              }
              checkpointsMin = (body.checkpoints_min as unknown[]).map((x) => Number(x));
            }
            const v = wf.assignTimebox({
              caller: { role: 'user' },
              to: String(body.to || ''),
              title: String(body.title || ''),
              windowMin: Number(body.window_min),
              checkpointsMin,
              description: typeof body.description === 'string' ? body.description : undefined,
              startAt: typeof body.start_at === 'string' ? body.start_at : undefined,
              onMiss:
                body.on_miss === undefined
                  ? undefined
                  : (body.on_miss as 'push_then_escalate' | 'none'),
            });
            return json(res, v);
          } catch (e) {
            return jsonTimeboxError(res, e);
          }
        }
        if (req.method === 'POST' && p === '/api/timeboxes/push') {
          const body = await readJsonObjectBody(req, res);
          if (!body) return;
          try {
            const v = wf.pushTimebox({
              id: String(body.id || ''),
              caller: { role: 'user' },
              note: typeof body.note === 'string' ? body.note : undefined,
            });
            return json(res, v);
          } catch (e) {
            return jsonTimeboxError(res, e);
          }
        }
        if (req.method === 'POST' && p === '/api/timeboxes/extend') {
          const body = await readJsonObjectBody(req, res);
          if (!body) return;
          try {
            const v = wf.extendTimebox({
              id: String(body.id || ''),
              caller: { role: 'user' },
              minutes: Number(body.minutes),
              reason: typeof body.reason === 'string' ? body.reason : undefined,
            });
            return json(res, v);
          } catch (e) {
            return jsonTimeboxError(res, e);
          }
        }
        if (req.method === 'POST' && p === '/api/timeboxes/approve-extension') {
          const body = await readJsonObjectBody(req, res);
          if (!body) return;
          if (typeof body.approved !== 'boolean') {
            return json(res, { error: 'approved 必须是布尔值' }, 400);
          }
          try {
            const v = wf.approveTimeboxExtension({
              id: String(body.id || ''),
              caller: { role: 'user' },
              approved: body.approved,
              note: typeof body.note === 'string' ? body.note : undefined,
            });
            return json(res, v);
          } catch (e) {
            return jsonTimeboxError(res, e);
          }
        }
        if (req.method === 'POST' && p === '/api/timeboxes/done') {
          const body = await readJsonObjectBody(req, res);
          if (!body) return;
          try {
            const v = wf.doneTimebox({
              id: String(body.id || ''),
              caller: { role: 'user' },
              note: typeof body.note === 'string' ? body.note : undefined,
            });
            return json(res, v);
          } catch (e) {
            return jsonTimeboxError(res, e);
          }
        }
        if (req.method === 'POST' && p === '/api/timeboxes/cancel') {
          const body = await readJsonObjectBody(req, res);
          if (!body) return;
          try {
            const v = wf.cancelTimebox({
              id: String(body.id || ''),
              caller: { role: 'user' },
              reason: typeof body.reason === 'string' ? body.reason : undefined,
            });
            return json(res, v);
          } catch (e) {
            return jsonTimeboxError(res, e);
          }
        }
        if (req.method === 'GET' && p === '/api/questions') {
          return json(res, wf.allQuestions());
        }
        if (req.method === 'GET' && p === '/api/events') {
          const limit = Number(url.searchParams.get('limit') || 200);
          return json(res, readEvents(wf.root, limit));
        }
        if (req.method === 'GET' && p === '/api/approvals') {
          const approvals = wf
            .approvals()
            .filter((a) => !a.used_at && !a.canceled_at)
            .map((a) => {
              try {
                const repoAbs = wf.approvalWorktree(a);
                const problem = wf.approvalProblem(a);
                return {
                  ...a,
                  stale: Boolean(problem),
                  stale_reason: problem,
                  // Worktree-only edits are not part of a snapshot approval.
                  worktree_changed: workingTreeHash(repoAbs) !== a.tree_hash,
                };
              } catch {
                return { ...a, stale: true, stale_reason: '无法读取仓库', worktree_changed: true };
              }
            });
          return json(res, approvals);
        }
        if (req.method === 'GET' && p === '/api/relay') {
          // Read-only: dashboardRelay never promotes or expires messages.
          return json(
            res,
            wf.withGitCache(() => dashboardRelay(wf)),
          );
        }
        if (req.method === 'GET' && p === '/api/messages') {
          const role = (url.searchParams.get('role') || 'user') as
            | 'main'
            | 'plan'
            | 'todo'
            | 'ops'
            | 'user';
          const repo = url.searchParams.get('repo') || undefined;
          const target = { role, repo };
          return json(res, {
            actor: target,
            unread: wf.msgs.unreadCount(target),
            blocking: wf.msgs.blockingFor(target),
            messages: wf.msgs.forActor(target, {
              includeAcked: url.searchParams.get('all') === '1',
              includeCanceled: url.searchParams.get('all') === '1',
              unreadOnly: url.searchParams.get('unread') === '1',
              limit: Number(url.searchParams.get('limit') || 100),
            }),
          });
        }
        if (req.method === 'POST' && /^\/api\/message\/[A-Za-z0-9-]+\/(ack|read|cancel)$/.test(p)) {
          const [, , , id, action] = p.split('/');
          const body = action === 'read' ? {} : await readBody(req);
          const m =
            action === 'ack'
              ? wf.msgs.ack(id, body.note ? String(body.note) : undefined)
              : action === 'cancel'
                ? wf.msgs.cancel(
                    id,
                    { role: 'user' },
                    body.reason ? String(body.reason) : undefined,
                  )
                : wf.msgs.markRead(id);
          if (!m) return json(res, { error: `no such message ${id}` }, 404);
          if (action === 'ack') {
            // Close the Orca question thread just like the MCP ack path.
            try {
              wf.replyDelivery(m);
            } catch {
              /* delivery reply is best-effort */
            }
            logEvent(wf.root, {
              role: 'user',
              tool: 'web_message_ack',
              ok: true,
              detail: { message: id },
            });
          }
          if (action === 'cancel') {
            logEvent(wf.root, {
              role: 'user',
              tool: 'web_message_cancel',
              ok: true,
              detail: { message: id },
            });
          }
          return json(res, m);
        }
        if (req.method === 'GET' && p === '/api/presence') {
          return json(res, wf.msgs.presence());
        }
        if (req.method === 'GET' && p === '/api/diff') {
          const repo = url.searchParams.get('repo') || '';
          if (!repo) return json(res, { error: 'repo required' }, 400);
          const ref = wf.repoRef(repo);
          const approvalId = url.searchParams.get('approval') || '';
          const approval = approvalId ? wf.approvals().find((a) => a.id === approvalId) : undefined;
          if (approval?.staged_tree && approval.repo === repo) {
            const full = diffUnifiedTree(ref.abs, approval.base_head || '', approval.staged_tree);
            return json(res, {
              stat: diffStatTree(ref.abs, approval.base_head || '', approval.staged_tree),
              diff: full,
              truncated: false,
              staged: true,
              log: recentLog(ref.abs, 8),
            });
          }
          const stagedView = url.searchParams.get('staged') === '1';
          const full = stagedView ? diffUnifiedStaged(ref.abs) : diffUnified(ref.abs);
          const limit = 200_000;
          const truncated = full.length > limit;
          return json(res, {
            stat: stagedView ? diffStatStaged(ref.abs) : diffStat(ref.abs),
            diff: truncated ? `${full.slice(0, limit)}\n... [diff 已截断]` : full,
            truncated,
            staged: stagedView,
            log: recentLog(ref.abs, 8),
          });
        }
        if (req.method === 'GET' && p.startsWith('/api/repo/')) {
          const id = decodeURIComponent(p.slice('/api/repo/'.length));
          return json(res, wf.repoState(id));
        }
        if (req.method === 'POST' && /^\/api\/question\/[A-Za-z0-9_-]+\/answer$/.test(p)) {
          const id = p.split('/')[3];
          const body = await readBody(req);
          const q = wf.findQuestion(id);
          if (!q) return json(res, { error: `no such question ${id}` }, 404);
          wf.answerQuestion(
            q,
            String(body.answer ?? ''),
            body.resolution ? String(body.resolution) : undefined,
            { role: 'user' },
          );
          logEvent(wf.root, {
            role: 'user',
            tool: 'web_answer',
            question: id,
            repo: q.repo,
            ok: true,
          });
          return json(res, { ok: true, id });
        }
        if (req.method === 'POST' && /^\/api\/question\/[A-Za-z0-9_-]+\/close$/.test(p)) {
          const id = p.split('/')[3];
          const body = await readBody(req);
          const q = wf.findQuestion(id);
          if (!q) return json(res, { error: `no such question ${id}` }, 404);
          wf.closeQuestion(q, body.resolution ? String(body.resolution) : q.resolution, {
            role: 'user',
          });
          logEvent(wf.root, {
            role: 'user',
            tool: 'web_close',
            question: id,
            repo: q.repo,
            ok: true,
          });
          return json(res, { ok: true, id });
        }
        if (req.method === 'GET' && p === '/api/ops-approvals') {
          return json(
            res,
            wf.opsApprovals().map((a) => ({
              ...a,
              state: opsApprovalState(a),
              conflicts: wf.opsConflictsFor(a, { includePending: true }),
              advisory: opsCommandAdvisory(a.command),
              job: readOpsJob(wf.root, a.id),
            })),
          );
        }
        if (req.method === 'POST' && p === '/api/ops/approve') {
          const body = await readBody(req);
          const opts = {
            confirmParallel: Boolean(body.confirm_parallel),
            parallelReason:
              typeof body.parallel_reason === 'string' ? body.parallel_reason : undefined,
          };
          if (Array.isArray(body.items)) {
            const items = body.items.map((it: unknown) => {
              const o = (it ?? {}) as Record<string, unknown>;
              return { id: String(o.id || ''), hash: o.hash ? String(o.hash) : '' };
            });
            if (items.some((it) => !it.hash)) {
              return json(res, { error: '运维审批缺少内容 hash，请刷新后重新审阅' }, 400);
            }
            const results = wf.approveOpsMany(items, 'user', opts);
            return json(res, { results });
          }
          if (!body.hash) {
            return json(res, { error: '运维审批缺少内容 hash，请刷新后重新审阅' }, 400);
          }
          const a = wf.approveOps(String(body.id), 'user', String(body.hash), opts);
          return json(res, a);
        }
        if (req.method === 'POST' && p === '/api/ops/cancel') {
          const body = await readBody(req);
          const reason = body.reason ? String(body.reason) : undefined;
          const a = wf.cancelOps(String(body.id), 'user', reason);
          return json(res, a);
        }
        if (req.method === 'GET' && p === '/api/incidents') {
          return json(
            res,
            wf.incidents().map((i) => ({ ...i, state: incidentState(i) })),
          );
        }
        if (req.method === 'POST' && p === '/api/incident/abort') {
          const body = await readBody(req);
          const inc = wf.abortIncident(
            String(body.id),
            'user',
            body.reason ? String(body.reason) : undefined,
          );
          logEvent(wf.root, {
            role: 'user',
            tool: 'web_incident_abort',
            ok: true,
            detail: { incident: inc.id },
          });
          return json(res, inc);
        }
        if (req.method === 'GET' && p === '/api/markdown-approvals') {
          return json(res, {
            whitelist: wf.mainMarkdownAllow(),
            requests: wf.markdownRequests().map((r) => ({
              ...r,
              state: markdownRequestState(r),
            })),
          });
        }
        if (req.method === 'POST' && p === '/api/markdown/approve') {
          const body = await readBody(req);
          const r = wf.approveMarkdown(String(body.id), 'user');
          return json(res, r);
        }
        if (req.method === 'POST' && p === '/api/markdown/cancel') {
          const body = await readBody(req);
          const reason = body.reason ? String(body.reason) : undefined;
          const r = wf.cancelMarkdown(String(body.id), 'user', reason);
          return json(res, r);
        }
        if (req.method === 'POST' && p === '/api/approve') {
          const body = await readBody(req);
          if (Array.isArray(body.ids)) {
            const results = wf.approveMany(body.ids.map(String), 'user');
            return json(res, { results });
          }
          const a = wf.approve(String(body.id));
          return json(res, a);
        }
        if (req.method === 'POST' && p === '/api/approvals/cleanup') {
          const results = wf.cleanupStaleApprovals('user');
          logEvent(wf.root, {
            role: 'user',
            tool: 'approval_cleanup',
            ok: true,
            detail: { count: results.length, ids: results.map((r) => r.id) },
          });
          return json(res, { results });
        }
        if (req.method === 'GET' && p === '/api/doctor') {
          return json(res, wf.doctor());
        }
        if (req.method === 'GET' && p === '/api/files') {
          const repo = url.searchParams.get('repo') || '';
          const rel = url.searchParams.get('path') || '';
          if (!repo || !rel) return json(res, { error: 'repo and path required' }, 400);
          const ref = wf.repoRef(repo);
          const abs = path.resolve(ref.abs, rel);
          const realAbs = realPath(abs);
          const realRepo = realPath(ref.abs);
          if (!within(realRepo, realAbs)) return json(res, { error: 'outside repo' }, 403);
          const st = fs.statSync(realAbs);
          if (st.nlink > 1) {
            return json(res, { error: 'hardlinked file is not readable via the dashboard' }, 403);
          }
          if (st.size > 1024 * 1024) {
            return json(res, { error: 'file is too large for the dashboard' }, 413);
          }
          const relPosix = path.relative(realRepo, realAbs).split(path.sep).join('/');
          const allowed =
            relPosix === 'PLAN.md' ||
            /^TODO-M\d+\.md$/.test(relPosix) ||
            relPosix.startsWith('docs/') ||
            /^MS-[^/]+\//.test(relPosix);
          if (!allowed) return json(res, { error: 'path not readable via the dashboard' }, 403);
          return json(res, { path: relPosix, content: readText(abs) });
        }
        return json(res, { error: 'not found' }, 404);
      }

      if (req.method === 'GET') return serveStatic(res, p);
      return json(res, { error: 'not found' }, 404);
    } catch (e) {
      return json(res, { error: (e as Error).message }, 500);
    }
  });

  // While the dashboard is open, tick timeboxes so reminders fire without a
  // separate daemon; headless deployments can run `mpt-workflow timebox-tick`.
  const tickTimer = setInterval(() => {
    try {
      wf.tickTimeboxes();
    } catch {
      /* tick failures must not crash the dashboard */
    }
  }, 2_000);
  tickTimer.unref?.();
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actual = (server.address() as AddressInfo).port;
      const url = `http://127.0.0.1:${actual}`;
      console.log(`workflow 看板: ${url}`);
      console.log(`程序: ${wf.cfg.program}  根目录: ${wf.root}`);
      resolve({
        port: actual,
        url,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(tickTimer);
            server.close(() => done());
          }),
      });
    });
  });
}
