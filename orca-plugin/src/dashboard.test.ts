import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert, test } from 'orca/testing';
import { fetchDashboard } from './dashboard';

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'mpt-orca-dashboard-'));
}

function fakeCli(dir: string, files: Record<string, string>): string {
  const script = path.join(dir, 'fake-mpt.cjs');
  writeFileSync(
    script,
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const map = ${JSON.stringify(files)};
const file = map[args[0]];
if (!file) {
  process.stderr.write('unsupported command ' + args[0]);
  process.exit(2);
}
const target = path.join(__dirname, file);
if (!fs.existsSync(target)) {
  process.stderr.write('missing fixture ' + file);
  process.exit(2);
}
process.stdout.write(fs.readFileSync(target, 'utf8'));
`,
  );
  chmodSync(script, 0o755);
  return script;
}

test('maps CLI JSON into a dashboard snapshot', async () => {
  const base = tempDir();
  try {
    writeFileSync(
      path.join(base, 'status.json'),
      JSON.stringify({
        program: 'demo',
        root: '/root',
        generatedAt: '2026-12-18T08:00:00.000Z',
        phases: [{ id: 'P1', title: '基线', status: 'active' }],
        repos: [
          {
            id: 'repo-a',
            phase: 'P1',
            currentMilestone: { id: 'M1', title: 'first', status: 'todo_ready' },
            milestones: [
              { id: 'M0', title: 'zero', status: 'accepted' },
              { id: 'M1', title: 'first', status: 'todo_ready', lane: { lane_id: 'lane-1' } },
            ],
            git: { branch: 'main', shortHead: 'abc1234', dirty: true },
          },
        ],
        questions: [],
        blockingQuestions: [{ id: 'Q-1' }],
        next: [
          {
            actor: 'plan',
            action: 'spawn test（red）M1',
            detail: 'repo-a / M1',
            repo: 'repo-a',
            milestone: 'M1',
            blocking: false,
          },
        ],
      }),
    );
    writeFileSync(
      path.join(base, 'questions.json'),
      JSON.stringify([
        {
          id: 'Q-1',
          status: 'open',
          from: 'todo@repo-a',
          to: 'main',
          blocking: true,
          context: '需要决定 A 还是 B\n更多上下文',
          recommendation: '选 A',
          repo: 'repo-a',
          lane: 'M1',
        },
      ]),
    );
    writeFileSync(
      path.join(base, 'inbox.json'),
      JSON.stringify({
        unread: 2,
        total: 5,
        messages: [
          {
            id: 'm-1',
            from: { role: 'plan', repo: 'repo-a' },
            to: { role: 'user' },
            kind: 'alert',
            subject: '需要审批',
            body: '请看看板',
            status: 'unread',
            blocking: true,
            created_at: '2026-12-18T07:55:00.000Z',
          },
        ],
      }),
    );
    writeFileSync(
      path.join(base, 'approvals.json'),
      JSON.stringify({
        live: [
          {
            id: 'ap-1',
            repo: 'repo-a',
            milestone: 'M1',
            message: 'feat(M1): x',
            requested_by: 'todo',
            files: ['a.txt', 'b.txt'],
            created_at: '2026-12-18T07:50:00.000Z',
            approved_at: '2026-12-18T07:51:00.000Z',
          },
        ],
        stale: [
          {
            id: 'ap-2',
            repo: 'repo-a',
            message: 'old',
            files: [],
            created_at: '2026-12-18T07:40:00.000Z',
            problem: 'tree changed',
          },
        ],
      }),
    );
    writeFileSync(
      path.join(base, 'timeboxes.json'),
      JSON.stringify([
        {
          id: 'tb-1',
          title: '实现 M1',
          owner: { role: 'todo', repo: 'repo-a', lane: 'M1' },
          assigner: { role: 'plan', repo: 'repo-a' },
          state: 'at_risk',
          status: 'active',
          start_at: '2026-12-18T07:00:00.000Z',
          due_at: '2026-12-18T09:00:00.000Z',
          remaining_ms: 120000,
          elapsed_ms: 600000,
          window_sec: 3600,
          extension_request: { minutes: 30 },
        },
      ]),
    );
    const command = fakeCli(base, {
      status: 'status.json',
      questions: 'questions.json',
      inbox: 'inbox.json',
      approvals: 'approvals.json',
      'timebox-list': 'timeboxes.json',
    });
    const data = await fetchDashboard('/root', command);
    assert.equal(data.program, 'demo');
    assert.equal(data.repos[0].current?.id, 'M1');
    assert.equal(data.repos[0].done, 1);
    assert.equal(data.repos[0].total, 2);
    assert.equal(data.repos[0].dirty, true);
    assert.equal(data.repos[0].milestones[1].lane, 'lane-1');
    assert.equal(data.blockingQuestions, 1);
    assert.equal(data.questions[0].from, 'todo@repo-a');
    assert.equal(data.messages[0].from, 'plan@repo-a');
    assert.equal(data.unread, 2);
    assert.equal(data.approvals.length, 2);
    assert.equal(data.approvals[0].stale, false);
    assert.equal(data.approvals[0].approved, true);
    assert.equal(data.approvals[1].stale, true);
    assert.equal(data.approvals[1].problem, 'tree changed');
    assert.equal(data.staleApprovals, 1);
    assert.equal(data.timeboxes[0].owner, 'todo@repo-a/M1');
    assert.equal(data.timeboxes[0].extensionPending, true);
    assert.equal(data.timeboxes[0].extensionMinutes, 30);
    assert.deepEqual(data.errors, []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('keeps status when an optional section fails', async () => {
  const base = tempDir();
  try {
    writeFileSync(
      path.join(base, 'status.json'),
      JSON.stringify({ program: 'demo', root: '/root', repos: [] }),
    );
    const command = fakeCli(base, { status: 'status.json' });
    const data = await fetchDashboard('/root', command);
    assert.equal(data.program, 'demo');
    assert.equal(data.questions.length, 0);
    assert.equal(data.messages.length, 0);
    assert.equal(data.timeboxes.length, 0);
    assert.equal(data.errors.length, 4);
    assert.match(data.errors.join('\n'), /questions/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
