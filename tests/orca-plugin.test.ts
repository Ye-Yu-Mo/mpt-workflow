import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const pluginDir = path.resolve('orca-plugin');

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

test('Orca plugin manifest stays in sync with the package', () => {
  const pkg = readJson<{ version: string }>('package.json');
  const manifest = readJson<{
    manifestVersion: number;
    id: string;
    version: string;
    engines: { orca: string };
    execution: string;
    main: string;
    capabilities: { kind: string }[];
    contributes: {
      panels?: { id: string; entry: string; ui: string }[];
      mcpServers?: { name: string; command: string; args: string[] }[];
      statusBarItems?: { id: string; command?: string }[];
      commands?: { id: string }[];
      events?: { on: string }[];
      skills?: unknown[];
    };
  }>(path.join(pluginDir, 'orca-plugin.json'));

  assert.equal(manifest.manifestVersion, 2);
  assert.equal(manifest.id, 'mpt-workflow');
  assert.equal(
    manifest.version,
    pkg.version,
    'bump orca-plugin/orca-plugin.json with package.json',
  );
  assert.equal(manifest.execution, 'trusted-worker');
  assert.ok(manifest.engines.orca.startsWith('>=1.4.276'));
  assert.ok(fs.existsSync(path.join(pluginDir, manifest.main)));

  assert.deepEqual(manifest.capabilities.map((c) => c.kind).sort(), [
    'settings:own',
    'workspace:read',
  ]);
  assert.deepEqual(manifest.contributes.mcpServers, [
    { name: 'workflow', command: 'mpt-workflow', args: ['mcp'] },
  ]);
  assert.ok(manifest.contributes.statusBarItems?.some((i) => i.id === 'status'));
  assert.ok(manifest.contributes.commands?.some((c) => c.id === 'refresh'));
  assert.ok(manifest.contributes.events?.some((e) => e.on === 'workspace.changed'));
  const panel = manifest.contributes.panels?.find((p) => p.id === 'dashboard');
  assert.ok(panel, 'dashboard panel contribution');
  assert.equal(panel.ui, 'components');
  assert.ok(fs.existsSync(path.join(pluginDir, panel.entry)));
  assert.equal(manifest.contributes.skills, undefined, 'Orca skills contribution is reserved');
});

test('Orca plugin docs and settings are present', () => {
  const manifest = readJson<{
    contributes: { settings?: { key: string; default: unknown }[] };
  }>(path.join(pluginDir, 'orca-plugin.json'));
  const keys = manifest.contributes.settings?.map((s) => s.key) ?? [];
  assert.ok(keys.includes('command'));
  assert.ok(keys.includes('refreshSeconds'));
  assert.ok(fs.existsSync(path.resolve('docs/orca-plugin.md')));
});
