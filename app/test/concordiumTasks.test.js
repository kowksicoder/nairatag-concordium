import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildConcordiumTaskMessage,
  normalizeConcordiumTaskId,
  normalizeTaskAction,
  normalizeTaskSubmission,
} from '../server/concordium/_tasks.js';

test('task authorization message binds action, identity, payload, and expiry', () => {
  const input = {
    challenge: 'a'.repeat(64),
    action: 'submit',
    taskId: 'task-42',
    account: 'account-base58',
    tag: 'worker',
    payloadHash: 'b'.repeat(64),
    expiresAt: '2026-12-09T14:00:00.000Z',
  };
  const message = buildConcordiumTaskMessage(input);

  assert.match(message, /action=submit/);
  assert.match(message, /task_id=task-42/);
  assert.match(message, /payload_sha256=b{64}/);
  assert.match(message, /expires_at=2026-12-09T14:00:00\.000Z/);
  assert.notEqual(message, buildConcordiumTaskMessage({ ...input, action: 'start' }));
});

test('task inputs reject unsupported actions, malformed IDs, and oversized submissions', () => {
  assert.equal(normalizeTaskAction('submit'), 'submit');
  assert.throws(() => normalizeTaskAction('payout'), /supported task action/);
  assert.equal(normalizeConcordiumTaskId('task_1'), 'task_1');
  assert.throws(() => normalizeConcordiumTaskId('task\nforged'), /valid task ID/);
  assert.equal(normalizeTaskSubmission('Finished work'), 'Finished work');
  assert.throws(() => normalizeTaskSubmission('short'), /between 8 and 4,000/);
  assert.throws(() => normalizeTaskSubmission('x'.repeat(4001)), /between 8 and 4,000/);
});
