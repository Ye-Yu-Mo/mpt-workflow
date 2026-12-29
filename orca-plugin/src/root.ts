import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT_POINTER = '.mpt-root';
const LANE_POINTER = '.mpt-lane.json';
const CONFIG_REL = path.join('.workflow', 'program.yaml');

export interface RootDiscovery {
  root: string | null;
  error?: string;
}

export interface LaneFocus {
  repo: string;
  milestone: string;
  laneId: string;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Mirror of mpt-workflow's findRootDetailed: WF_ROOT wins, then a `.mpt-root`
 * pointer, then the nearest `.workflow/program.yaml` walking upward. A broken
 * pointer is an error, not a silent fallback to a local workspace.
 */
export function discoverRoot(start: string, envRoot = process.env.WF_ROOT): RootDiscovery {
  const env = envRoot?.trim();
  if (env) {
    const abs = path.resolve(env);
    if (isFile(path.join(abs, CONFIG_REL))) return { root: abs };
    return { root: null, error: `WF_ROOT 指向的目录没有 .workflow/program.yaml: ${abs}` };
  }
  let cur = path.resolve(start);
  for (;;) {
    const pointer = path.join(cur, ROOT_POINTER);
    if (existsSync(pointer)) {
      let raw: string;
      try {
        raw = readFileSync(pointer, 'utf8').trim();
      } catch (e) {
        return { root: null, error: `无法读取 ${ROOT_POINTER}: ${(e as Error).message}` };
      }
      if (!raw) return { root: null, error: `${ROOT_POINTER} 为空` };
      let target = raw;
      try {
        const parsed = JSON.parse(raw) as { root?: unknown };
        if (parsed && typeof parsed === 'object' && typeof parsed.root === 'string') {
          target = parsed.root.trim();
        }
      } catch {
        /* a plain path is allowed */
      }
      if (!target) return { root: null, error: `${ROOT_POINTER} 缺少 root` };
      const abs = path.resolve(cur, target);
      if (!isFile(path.join(abs, CONFIG_REL))) {
        return {
          root: null,
          error: `${ROOT_POINTER} 指向的目录没有 .workflow/program.yaml: ${abs}`,
        };
      }
      return { root: abs };
    }
    if (isFile(path.join(cur, CONFIG_REL))) return { root: cur };
    const parent = path.dirname(cur);
    if (parent === cur) return { root: null };
    cur = parent;
  }
}

/** Read `.mpt-lane.json` when the focused workspace is a lane worktree. */
export function readLaneFocus(dir: string): LaneFocus | null {
  const p = path.join(dir, LANE_POINTER);
  if (!existsSync(p)) return null;
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as {
      repo?: unknown;
      milestone?: unknown;
      lane_id?: unknown;
    };
    if (typeof raw.repo !== 'string' || typeof raw.milestone !== 'string') return null;
    return {
      repo: raw.repo,
      milestone: raw.milestone,
      laneId: typeof raw.lane_id === 'string' ? raw.lane_id : '',
    };
  } catch {
    return null;
  }
}
