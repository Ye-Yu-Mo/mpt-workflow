import type { OrcaWorkerApi } from 'orca/worker';
import { runCliJson, runCliText } from './cli';
import { cliCommand, focusedWorkspacePath, refreshSeconds } from './context';
import { fetchDashboard } from './dashboard';
import type { ActionResult, DashboardSnapshot } from './protocol';
import { discoverRoot, readLaneFocus } from './root';
import {
  buildStatusView,
  errorStatusView,
  hiddenStatusView,
  type InboxJson,
  type StatusJson,
  type StatusView,
} from './status';

const ITEM_ID = 'status';

let active = false;
let timer: ReturnType<typeof setInterval> | null = null;
let inflight: Promise<StatusView> | null = null;
let disposables: { dispose(): void }[] = [];
let lastLoggedError = '';

async function doRefresh(orca: OrcaWorkerApi): Promise<StatusView> {
  const workspacePath = await focusedWorkspacePath(orca);
  if (!workspacePath) return hiddenStatusView();
  const discovered = discoverRoot(workspacePath);
  if (!discovered.root) {
    if (discovered.error) return errorStatusView(discovered.error);
    return hiddenStatusView();
  }
  const root = discovered.root;
  const command = await cliCommand(orca);
  const [status, inbox] = await Promise.all([
    runCliJson<StatusJson>(command, ['status', '--root', root, '--json']),
    runCliJson<InboxJson>(command, [
      'inbox',
      '--root',
      root,
      '--unread',
      '--role',
      'user',
      '--json',
    ]).catch(() => null),
  ]);
  return buildStatusView({
    status,
    inbox,
    focusPath: workspacePath,
    lane: readLaneFocus(workspacePath),
  });
}

function logError(orca: OrcaWorkerApi, message: string): void {
  if (message === lastLoggedError) return;
  lastLoggedError = message;
  orca.log(`mpt-workflow: ${message}`);
}

function jsonSafe<T>(value: T): T {
  // Orca requires panel answers to be pure JSON: strip undefined fields.
  return JSON.parse(JSON.stringify(value)) as T;
}

async function resolvePanelContext(
  orca: OrcaWorkerApi,
): Promise<{ root: string; command: string } | { error: string }> {
  const workspacePath = await focusedWorkspacePath(orca);
  if (!workspacePath) return { error: '当前工作区不是 mpt-workflow 根目录' };
  const discovered = discoverRoot(workspacePath);
  if (!discovered.root) {
    return { error: discovered.error ?? '当前工作区不是 mpt-workflow 根目录' };
  }
  return { root: discovered.root, command: await cliCommand(orca) };
}

async function loadSnapshot(root: string, command: string): Promise<DashboardSnapshot> {
  try {
    const data = await fetchDashboard(root, command);
    return jsonSafe({ ok: true as const, ...data });
  } catch (e) {
    return { ok: false, error: (e as Error).message || String(e) };
  }
}

async function runPanelAction(
  orca: OrcaWorkerApi,
  argsOf: (ctx: { root: string }) => string[],
): Promise<ActionResult> {
  const ctx = await resolvePanelContext(orca);
  if ('error' in ctx) return { ok: false, message: ctx.error };
  try {
    const stdout = await runCliText(ctx.command, argsOf(ctx));
    const message =
      stdout
        .split('\n')
        .map((line) => line.trim())
        .find(Boolean) ?? '操作成功';
    return jsonSafe({
      ok: true,
      message,
      snapshot: await loadSnapshot(ctx.root, ctx.command),
    });
  } catch (e) {
    const message = (e as Error).message || String(e);
    logError(orca, message);
    return jsonSafe({
      ok: false,
      message,
      snapshot: await loadSnapshot(ctx.root, ctx.command),
    });
  }
}

function optionalFlag(name: string, value: unknown): string[] {
  return typeof value === 'string' && value.trim() ? [name, value.trim()] : [];
}

export default function activate(orca: OrcaWorkerApi): void {
  active = true;
  lastLoggedError = '';
  for (const d of disposables) d.dispose();
  disposables = [];
  if (timer) clearInterval(timer);
  timer = null;

  const refresh = (): Promise<StatusView> => {
    if (inflight) return inflight;
    inflight = doRefresh(orca)
      .catch((e) => {
        const message = (e as Error).message || String(e);
        logError(orca, message);
        return errorStatusView(message);
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  const push = async (): Promise<StatusView> => {
    const view = await refresh();
    if (!active) return view;
    try {
      await orca.host.call('statusBar.update', {
        id: ITEM_ID,
        text: view.text,
        tone: view.tone,
        tooltip: view.tooltip,
        visible: view.visible,
      });
    } catch (e) {
      logError(orca, `statusBar.update 失败: ${(e as Error).message}`);
    }
    return view;
  };

  const arm = async (): Promise<void> => {
    if (timer) clearInterval(timer);
    timer = null;
    const seconds = await refreshSeconds(orca);
    if (!active) return;
    timer = setInterval(() => {
      void push();
    }, seconds * 1000);
    await push();
  };

  disposables.push(
    orca.commands.register('refresh', async () => {
      const view = await push();
      return view.visible ? view.text : '当前工作区不是 mpt-workflow 根目录';
    }),
  );
  disposables.push(
    orca.panels.handle('dashboard.get', async (): Promise<DashboardSnapshot> => {
      const ctx = await resolvePanelContext(orca);
      if ('error' in ctx) return { ok: false, error: ctx.error };
      return loadSnapshot(ctx.root, ctx.command);
    }),
  );
  disposables.push(
    orca.panels.handle('approval.approve', ({ id }) =>
      runPanelAction(orca, ({ root }) => ['approve', id, '--root', root]),
    ),
  );
  disposables.push(
    orca.panels.handle('approval.cancel', ({ id, reason }) =>
      runPanelAction(orca, ({ root }) => [
        'cancel',
        id,
        '--root',
        root,
        ...optionalFlag('--reason', reason),
      ]),
    ),
  );
  disposables.push(
    orca.panels.handle('question.answer', ({ id, answer, resolution }) =>
      runPanelAction(orca, ({ root }) => [
        'answer',
        id,
        '--answer',
        answer,
        ...optionalFlag('--resolution', resolution),
        '--root',
        root,
      ]),
    ),
  );
  disposables.push(
    orca.panels.handle('message.read', ({ id }) =>
      runPanelAction(orca, ({ root }) => ['read', id, '--root', root]),
    ),
  );
  disposables.push(
    orca.panels.handle('message.ack', ({ id, note }) =>
      runPanelAction(orca, ({ root }) => [
        'ack',
        id,
        '--root',
        root,
        ...optionalFlag('--note', note),
      ]),
    ),
  );
  disposables.push(
    orca.panels.handle('timebox.done', ({ id, note }) =>
      runPanelAction(orca, ({ root }) => [
        'timebox-done',
        id,
        '--root',
        root,
        ...optionalFlag('--note', note),
      ]),
    ),
  );
  disposables.push(
    orca.panels.handle('timebox.extend', ({ id, minutes, reason }) => {
      if (!Number.isFinite(minutes) || minutes <= 0) {
        return Promise.resolve({ ok: false, message: '分钟数必须是正数' });
      }
      return runPanelAction(orca, ({ root }) => [
        'timebox-extend',
        id,
        '--minutes',
        String(Math.round(minutes)),
        '--root',
        root,
        ...optionalFlag('--reason', reason),
      ]);
    }),
  );
  disposables.push(
    orca.panels.handle('timebox.approve-extension', ({ id, approved, note }) =>
      runPanelAction(orca, ({ root }) => [
        'timebox-approve-extension',
        id,
        approved ? '--approve' : '--deny',
        '--root',
        root,
        ...optionalFlag('--note', note),
      ]),
    ),
  );
  disposables.push(
    orca.events.on('workspace.changed', () => {
      void push();
    }),
  );
  disposables.push(
    orca.settings.onDidChange(() => {
      void arm();
    }),
  );
  void arm();
}

export async function deactivate(): Promise<void> {
  active = false;
  if (timer) clearInterval(timer);
  timer = null;
  for (const d of disposables) d.dispose();
  disposables = [];
}
