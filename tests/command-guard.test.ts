import assert from 'node:assert/strict';
import { test } from 'node:test';
import { opsMutationReason } from '../src/core/command-guard.js';

test('ops mutation guard blocks deploy-like commands but allows read-only checks', () => {
  for (const cmd of [
    "ssh leaf 'systemctl restart console'",
    'scp app.tar leaf:/home/jas/',
    'rsync -az ./src leaf:/home/jas/apps/',
    'crontab -e',
    'bash infra/scripts/apply_m12_step4.sh',
    'docker compose up -d',
    'kubectl rollout restart deploy/api',
    'curl -X POST https://example/api/deploy',
    'kill 1234',
    'git push origin main',
  ]) {
    assert.ok(opsMutationReason(cmd), cmd);
  }
  for (const cmd of [
    'cargo test --workspace',
    "ssh leaf 'systemctl status console'",
    "ssh leaf 'curl -s http://127.0.0.1:8501/api/v1/meta'",
    'docker ps',
    'crontab -l',
    'git status --short',
  ]) {
    assert.equal(opsMutationReason(cmd), null, cmd);
  }
});
