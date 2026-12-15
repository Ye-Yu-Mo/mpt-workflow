/**
 * Minimal glob matcher. Supports `**`, `*`, `?`. Paths use `/`.
 *
 * This deliberately does not build a RegExp from the pattern: glob strings can
 * come from configuration and command-line flags, and CodeQL treats dynamic
 * `new RegExp(...)` as a possible injection/ReDoS sink even when the input is
 * escaped. Matching tokens directly is simple, linear in practice with the
 * memo table, and cannot be turned into a pathological regex.
 */

type Token =
  | { kind: 'literal'; char: string }
  | { kind: 'one' }
  | { kind: 'star' }
  | { kind: 'any' }
  | { kind: 'dirs' };

function tokenize(glob: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          tokens.push({ kind: 'dirs' });
        } else {
          tokens.push({ kind: 'any' });
        }
      } else {
        tokens.push({ kind: 'star' });
      }
    } else if (c === '?') {
      tokens.push({ kind: 'one' });
    } else {
      tokens.push({ kind: 'literal', char: c });
    }
  }
  return tokens;
}

export function matchGlob(p: string, glob: string): boolean {
  const tokens = tokenize(glob);
  const width = p.length + 1;
  const memo = new Map<number, boolean>();

  const match = (ti: number, pi: number): boolean => {
    const key = ti * width + pi;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    let ok = false;
    if (ti === tokens.length) {
      ok = pi === p.length;
    } else {
      const token = tokens[ti];
      switch (token.kind) {
        case 'literal':
          ok = p[pi] === token.char && match(ti + 1, pi + 1);
          break;
        case 'one':
          ok = pi < p.length && p[pi] !== '/' && match(ti + 1, pi + 1);
          break;
        case 'star': {
          // Zero or more characters that do not cross a path separator.
          let end = pi;
          while (end < p.length && p[end] !== '/') end++;
          for (let k = pi; k <= end && !ok; k++) ok = match(ti + 1, k);
          break;
        }
        case 'any': {
          // Zero or more characters, including separators.
          for (let k = pi; k <= p.length && !ok; k++) ok = match(ti + 1, k);
          break;
        }
        case 'dirs': {
          // `**\/` matches zero or more directory prefixes, each ending in `/`.
          if (match(ti + 1, pi)) {
            ok = true;
            break;
          }
          for (let k = pi; k < p.length && !ok; k++) {
            if (p[k] === '/') ok = match(ti + 1, k + 1);
          }
          break;
        }
      }
    }

    memo.set(key, ok);
    return ok;
  };

  return match(0, 0);
}

/**
 * Conservative test for whether two repo-relative path patterns could touch
 * the same file. Concrete paths are compared exactly (or against a pattern).
 * Wildcard-vs-wildcard is treated as overlapping unless their first path
 * segment is a different concrete directory.
 */
export function globsMayOverlap(a: string, b: string): boolean {
  const wa = /[*?]/.test(a);
  const wb = /[*?]/.test(b);
  if (!wa && !wb) return a === b;
  if (!wa) return matchGlob(a, b);
  if (!wb) return matchGlob(b, a);
  const segA = a.split('/')[0];
  const segB = b.split('/')[0];
  if (!/[*?]/.test(segA) && !/[*?]/.test(segB) && segA !== segB) return false;
  return true;
}
