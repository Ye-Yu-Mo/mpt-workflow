import type { OrcaWorkerApi } from 'orca/worker';

export const DEFAULT_COMMAND = 'mpt-workflow';
export const DEFAULT_REFRESH_SECONDS = 15;

export function clampSeconds(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_REFRESH_SECONDS;
  return Math.min(60, Math.max(2, Math.round(n)));
}

export async function focusedWorkspacePath(orca: OrcaWorkerApi): Promise<string | null> {
  const ctx = await orca.host.call('workspace.readContext');
  if (!ctx) return null;
  const list = await orca.host.call('workspace.list');
  const workspaces = list.workspaces ?? [];
  let ws = ctx.workspaceId ? workspaces.find((w) => w.id === ctx.workspaceId) : undefined;
  if (!ws && ctx.displayName) {
    ws = workspaces.find(
      (w) => w.name === ctx.displayName && (!ctx.branch || w.branch === ctx.branch),
    );
  }
  if (!ws && workspaces.length === 1) ws = workspaces[0];
  return ws ? ws.path : null;
}

export async function cliCommand(orca: OrcaWorkerApi): Promise<string> {
  const configured = await orca.settings.get('command');
  return typeof configured === 'string' && configured.trim() ? configured.trim() : DEFAULT_COMMAND;
}

export async function refreshSeconds(orca: OrcaWorkerApi): Promise<number> {
  try {
    return clampSeconds(await orca.settings.get('refreshSeconds'));
  } catch {
    return DEFAULT_REFRESH_SECONDS;
  }
}
