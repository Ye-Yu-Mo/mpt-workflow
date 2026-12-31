import path from 'node:path';
import { type DocLayout, docPaths } from './doc-layout.js';
import { realPath, relTo, within } from './fsutil.js';
import { matchGlob } from './glob.js';
import { isMarkdownPath } from './markdown-allow.js';
import type { Role } from './types.js';

export interface AclRule {
  /** `repo` = relative to a repo root; `root` = relative to the umbrella root. */
  base: 'repo' | 'root';
  glob: string;
}

export interface RoleAcl {
  allow: AclRule[];
  deny: AclRule[];
  /** May write into repos other than the bound one (docs authority). */
  crossRepo?: boolean;
}

export const ACL: Record<Role, RoleAcl> = {
  user: {
    allow: [
      { base: 'root', glob: '**' },
      { base: 'repo', glob: '**' },
    ],
    deny: [],
    crossRepo: true,
  },

  main: {
    // Main is the user's trusted coordinator: it has the same filesystem
    // access as `user`. Ops safety is enforced separately in the Bash/evidence
    // guards (remote mutations still go through ops_request -> ops_apply).
    crossRepo: true,
    allow: [
      { base: 'root', glob: '**' },
      { base: 'repo', glob: '**' },
    ],
    deny: [],
  },

  plan: {
    allow: [
      { base: 'repo', glob: 'PLAN.md' },
      { base: 'repo', glob: 'TODO-*.md' },
      { base: 'repo', glob: 'docs/**' },
      { base: 'repo', glob: 'MS-*/**' },
    ],
    deny: [
      { base: 'repo', glob: 'src/**' },
      { base: 'repo', glob: 'tests/**' },
      { base: 'repo', glob: 'Cargo.toml' },
      { base: 'repo', glob: 'Cargo.lock' },
      { base: 'repo', glob: 'rust-toolchain.toml' },
      { base: 'repo', glob: 'config/**' },
      { base: 'root', glob: '**' },
      { base: 'repo', glob: '.claude/**' },
      { base: 'repo', glob: '.mcp.json' },
      { base: 'repo', glob: '.mpt-root' },
      { base: 'repo', glob: '.mpt-lane.json' },
      { base: 'repo', glob: '.git/**' },
      { base: 'repo', glob: '.workflow/**' },
      { base: 'repo', glob: 'docs/agent-questions.md' },
      { base: 'repo', glob: 'docs/evidence/**' },
    ],
  },

  ops: {
    // A dedicated ops agent plans and executes inside its own ops repo; it
    // cannot accept its own work (accept/reject stays plan/main).
    allow: [{ base: 'repo', glob: '**' }],
    deny: [
      { base: 'root', glob: '**' },
      { base: 'repo', glob: '.claude/**' },
      { base: 'repo', glob: '.mcp.json' },
      { base: 'repo', glob: '.mpt-root' },
      { base: 'repo', glob: '.mpt-lane.json' },
      { base: 'repo', glob: '.git/**' },
      { base: 'repo', glob: '.workflow/**' },
      { base: 'repo', glob: 'docs/agent-questions.md' },
      { base: 'repo', glob: 'docs/evidence/**' },
    ],
  },

  test: {
    // The test agent owns tests and acceptance evidence, not production source.
    // Any path that is not a test pattern falls through to deny.
    allow: [
      { base: 'repo', glob: 'tests/**' },
      { base: 'repo', glob: 'test/**' },
      { base: 'repo', glob: 'spec/**' },
      { base: 'repo', glob: '__tests__/**' },
      { base: 'repo', glob: 'e2e/**' },
      { base: 'repo', glob: 'integration/**' },
      { base: 'repo', glob: 'testdata/**' },
      { base: 'repo', glob: 'fixtures/**' },
      { base: 'repo', glob: 'benches/**' },
      { base: 'repo', glob: '**/*.test.*' },
      { base: 'repo', glob: '**/*.spec.*' },
      { base: 'repo', glob: '**/*_test.*' },
      { base: 'repo', glob: '**/test_*.py' },
      { base: 'repo', glob: 'docs/test-reports/**' },
      // The test worker records the red-phase handoff; nothing else under docs.
      { base: 'repo', glob: 'docs/milestones/**/handoff.md' },
    ],
    deny: [
      { base: 'root', glob: '**' },
      { base: 'repo', glob: 'PLAN.md' },
      { base: 'repo', glob: 'TODO-*.md' },
      // High-level documents are owned by plan/main.
      { base: 'repo', glob: 'docs/decisions/**' },
      { base: 'repo', glob: 'docs/proposals/**' },
      { base: 'repo', glob: 'docs/architecture.md' },
      { base: 'repo', glob: 'docs/contracts/**' },
      { base: 'repo', glob: '.claude/**' },
      { base: 'repo', glob: '.mcp.json' },
      { base: 'repo', glob: '.mpt-root' },
      { base: 'repo', glob: '.mpt-lane.json' },
      { base: 'repo', glob: '.git/**' },
      { base: 'repo', glob: '.workflow/**' },
      { base: 'repo', glob: 'docs/agent-questions.md' },
      { base: 'repo', glob: 'docs/evidence/**' },
      { base: 'repo', glob: 'docs/milestones/**/handoff.md' },
    ],
  },

  todo: {
    allow: [{ base: 'repo', glob: '**' }],
    deny: [
      { base: 'repo', glob: 'PLAN.md' },
      { base: 'repo', glob: 'TODO-*.md' },
      // High-level documents are owned by plan/main; deny wins over `**`.
      { base: 'repo', glob: 'docs/decisions/**' },
      { base: 'repo', glob: 'docs/proposals/**' },
      { base: 'repo', glob: 'docs/architecture.md' },
      { base: 'repo', glob: 'docs/contracts/**' },
      { base: 'root', glob: '**' },
      { base: 'repo', glob: '.claude/**' },
      { base: 'repo', glob: '.mcp.json' },
      { base: 'repo', glob: '.mpt-root' },
      { base: 'repo', glob: '.mpt-lane.json' },
      { base: 'repo', glob: '.git/**' },
      { base: 'repo', glob: '.workflow/**' },
      { base: 'repo', glob: 'docs/agent-questions.md' },
      { base: 'repo', glob: 'docs/evidence/**' },
      { base: 'repo', glob: 'docs/milestones/**/handoff.md' },
    ],
  },
};

export interface AclDecision {
  allowed: boolean;
  reason: string;
  role: Role;
  path: string;
  scope: 'repo' | 'root' | 'outside';
  normalized: string;
  /** Repo the path belongs to, when it lives inside one. */
  ownerRepo?: string;
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/**
 * Resolve a path to (scope, normalized form). Paths inside any configured repo
 * are normalized relative to that repo, so ACL globs are repo-relative for all
 * repos — not just the bound one.
 */
export function resolveScope(
  absPath: string,
  root: string,
  repoId: string,
  repoAbs: string,
  allRepos: { id: string; abs: string }[],
): { scope: AclDecision['scope']; normalized: string; ownerRepo?: string } {
  const real = realPath(absPath);
  const realRepo = realPath(repoAbs);
  const realRoot = realPath(root);
  // The umbrella root is not a component repo even when it is passed as the
  // bound repo (main sessions use repoId ''/`root`).
  if (realRepo !== realRoot && within(realRepo, real)) {
    return { scope: 'repo', normalized: relTo(realRepo, real), ownerRepo: repoId };
  }
  for (const r of allRepos) {
    if (r.id !== repoId && within(realPath(r.abs), real)) {
      return { scope: 'repo', normalized: relTo(realPath(r.abs), real), ownerRepo: r.id };
    }
  }
  if (within(realRoot, real)) {
    return { scope: 'root', normalized: relTo(realRoot, real) };
  }
  return { scope: 'outside', normalized: toPosix(real) };
}

export interface AclOptions {
  /** Map docs-layout PLAN/TODO/questions paths onto the frozen flat rules. */
  docLayout?: DocLayout;
  /** Domain main scope: only these repos are writable (main role only). */
  mainRepos?: string[];
  /** Writable bot home directory for a domain main (absolute path). */
  botHome?: string;
}

export function checkAcl(
  role: Role,
  absPath: string,
  root: string,
  repoId: string,
  repoAbs: string,
  allRepos: { id: string; abs: string }[] = [],
  mainMarkdownAllow: string[] = [],
  opts: AclOptions = {},
): AclDecision {
  const acl = ACL[role];
  const { scope, normalized, ownerRepo } = resolveScope(absPath, root, repoId, repoAbs, allRepos);

  const base = { role, path: absPath, scope, normalized, ownerRepo };

  // Domain main (`main@<domain>`): scoped to its repos plus its own bot home.
  if (role === 'main' && opts.mainRepos !== undefined) {
    if (opts.botHome) {
      try {
        if (within(realPath(opts.botHome), realPath(absPath))) {
          return { ...base, allowed: true, reason: '允许域 main 写自己的 bot home' };
        }
      } catch {
        /* fall through to normal scope checks */
      }
    }
    if (scope === 'outside') {
      return { ...base, allowed: false, reason: `路径不在工作区或 bot home 内：${absPath}` };
    }
    if (scope === 'root') {
      return { ...base, allowed: false, reason: `域 main 不能写伞仓根目录文件：${normalized}` };
    }
    const owner = ownerRepo ?? repoId;
    if (owner && opts.mainRepos.includes(owner)) {
      return { ...base, allowed: true, reason: `允许域 main 写本域仓 ${owner}/${normalized}` };
    }
    return {
      ...base,
      allowed: false,
      reason: `域 main 只能写本域仓库（${opts.mainRepos.join(', ') || '无'}），不能写 ${owner || '?'}/${normalized}`,
    };
  }

  if (scope === 'outside') {
    return { ...base, allowed: false, reason: `路径不在工作区内：${absPath}` };
  }

  if (ownerRepo && ownerRepo !== repoId && !acl.crossRepo) {
    return {
      ...base,
      allowed: false,
      reason: `角色 ${role} 绑定在 ${repoId}，不能写 ${ownerRepo} 的文件（${normalized}）`,
    };
  }

  // Filesystems on macOS/Windows are case-insensitive. Fold both sides so
  // `.Claude/settings.json` cannot slip past the `.claude/**` deny rule.
  // In the docs layout, PLAN/TODO/questions map onto their frozen flat names
  // so the rule table does not need a second copy.
  const canonical = docPaths(opts.docLayout ?? 'flat').canonicalRel(normalized);
  // `docs/questions/**` is mpt-reserved in every layout; a half-migrated repo
  // must not let an agent hand-edit the per-question files.
  const guarded = canonical.toLowerCase().startsWith('docs/questions/')
    ? 'docs/agent-questions.md'
    : canonical;
  const matchPath = guarded.toLowerCase();
  const matches = (r: AclRule) => r.base === scope && matchGlob(matchPath, r.glob.toLowerCase());

  // main may write extra Markdown from a global whitelist, but never in the
  // enforcement plane or machine-managed evidence/status files.
  const markdownProtected = [
    '.git/**',
    '.claude/**',
    '.mcp.json',
    '.workflow/**',
    'docs/agent-questions.md',
    'docs/questions/**',
    'docs/evidence/**',
  ].some((g) => matchGlob(matchPath, g));
  if (
    role === 'main' &&
    scope === 'repo' &&
    isMarkdownPath(normalized) &&
    !markdownProtected &&
    mainMarkdownAllow.some((g) => matchGlob(matchPath, g.toLowerCase()))
  ) {
    return { ...base, allowed: true, reason: `允许 main 写白名单 Markdown: ${normalized}` };
  }

  if (acl.deny.some(matches)) {
    return {
      ...base,
      allowed: false,
      reason: `ACL 明确禁止 ${role} 写 ${normalized}`,
    };
  }

  if (acl.allow.some(matches)) {
    return { ...base, allowed: true, reason: `允许写 ${normalized}` };
  }

  return {
    ...base,
    allowed: false,
    reason: `ACL allow 规则不包含 ${normalized}`,
  };
}

export function describeAcl(
  role: Role,
  opts: { domain?: string; repos?: string[]; botHome?: string } = {},
): string {
  if (role === 'main' && opts.domain) {
    return [
      `角色 main@${opts.domain} 可写:`,
      ...(opts.repos ?? []).map((r) => `  + <repo:${r}>/**`),
      ...(opts.botHome ? [`  + ${opts.botHome}/**`] : []),
      `禁止:`,
      '  - <root>/**（含 .workflow/program.yaml、根 .gitignore）',
      '  - 其它域仓库、.git/**、.claude/**、.mcp.json',
      '  - ops_request / ops_apply 与远端 ops 命令',
    ].join('\n');
  }
  const acl = ACL[role];
  const fmt = (r: AclRule) => (r.base === 'repo' ? `<repo>/${r.glob}` : `<root>/${r.glob}`);
  return [
    `角色 ${role} 可写:`,
    ...acl.allow.map((r) => `  + ${fmt(r)}`),
    `禁止:`,
    ...acl.deny.map((r) => `  - ${fmt(r)}`),
  ].join('\n');
}
