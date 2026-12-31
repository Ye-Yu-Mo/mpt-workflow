import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/core/config.js';
import { buildTools } from '../src/mcp/server.js';

const CLI = path.resolve(process.cwd(), 'dist/cli.js');

/**
 * Intentional 1.0 surface lock (docs/design-1.0-contract.md).
 * Adding an optional field/tool is fine; changing a name or removing one means
 * updating this file and the changelog together.
 */
const TOOL_CONTRACT: Record<string, { roles: string; inputs: string[] }> = {
  bootstrap: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: [
      'role',
      'repo',
      'domain',
      'milestone',
      'mailbox',
      'environment',
      'takeover',
      'reservation',
    ],
  },
  status: { roles: 'main,plan,todo,ops,test,user', inputs: ['repo', 'full'] },
  next: { roles: 'main,plan,todo,ops,test,user', inputs: [] },
  doctor: { roles: 'main,plan,todo,ops,test,user', inputs: [] },
  questions: { roles: 'main,plan,todo,ops,test,user', inputs: ['to', 'status', 'blocking', 'all'] },
  ask: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: ['to', 'context', 'blocking', 'blocking_note', 'options', 'recommendation', 'repo'],
  },
  answer: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'answer', 'resolution'] },
  close: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'resolution'] },
  send_message: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: [
      'to',
      'to_repo',
      'kind',
      'subject',
      'body',
      'refs',
      'blocking',
      'expires_at',
      'idempotency_key',
      'to_milestone',
    ],
  },
  inbox: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: ['role', 'repo', 'unread_only', 'include_acked', 'kind', 'limit', 'milestone'],
  },
  read_message: { roles: 'main,plan,todo,ops,test,user', inputs: ['id'] },
  ack_message: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'note'] },
  wait_message: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: ['role', 'repo', 'timeout_ms', 'milestone'],
  },
  broadcast: { roles: 'main', inputs: ['kind', 'subject', 'body', 'refs'] },
  presence: { roles: 'main,plan,todo,ops,test,user', inputs: ['session'] },
  escalate: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'reason'] },
  milestone_claim: { roles: 'todo,ops,main', inputs: ['milestone', 'repo'] },
  milestone_complete: { roles: 'todo,ops,main', inputs: ['milestone', 'repo'] },
  evidence_run: {
    roles: 'todo,plan,ops,main,test',
    inputs: ['command', 'milestone', 'repo', 'cwd', 'timeout_ms'],
  },
  milestone_accept: { roles: 'plan,main', inputs: ['milestone', 'repo', 'note', 'force'] },
  milestone_reject: { roles: 'plan,main', inputs: ['milestone', 'reason', 'repo'] },
  scope_check: { roles: 'main,plan,todo,ops,test,user', inputs: ['milestone', 'repo', 'as_role'] },
  commit_request: {
    roles: 'main,plan,todo,ops,user',
    inputs: ['message', 'repo', 'milestone', 'files'],
  },
  commit: { roles: 'main,plan,todo,ops,user', inputs: ['approval', 'repo', 'dry_run'] },
  commit_approvals: { roles: 'main,user', inputs: [] },
  approve_commit: { roles: 'main,user', inputs: ['approval', 'approvals'] },
  commit_whitelist: { roles: 'main,user', inputs: ['action', 'paths'] },
  incident_open: { roles: 'main,user', inputs: ['kind', 'summary', 'severity', 'ttl_minutes'] },
  incident_status: { roles: 'main,plan,todo,ops,test,user', inputs: [] },
  incident_close: { roles: 'main,user', inputs: ['id', 'summary'] },
  incident_abort: { roles: 'main,user', inputs: ['id', 'reason'] },
  markdown_allow: {
    roles: 'main,user',
    inputs: ['action', 'repo', 'paths', 'whitelist_action', 'reason'],
  },
  orca_request: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: ['command', 'reason'],
  },
  orca_approvals: { roles: 'main,plan,todo,ops,test,user', inputs: [] },
  orca_approve: { roles: 'main,user', inputs: ['approval'] },
  ops_request: {
    roles: 'todo,ops,main',
    inputs: [
      'target',
      'command',
      'summary',
      'reason',
      'artifact',
      'rollback',
      'repo',
      'timeout_ms',
      'resources',
      'read_only',
    ],
  },
  ops_apply: { roles: 'todo,ops,main,user', inputs: ['approval', 'repo', 'wait_ms'] },
  ops_approve: {
    roles: 'main,user',
    inputs: ['approval', 'approvals', 'confirm_parallel', 'parallel_reason'],
  },
  ops_approvals: { roles: 'todo,ops,main,user', inputs: ['all'] },
  ops_status: { roles: 'todo,ops,main,user', inputs: ['approval', 'tail_lines'] },
  timebox_assign: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: ['to', 'title', 'window_min', 'checkpoints_min', 'description', 'start_at', 'on_miss'],
  },
  timebox_status: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'all'] },
  timebox_checkin: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'note', 'eta_min'] },
  timebox_request_extension: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: ['id', 'minutes', 'reason'],
  },
  timebox_approve_extension: {
    roles: 'main,plan,todo,ops,test,user',
    inputs: ['id', 'approved', 'note'],
  },
  timebox_extend: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'minutes', 'reason'] },
  timebox_push: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'note'] },
  timebox_done: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'note'] },
  timebox_cancel: { roles: 'main,plan,todo,ops,test,user', inputs: ['id', 'reason'] },
  agent_spawn: {
    roles: 'main,plan,user',
    inputs: [
      'role',
      'repo',
      'milestone',
      'objective',
      'worktree',
      'agent',
      'model',
      'effort',
      'keep_open',
      'dry_run',
      'allow_overlap',
      'tdd_phase',
      'handoff_note',
      'red_reviewed',
      'environment',
    ],
  },
  agent_stop: {
    roles: 'main,plan,user',
    inputs: ['role', 'repo', 'milestone', 'lane', 'reason'],
  },
  agent_status: { roles: 'main,plan,todo,ops,test,user', inputs: ['refresh', 'reconcile'] },
  lane_merge: {
    roles: 'main,user',
    inputs: ['lane', 'repo', 'milestone', 'mode', 'merged_sha', 'force', 'release'],
  },
  lane_release: {
    roles: 'main,plan,user',
    inputs: ['lane', 'repo', 'milestone', 'force'],
  },
  lane_sync: {
    roles: 'main,plan,user',
    inputs: ['lane', 'repo', 'milestone', 'files'],
  },
  housekeeping: { roles: 'main,user', inputs: ['apply'] },
  phase_update: { roles: 'main,user', inputs: ['phase', 'status', 'accept_previous'] },
};

test('MCP tool names, roles and input fields match the 1.0 contract', () => {
  const tools = buildTools({ root: process.cwd() });
  assert.equal(tools.length, Object.keys(TOOL_CONTRACT).length);
  for (const tool of tools) {
    const expected = TOOL_CONTRACT[tool.name];
    assert.ok(expected, `unexpected tool ${tool.name}; update the 1.0 contract`);
    assert.equal(tool.roles.join(','), expected.roles, `${tool.name} roles`);
    assert.deepEqual(Object.keys(tool.schema ?? {}), expected.inputs, `${tool.name} inputs`);
  }
});

test('program.yaml defaults match the 1.0 contract', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-contract-'));
  fs.mkdirSync(path.join(root, '.workflow'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.workflow/program.yaml'),
    `program: demo
repos:
  - id: repo-a
    path: repo-a
phases:
  - id: P1
    repos: [repo-a]
`,
  );
  const cfg = loadConfig(root);
  assert.ok(cfg);
  assert.equal(cfg.schema_version, 1);
  assert.equal(cfg.root, path.resolve(root));
  assert.equal(cfg.program, 'demo');
  assert.deepEqual(cfg.contracts, []);
  assert.equal(cfg.phases[0].title, 'P1');
  assert.equal(cfg.phases[0].status, 'planned');
  assert.deepEqual(cfg.phases[0].exit_criteria, []);
  // doc_layout is additive; absent means flat.
  assert.equal(cfg.doc_layout, undefined);
  assert.equal(cfg.repos[0].doc_layout, undefined);
});

test('generated schemas match the tool inventory', () => {
  const file = path.resolve(process.cwd(), 'schemas/mcp-tools.json');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    schema_version: number;
    tools: Record<string, { roles: string[]; input: { properties?: Record<string, unknown> } }>;
  };
  assert.equal(doc.schema_version, 1);
  const tools = buildTools({ root: process.cwd() });
  assert.deepEqual(Object.keys(doc.tools).sort(), tools.map((t) => t.name).sort());
  for (const tool of tools) {
    assert.deepEqual(
      Object.keys(doc.tools[tool.name].input.properties ?? {}),
      Object.keys(tool.schema ?? {}),
      `${tool.name} schema drift`,
    );
  }
});

test('CLI help still lists every frozen command', { skip: !fs.existsSync(CLI) }, () => {
  const help = execFileSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  for (const cmd of [
    'init',
    'status',
    'next',
    'doctor',
    'migrate',
    'gc',
    'questions',
    'answer',
    'inbox',
    'read',
    'ack',
    'send',
    'wait',
    'watch',
    'escalate',
    'presence',
    'approve',
    'cancel',
    'approvals',
    'ops-list',
    'ops-approve',
    'ops-run',
    'ops-status',
    'ops-cancel',
    'timebox-list',
    'timebox-tick',
    'markdown-list',
    'markdown-approve',
    'markdown-cancel',
    'incident-list',
    'incident-open',
    'incident-close',
    'incident-abort',
    'commit',
    'role',
    'acl',
    'web',
    'mcp',
    'hook',
    'demo',
    'version',
  ]) {
    assert.match(help, new RegExp(`\\b${cmd}\\b`), `missing command ${cmd}`);
  }
});
