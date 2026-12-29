import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';
import * as main from './worker';

function tempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'mpt-orca-worker-'));
}

function fakeCli(dir: string): string {
  const script = path.join(dir, 'fake-mpt.cjs');
  writeFileSync(
    script,
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === 'status') {
  process.stdout.write(fs.readFileSync(path.join(__dirname, 'status.json'), 'utf8'));
  process.exit(0);
}
if (args[0] === 'inbox') {
  process.stdout.write(fs.readFileSync(path.join(__dirname, 'inbox.json'), 'utf8'));
  process.exit(0);
}
const files = {
  questions: ['questions.json', []],
  approvals: ['approvals.json', { live: [], stale: [] }],
  'timebox-list': ['timeboxes.json', []]
};
if (files[args[0]]) {
  const target = path.join(__dirname, files[args[0]][0]);
  process.stdout.write(fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : JSON.stringify(files[args[0]][1]));
  process.exit(0);
}
const actions = {
  approve: '已批准 ' + args[1],
  cancel: '已取消审批 ' + args[1],
  answer: '已回答 ' + args[1],
  read: '已读 ' + args[1],
  ack: '已 ack ' + args[1],
  'timebox-done': '已完成 ' + args[1],
  'timebox-extend': '已延长 ' + args[1],
  'timebox-approve-extension': '已处理延期 ' + args[1]
};
if (actions[args[0]]) {
  fs.appendFileSync(path.join(__dirname, 'args.log'), JSON.stringify(args) + '\\n');
  process.stdout.write(actions[args[0]] + '\\n');
  process.exit(0);
}
process.stderr.write('unexpected args: ' + args.join(' '));
process.exit(2);
`,
  );
  chmodSync(script, 0o755);
  return script;
}

function writeStatus(dir: string, root: string): void {
  writeFileSync(
    path.join(dir, 'status.json'),
    JSON.stringify({
      program: 'demo',
      root,
      phases: [{ id: 'P1', title: '基线', status: 'active', repos: ['repo-a'] }],
      repos: [
        {
          id: 'repo-a',
          absPath: path.join(root, 'repo-a'),
          currentMilestone: { id: 'M1', title: 'first', status: 'todo_ready' },
          milestones: [{ id: 'M1', status: 'todo_ready' }],
        },
      ],
      questions: [],
      blockingQuestions: [],
      next: [{ actor: 'plan', action: 'spawn test（red）M1', repo: 'repo-a', milestone: 'M1' }],
    }),
  );
  writeFileSync(path.join(dir, 'inbox.json'), JSON.stringify({ unread: 1 }));
}

function waitFor(cond: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (cond()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

test('pushes workflow status to the status bar and refreshes on demand', async () => {
  const base = tempDir();
  try {
    const workspace = path.join(base, 'workspace');
    mkdirSync(path.join(workspace, '.workflow'), { recursive: true });
    writeFileSync(path.join(workspace, '.workflow', 'program.yaml'), 'program: demo\n');
    writeStatus(base, workspace);
    const command = fakeCli(base);
    const host = mockHost({
      settings: { command, refreshSeconds: 60 },
      results: {
        'workspace.readContext': {
          workspaceId: 'w1',
          branch: 'main',
          displayName: 'demo',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'w1',
              kind: 'folder',
              name: 'demo',
              project: null,
              projectId: null,
              path: workspace,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
      },
    });
    const worker = await mountWorker(main, { host });
    await waitFor(() => host.callsOf('statusBar.update').length > 0);
    const first = host.callsOf('statusBar.update')[0] as {
      id: string;
      text: string;
      visible: boolean;
    };
    assert.equal(first.id, 'status');
    assert.equal(first.visible, true);
    assert.equal(first.text, 'M1 todo_ready · 1 未读');

    writeFileSync(path.join(base, 'inbox.json'), JSON.stringify({ unread: 4 }));
    const result = await worker.command('refresh');
    assert.equal(result, 'M1 todo_ready · 4 未读');
    const calls = host.callsOf('statusBar.update');
    const last = calls[calls.length - 1] as { text: string };
    assert.equal(last.text, 'M1 todo_ready · 4 未读');
    assert.deepEqual(worker.refusals, []);
    await worker.deactivate();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('hides the status bar outside an mpt-workflow workspace', async () => {
  const base = tempDir();
  try {
    const workspace = path.join(base, 'plain');
    mkdirSync(workspace, { recursive: true });
    const host = mockHost({
      settings: { refreshSeconds: 60 },
      results: {
        'workspace.readContext': {
          workspaceId: 'w1',
          branch: 'main',
          displayName: 'plain',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'w1',
              kind: 'folder',
              name: 'plain',
              project: null,
              projectId: null,
              path: workspace,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
      },
    });
    const worker = await mountWorker(main, { host });
    const result = await worker.command('refresh');
    assert.equal(result, '当前工作区不是 mpt-workflow 根目录');
    const calls = host.callsOf('statusBar.update');
    assert.ok(calls.length > 0);
    const last = calls[calls.length - 1] as { visible: boolean };
    assert.equal(last.visible, false);
    assert.deepEqual(worker.refusals, []);
    await worker.deactivate();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('reports a missing CLI as an error view', async () => {
  const base = tempDir();
  try {
    const workspace = path.join(base, 'workspace');
    mkdirSync(path.join(workspace, '.workflow'), { recursive: true });
    writeFileSync(path.join(workspace, '.workflow', 'program.yaml'), 'program: demo\n');
    const host = mockHost({
      settings: { command: path.join(base, 'missing-mpt'), refreshSeconds: 60 },
      results: {
        'workspace.readContext': {
          workspaceId: 'w1',
          branch: 'main',
          displayName: 'demo',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'w1',
              kind: 'folder',
              name: 'demo',
              project: null,
              projectId: null,
              path: workspace,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
      },
    });
    const worker = await mountWorker(main, { host });
    const result = await worker.command('refresh');
    assert.equal(result, 'mpt 错误');
    const calls = host.callsOf('statusBar.update');
    const last = calls[calls.length - 1] as { tone: string; tooltip: string };
    assert.equal(last.tone, 'danger');
    assert.match(last.tooltip, /找不到命令/);
    await worker.deactivate();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('answers dashboard.get with the focused workspace snapshot', async () => {
  const base = tempDir();
  try {
    const workspace = path.join(base, 'workspace');
    mkdirSync(path.join(workspace, '.workflow'), { recursive: true });
    writeFileSync(path.join(workspace, '.workflow', 'program.yaml'), 'program: demo\n');
    writeStatus(base, workspace);
    writeFileSync(
      path.join(base, 'questions.json'),
      JSON.stringify([
        {
          id: 'Q-1',
          status: 'open',
          from: 'todo@repo-a',
          to: 'main',
          blocking: true,
          context: 'decide',
          repo: 'repo-a',
        },
      ]),
    );
    const command = fakeCli(base);
    const host = mockHost({
      settings: { command, refreshSeconds: 60 },
      results: {
        'workspace.readContext': {
          workspaceId: 'w1',
          branch: 'main',
          displayName: 'demo',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'w1',
              kind: 'folder',
              name: 'demo',
              project: null,
              projectId: null,
              path: workspace,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
      },
    });
    const worker = await mountWorker(main, { host });
    try {
      const res = await worker.request('dashboard.get');
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.program, 'demo');
        assert.equal(res.repos[0].id, 'repo-a');
        assert.equal(res.questions[0].from, 'todo@repo-a');
        assert.equal(res.blockingQuestions, 0);
        assert.equal(res.unread, 1);
        assert.deepEqual(res.errors, []);
      }
      assert.deepEqual(worker.refusals, []);
    } finally {
      await worker.deactivate();
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('runs panel actions through the CLI with exact arguments', async () => {
  const base = tempDir();
  try {
    const workspace = path.join(base, 'workspace');
    mkdirSync(path.join(workspace, '.workflow'), { recursive: true });
    writeFileSync(path.join(workspace, '.workflow', 'program.yaml'), 'program: demo\n');
    writeStatus(base, workspace);
    const command = fakeCli(base);
    const host = mockHost({
      settings: { command, refreshSeconds: 60 },
      results: {
        'workspace.readContext': {
          workspaceId: 'w1',
          branch: 'main',
          displayName: 'demo',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'w1',
              kind: 'folder',
              name: 'demo',
              project: null,
              projectId: null,
              path: workspace,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
      },
    });
    const worker = await mountWorker(main, { host });
    try {
      const approved = await worker.request('approval.approve', { id: 'ap-1' });
      assert.equal(approved.ok, true);
      assert.match(approved.message, /已批准 ap-1/);
      assert.equal(approved.snapshot?.ok, true);

      const answered = await worker.request('question.answer', {
        id: 'Q-1',
        answer: '选 A',
        resolution: 'done',
      });
      assert.equal(answered.ok, true);

      const denied = await worker.request('timebox.approve-extension', {
        id: 'tb-1',
        approved: false,
        note: 'no',
      });
      assert.equal(denied.ok, true);

      const invalid = await worker.request('timebox.extend', { id: 'tb-1', minutes: 0 });
      assert.equal(invalid.ok, false);
      assert.match(invalid.message, /分钟数/);

      const log = readFileSync(path.join(base, 'args.log'), 'utf8').trim().split('\n');
      const parsed = log.map((line) => JSON.parse(line) as string[]);
      assert.deepEqual(parsed[0], ['approve', 'ap-1', '--root', workspace]);
      assert.deepEqual(parsed[1], [
        'answer',
        'Q-1',
        '--answer',
        '选 A',
        '--resolution',
        'done',
        '--root',
        workspace,
      ]);
      assert.deepEqual(parsed[2], [
        'timebox-approve-extension',
        'tb-1',
        '--deny',
        '--root',
        workspace,
        '--note',
        'no',
      ]);
      assert.deepEqual(worker.refusals, []);
    } finally {
      await worker.deactivate();
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
