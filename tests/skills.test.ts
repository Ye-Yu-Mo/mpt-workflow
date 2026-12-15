import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

test('Claude Code plugin exposes the role skills', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.resolve('.claude-plugin/plugin.json'), 'utf8'),
  ) as { name?: string; version?: string; skills?: string[] };
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
    version: string;
  };
  assert.equal(manifest.name, 'mpt-workflow');
  assert.equal(manifest.version, pkg.version, 'plugin version follows package version');
  assert.ok(manifest.skills?.includes('./skills/'));
  for (const name of [
    'mpt-main-intake',
    'mpt-milestone-loop',
    'mpt-ops-incident',
    'mpt-orca-orchestration',
  ]) {
    const text = fs.readFileSync(path.resolve(`skills/${name}/SKILL.md`), 'utf8');
    assert.match(text, /^---\nname: /);
    assert.match(text, /description: /);
    assert.match(text, /MCP|ops_request|PLAN|TODO/);
    assert.ok(text.split('\n').length >= 80, `${name} skill should be substantive`);
    assert.ok(text.split('\n').length <= 500, `${name} skill should stay under 500 lines`);
    for (const link of [...text.matchAll(/\((references\/[^)]+)\)/g)].map((m) => m[1])) {
      assert.ok(fs.existsSync(path.resolve(`skills/${name}/${link}`)), `${name}: missing ${link}`);
    }
  }
  const evals = JSON.parse(fs.readFileSync(path.resolve('evals/evals.json'), 'utf8')) as {
    evals: { id: string }[];
  };
  assert.ok(evals.evals.length >= 3, 'plugin ships at least three eval cases');
  for (const name of ['main-intake', 'milestone-loop', 'ops-incident', 'orca-orchestration']) {
    assert.ok(fs.existsSync(path.resolve(`evals/${name}/prompt.md`)), `${name} prompt`);
    assert.ok(fs.existsSync(path.resolve(`evals/${name}/graders/criteria.md`)), `${name} grader`);
  }
});
