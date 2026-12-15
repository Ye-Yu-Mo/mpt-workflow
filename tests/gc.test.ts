import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { approvalsDir, evidenceDir, locksDir, runtimeDir } from '../src/core/config.js';
import { runGc } from '../src/core/gc.js';
import { Workflow } from '../src/core/workflow.js';

const OLD = '2020-01-01T00:00:00.000Z';
const NOW = new Date().toISOString();

function writeJson(p: string, data: unknown): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data));
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-gc-'));
  const rt = runtimeDir(root);
  const msgDir = path.join(rt, 'messages');
  writeJson(path.join(msgDir, 'old-acked.json'), {
    id: 'old-acked',
    status: 'acked',
    created_at: OLD,
    acked_at: OLD,
  });
  writeJson(path.join(msgDir, 'new-acked.json'), {
    id: 'new-acked',
    status: 'acked',
    created_at: NOW,
    acked_at: NOW,
  });
  writeJson(path.join(msgDir, 'old-unread.json'), {
    id: 'old-unread',
    status: 'unread',
    created_at: OLD,
  });
  writeJson(path.join(msgDir, 'old-expired.json'), {
    id: 'old-expired',
    status: 'expired',
    created_at: OLD,
    expires_at: OLD,
  });
  writeJson(path.join(msgDir, 'presence/old.json'), { last_seen: OLD });
  writeJson(path.join(msgDir, 'presence/new.json'), { last_seen: NOW });
  writeJson(path.join(approvalsDir(root), 'ap-old-used.json'), {
    id: 'ap-old-used',
    created_at: OLD,
    used_at: OLD,
  });
  writeJson(path.join(approvalsDir(root), 'ap-old-pending.json'), {
    id: 'ap-old-pending',
    created_at: OLD,
  });

  const lock = path.join(locksDir(root), 'old.lock');
  fs.mkdirSync(lock, { recursive: true });
  const oldDate = new Date(OLD);
  fs.utimesSync(lock, oldDate, oldDate);

  const ev = path.join(evidenceDir(root), 'repo', 'M1');
  fs.mkdirSync(ev, { recursive: true });
  const oldEv = path.join(ev, 'old.log');
  const newEv = path.join(ev, 'new.log');
  fs.writeFileSync(oldEv, 'old output');
  fs.writeFileSync(newEv, 'new output');
  fs.utimesSync(oldEv, oldDate, oldDate);

  return { root, msgDir, oldEv, newEv, lock };
}

test('gc dry-run reports eligible state without deleting anything', () => {
  const { root, msgDir, oldEv, lock } = fixture();
  const r = runGc(root, { maxMessages: 2, olderThanDays: 30, evidenceDays: 30, apply: false });

  assert.equal(r.apply, false);
  assert.equal(r.messages.total, 4);
  assert.deepEqual(r.messages.removable.map((p) => path.basename(p)).sort(), [
    'old-acked.json',
    'old-expired.json',
  ]);
  assert.equal(r.approvals.removable.length, 1);
  assert.equal(r.presence.removable.length, 1);
  assert.equal(r.locks.removable.length, 1);
  assert.equal(r.evidence.files, 2);
  assert.equal(r.evidence.removable.length, 1);
  assert.ok(r.evidence.removableBytes > 0);

  assert.ok(fs.existsSync(path.join(msgDir, 'old-acked.json')));
  assert.ok(fs.existsSync(oldEv));
  assert.ok(fs.existsSync(lock));
});

test('gc apply deletes only eligible state', () => {
  const { root, msgDir, oldEv, newEv, lock } = fixture();
  const r = runGc(root, { maxMessages: 2, olderThanDays: 30, evidenceDays: 30, apply: true });

  assert.equal(r.apply, true);
  assert.ok(!fs.existsSync(path.join(msgDir, 'old-acked.json')));
  assert.ok(!fs.existsSync(path.join(msgDir, 'old-expired.json')));
  assert.ok(fs.existsSync(path.join(msgDir, 'new-acked.json')));
  assert.ok(
    fs.existsSync(path.join(msgDir, 'old-unread.json')),
    'unread messages are never removed',
  );
  assert.ok(!fs.existsSync(path.join(msgDir, 'presence/old.json')));
  assert.ok(fs.existsSync(path.join(msgDir, 'presence/new.json')));
  assert.ok(!fs.existsSync(lock));
  assert.ok(!fs.existsSync(oldEv));
  assert.ok(fs.existsSync(newEv));
  assert.ok(!fs.existsSync(path.join(approvalsDir(root), 'ap-old-used.json')));
  assert.ok(fs.existsSync(path.join(approvalsDir(root), 'ap-old-pending.json')));
  assert.ok(r.runtimeBytesAfter <= r.runtimeBytesBefore);
});

test('gc retires old Orca bindings, reservations, outbox and released lanes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-gc-orca-'));
  const rt = runtimeDir(root);
  const agentsFile = path.join(rt, 'orca/agents.json');
  writeJson(agentsFile, {
    agents: {
      'todo@repo-a': { state: 'stopped', last_seen: OLD },
      'plan@repo-a': { state: 'working', last_seen: OLD, dispatch: 'd-live' },
      'plan@repo-b': { state: 'bound', last_seen: OLD },
    },
    reservations: {
      'res-old': { created_at: OLD },
      'res-new': { created_at: NOW, claimed_at: NOW },
    },
  });
  const outbox = path.join(rt, 'orca/outbox');
  fs.mkdirSync(outbox, { recursive: true });
  const oldMail = path.join(outbox, 'mail-old.md');
  const newMail = path.join(outbox, 'mail-new.md');
  fs.writeFileSync(oldMail, 'old');
  fs.writeFileSync(newMail, 'new');
  const oldDate = new Date(OLD);
  fs.utimesSync(oldMail, oldDate, oldDate);

  const lanes = path.join(rt, 'lanes');
  writeJson(path.join(lanes, 'repo-a-M1-old.json'), {
    lane_id: 'repo-a-M1-old',
    state: 'released',
    updated_at: OLD,
  });
  fs.mkdirSync(path.join(lanes, 'repo-a-M1-old'), { recursive: true });
  writeJson(path.join(lanes, 'repo-a-M1-active.json'), {
    lane_id: 'repo-a-M1-active',
    state: 'active',
    updated_at: OLD,
  });

  const dry = runGc(root, { olderThanDays: 30, apply: false });
  assert.deepEqual(dry.orca.bindings, ['todo@repo-a']);
  assert.deepEqual(dry.orca.reservations, ['res-old']);
  assert.equal(dry.orca.outbox.length, 1);
  assert.equal(dry.orca.lanes.length, 1);
  assert.ok(fs.existsSync(oldMail));

  const applied = runGc(root, { olderThanDays: 30, apply: true });
  assert.equal(applied.apply, true);
  const doc = JSON.parse(fs.readFileSync(agentsFile, 'utf8')) as {
    agents: Record<string, unknown>;
    reservations: Record<string, unknown>;
  };
  assert.ok(!doc.agents['todo@repo-a']);
  assert.ok(doc.agents['plan@repo-a']);
  assert.ok(doc.agents['plan@repo-b'], 'a manual no-dispatch binding is kept');
  assert.ok(!doc.reservations['res-old']);
  assert.ok(doc.reservations['res-new']);
  assert.ok(!fs.existsSync(oldMail));
  assert.ok(fs.existsSync(newMail));
  assert.ok(!fs.existsSync(path.join(lanes, 'repo-a-M1-old.json')));
  assert.ok(!fs.existsSync(path.join(lanes, 'repo-a-M1-old')));
  assert.ok(fs.existsSync(path.join(lanes, 'repo-a-M1-active.json')));
});

test('gc retires stale session leases and keeps the new one', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-gc-sessions-'));
  const dir = path.join(runtimeDir(root), 'sessions');
  const oldLease = path.join(dir, 'aaaaaaaaaaaaaaaa.json');
  const newLease = path.join(dir, 'bbbbbbbbbbbbbbbb.json');
  writeJson(oldLease, { role: 'plan', repo: 'repo-a', at: OLD });
  writeJson(newLease, { role: 'todo', repo: 'repo-a', at: NOW });

  const dry = runGc(root, { olderThanDays: 30, apply: false });
  assert.equal(dry.sessions.total, 2);
  assert.deepEqual(dry.sessions.removable, [oldLease]);

  runGc(root, { olderThanDays: 30, apply: true });
  assert.ok(!fs.existsSync(oldLease));
  assert.ok(fs.existsSync(newLease));
});

test('gc keeps processed messages while the store is under the count cap', () => {
  const { root, msgDir } = fixture();
  const r = runGc(root, { maxMessages: 10, olderThanDays: 30, apply: true });
  assert.equal(r.messages.total, 4);
  assert.deepEqual(r.messages.removable, []);
  assert.ok(fs.existsSync(path.join(msgDir, 'old-acked.json')));
  assert.ok(fs.existsSync(path.join(msgDir, 'old-expired.json')));
});

test('doctor reports stale CLI references and runtime size', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-doc-'));
  fs.mkdirSync(path.join(root, '.workflow'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.workflow/program.yaml'),
    'program: gc-test\nrepos: []\nphases: []\nactive_repo: null\ncontracts: []\n',
  );
  fs.writeFileSync(
    path.join(root, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        workflow: {
          command: 'node',
          args: ['/definitely/missing/dist/cli.js', 'mcp', '--root', root],
        },
      },
    }),
  );

  const findings = new Workflow(root).doctor();
  assert.ok(findings.some((f) => f.code === 'stale-cli' && f.level === 'WARN'));
  assert.ok(findings.some((f) => f.code === 'runtime-size'));
});

test('gc reports deletion failures instead of claiming success', {
  skip: typeof process.getuid === 'function' && process.getuid() === 0,
}, () => {
  const { root, msgDir } = fixture();
  fs.chmodSync(msgDir, 0o555);
  try {
    const r = runGc(root, { maxMessages: 2, olderThanDays: 30, apply: true });
    assert.ok(r.failed.length > 0);
    assert.ok(fs.existsSync(path.join(msgDir, 'old-acked.json')));
  } finally {
    fs.chmodSync(msgDir, 0o755);
  }
});
