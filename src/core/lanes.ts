import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runtimeDir } from './config.js';
import { ensureDir, exists, isoNow, readText, realPath, within, writeAtomic } from './fsutil.js';
import { globsMayOverlap } from './glob.js';
import { withLock } from './state.js';
import type { LanePhase, LaneState } from './types.js';

const LANE_ID_RE = /^[A-Za-z0-9._-]+$/;
const OPEN_STATES: LanePhase[] = [
  'preparing',
  'active',
  'review',
  'accepted',
  'committed',
  'merged',
  'stopping',
  'stopped',
  'failed',
];
const LIVE_STATES: LanePhase[] = [
  'preparing',
  'active',
  'review',
  'accepted',
  'committed',
  'stopping',
];

export function lanesDir(root: string): string {
  return path.join(runtimeDir(root), 'lanes');
}

export function laneActorKey(repo: string, milestone: string): string {
  return `todo@${repo}/${milestone}`;
}

export function newLaneId(repo: string, milestone: string): string {
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${repo}-${milestone}-${suffix}`.replace(/[^A-Za-z0-9._-]/g, '-');
}

export function isOpenLane(lane: LaneState): boolean {
  return OPEN_STATES.includes(lane.state);
}

export function isLiveLane(lane: LaneState): boolean {
  return LIVE_STATES.includes(lane.state);
}

/** Conservative impact-file overlap between two TODO file lists. */
export function impactOverlap(a: string[], b: string[]): string[] {
  const out: string[] = [];
  for (const x of a) {
    for (const y of b) {
      if (globsMayOverlap(x, y)) out.push(x === y ? x : `${x} ~ ${y}`);
    }
  }
  return out;
}

export class LaneStore {
  root: string;
  dir: string;

  constructor(root: string) {
    this.root = root;
    this.dir = lanesDir(root);
    ensureDir(this.dir);
  }

  private file(id: string): string | null {
    if (!LANE_ID_RE.test(id)) return null;
    return path.join(this.dir, `${id}.json`);
  }

  list(): LaneState[] {
    if (!exists(this.dir)) return [];
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const out: LaneState[] = [];
    for (const n of names) {
      try {
        const lane = JSON.parse(readText(path.join(this.dir, n))) as LaneState;
        if (lane && typeof lane.lane_id === 'string') out.push(lane);
      } catch {
        /* skip corrupt lane records */
      }
    }
    return out.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  get(id: string): LaneState | null {
    const p = this.file(id);
    if (!p || !exists(p)) return null;
    try {
      return JSON.parse(readText(p)) as LaneState;
    } catch {
      return null;
    }
  }

  save(lane: LaneState): LaneState {
    const p = this.file(lane.lane_id);
    if (!p) throw new Error(`非法 lane id: ${lane.lane_id}`);
    const record: LaneState = {
      ...lane,
      updated_at: isoNow(),
      created_at: lane.created_at || isoNow(),
    };
    ensureDir(this.dir);
    writeAtomic(p, JSON.stringify(record, null, 2) + '\n');
    return record;
  }

  update(id: string, patch: Partial<LaneState>): LaneState | null {
    const lane = this.get(id);
    if (!lane) return null;
    return this.save({ ...lane, ...patch });
  }

  remove(id: string): void {
    const p = this.file(id);
    if (p && exists(p)) fs.rmSync(p, { force: true });
  }

  /** Open lanes (anything not released/failed). */
  open(repo?: string): LaneState[] {
    return this.list().filter((l) => isOpenLane(l) && (repo === undefined || l.repo === repo));
  }

  active(repo?: string): LaneState[] {
    return this.list().filter((l) => isLiveLane(l) && (repo === undefined || l.repo === repo));
  }

  forMilestone(repo: string, milestone: string): LaneState | null {
    const matches = this.open(repo).filter((l) => l.milestone === milestone);
    if (!matches.length) return null;
    return matches[matches.length - 1] || null;
  }

  forPath(absPath: string): LaneState | null {
    const real = realPath(absPath);
    const matches = this.open().filter((l) => {
      // A failed/prepare lane may have no worktree yet; '' would resolve to
      // the process cwd and hijack every path.
      if (!l.worktree_abs || !exists(l.worktree_abs)) return false;
      try {
        return within(realPath(l.worktree_abs), real);
      } catch {
        return false;
      }
    });
    matches.sort((a, b) => b.worktree_abs.length - a.worktree_abs.length);
    return matches[0] || null;
  }

  forDispatch(dispatch: string): LaneState | null {
    return this.open().find((l) => l.dispatch_id === dispatch) || null;
  }

  /** Create a lane, refusing a second open lane for the same milestone. */
  create(lane: Omit<LaneState, 'created_at' | 'updated_at'>): LaneState {
    return withLock(this.root, `lane-${lane.repo}-${lane.milestone}`, () => {
      const existing = this.forMilestone(lane.repo, lane.milestone);
      if (existing) {
        throw new Error(
          `仓库 ${lane.repo} 的 ${lane.milestone} 已有 lane ${existing.lane_id}（${existing.state}）；先停止并释放或复用它`,
        );
      }
      return this.save({
        ...lane,
        created_at: isoNow(),
        updated_at: isoNow(),
      });
    });
  }

  markMerged(id: string, sha: string): LaneState | null {
    return this.update(id, { state: 'merged', merged_sha: sha });
  }

  markReleased(id: string): LaneState | null {
    return this.update(id, { state: 'released' });
  }

  markFailed(id: string, error: string): LaneState | null {
    return this.update(id, { state: 'failed', error });
  }
}
