import YAML from 'yaml';
import { configPath } from '../core/config.js';
import { readText } from '../core/fsutil.js';
import type { ProgramConfig } from '../core/types.js';

/**
 * 1.14 turns the TDD flow on for non-ops milestones by default. Only an
 * explicit `orca.tdd: false` disables it; a TODO frontmatter `tdd: false` opts
 * one milestone out (enforced in core, not here).
 *
 * The normalized config still maps an omitted `tdd` to false while the core
 * default is being promoted, so for that transitional value we also look at
 * the raw `program.yaml` to tell "omitted" apart from "explicitly disabled".
 */
export function tddEnabled(cfg: ProgramConfig, root?: string): boolean {
  if (cfg.orca?.enabled === false) return false;
  if (cfg.orca?.tdd === true) return true;
  if (cfg.orca?.tdd === false) return root ? !explicitlyDisabled(root) : true;
  return true;
}

function explicitlyDisabled(root: string): boolean {
  try {
    const parsed = YAML.parse(readText(configPath(root))) as {
      orca?: { tdd?: unknown };
    } | null;
    return parsed?.orca?.tdd === false;
  } catch {
    return false;
  }
}
