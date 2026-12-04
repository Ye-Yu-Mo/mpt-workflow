import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

test('Claude Code plugin exposes the three role skills', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.resolve('.claude-plugin/plugin.json'), 'utf8'),
  ) as { name?: string; version?: string; skills?: string[] };
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
    version: string;
  };
  assert.equal(manifest.name, 'mpt-workflow');
  assert.equal(manifest.version, pkg.version, 'plugin version follows package version');
  assert.ok(manifest.skills?.includes('./skills/'));
  for (const name of ['mpt-main-intake', 'mpt-milestone-loop', 'mpt-ops-incident']) {
    const text = fs.readFileSync(path.resolve(`skills/${name}/SKILL.md`), 'utf8');
    assert.match(text, /^---\nname: /);
    assert.match(text, /description: /);
    assert.match(text, /MCP|ops_request|PLAN|TODO/);
  }
});
