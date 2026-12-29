import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert, test } from 'orca/testing';
import { discoverRoot, readLaneFocus } from './root';

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'mpt-orca-plugin-'));
}

function makeRoot(dir: string): void {
  mkdirSync(path.join(dir, '.workflow'), { recursive: true });
  writeFileSync(path.join(dir, '.workflow', 'program.yaml'), 'program: demo\n');
}

test('discovers a root upward and from a nested lane pointer', () => {
  const base = tempDir();
  try {
    const root = path.join(base, 'root');
    const nested = path.join(root, 'repo-a', 'src', 'deep');
    const lane = path.join(base, 'lane');
    makeRoot(root);
    mkdirSync(nested, { recursive: true });
    assert.equal(discoverRoot(nested, '')?.root, path.resolve(root));

    mkdirSync(lane, { recursive: true });
    writeFileSync(path.join(lane, '.mpt-root'), JSON.stringify({ root }));
    assert.equal(discoverRoot(lane, '')?.root, path.resolve(root));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('accepts a plain path pointer and reports broken pointers', () => {
  const base = tempDir();
  try {
    const root = path.join(base, 'umbrella');
    const lane = path.join(base, 'lane');
    const broken = path.join(base, 'broken');
    makeRoot(root);
    mkdirSync(lane, { recursive: true });
    mkdirSync(broken, { recursive: true });
    writeFileSync(path.join(lane, '.mpt-root'), root);
    writeFileSync(path.join(broken, '.mpt-root'), path.join(base, 'missing'));
    assert.equal(discoverRoot(lane, '')?.root, path.resolve(root));
    const bad = discoverRoot(broken, '');
    assert.equal(bad.root, null);
    assert.match(bad.error ?? '', /program\.yaml/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('WF_ROOT overrides discovery only when it holds a program', () => {
  const base = tempDir();
  try {
    const root = path.join(base, 'root');
    makeRoot(root);
    const other = path.join(base, 'other');
    mkdirSync(other, { recursive: true });
    assert.equal(discoverRoot(other, root)?.root, path.resolve(root));
    assert.match(discoverRoot(other, other)?.error ?? '', /WF_ROOT/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('reads lane focus metadata when present', () => {
  const base = tempDir();
  try {
    writeFileSync(
      path.join(base, '.mpt-lane.json'),
      JSON.stringify({ root: '/x', repo: 'repo-a', milestone: 'M2', lane_id: 'lane-1' }),
    );
    assert.deepEqual(readLaneFocus(base), {
      repo: 'repo-a',
      milestone: 'M2',
      laneId: 'lane-1',
    });
    assert.equal(readLaneFocus(path.join(base, 'missing')), null);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
