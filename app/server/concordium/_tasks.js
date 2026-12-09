import { AccountAddress, verifyMessageSignature } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { createHash, randomBytes } from 'node:crypto';
import { getTagIdentityVerificationStatus, normalizeIdentityAccount, normalizeIdentitySubject } from './_identity-proof.js';
import { normalizeTag } from './_claim-common.js';

const TASK_CATALOG_URL = 'https://www.nairatag.ng/api/arc-tasks';
const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';

function taskError(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function normalizeConcordiumTaskId(value) {
  const taskId = String(value || '').trim();
  if (!taskId || taskId.length > 128 || /[\u0000-\u001f]/.test(taskId)) {
    throw taskError(400, 'A valid task ID is required.', 'INVALID_TASK_ID');
  }
  return taskId;
}

export function normalizeTaskAction(value) {
  const action = String(value || '').trim().toLowerCase();
  if (!['read', 'start', 'submit'].includes(action)) {
    throw taskError(400, 'Choose a supported task action.', 'INVALID_TASK_ACTION');
  }
  return action;
}

export function normalizeTaskSubmission(value) {
  const submission = String(value || '').trim();
  if (submission.length < 8 || submission.length > 4000) {
    throw taskError(400, 'Enter a submission link or description between 8 and 4,000 characters.', 'INVALID_SUBMISSION');
  }
  return submission;
}

export function buildConcordiumTaskMessage({ challenge, action, taskId, account, tag, payloadHash, expiresAt }) {
  return [
    'NairaTag Concordium Testnet task authorization v1',
    `action=${action}`,
    `task_id=${taskId}`,
    `account=${account}`,
    `tag=${tag}`,
    `payload_sha256=${payloadHash}`,
    `challenge=${challenge}`,
    `expires_at=${expiresAt}`,
  ].join('\n');
}

function databaseConfig() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw taskError(503, 'Concordium task storage is not configured.', 'TASK_STORAGE_NOT_CONFIGURED');
  }
  return { url: SUPABASE_URL, key: SUPABASE_KEY };
}

async function supabase(path, { method = 'GET', body, prefer } = {}) {
  const { url, key } = databaseConfig();
  let response;
  try {
    response = await fetch(new URL(`/rest/v1/${path}`, url), {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw taskError(503, 'Concordium task storage is temporarily unavailable.', 'TASK_STORAGE_UNAVAILABLE');
  }
  const text = await response.text();
  let result;
  try { result = text ? JSON.parse(text) : null; } catch { result = null; }
  if (!response.ok) {
    console.error('[Concordium task storage]', response.status, text.slice(0, 300));
    throw taskError(503, 'Concordium task storage rejected the request. Apply the task participation migration.', 'TASK_STORAGE_ERROR');
  }
  return result;
}

export async function fetchConcordiumTaskCatalog() {
  let response;
  try {
    response = await fetch(TASK_CATALOG_URL, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw taskError(503, 'The shared NairaTag task catalog is temporarily unavailable.', 'TASK_CATALOG_UNAVAILABLE');
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok !== true || !Array.isArray(payload.tasks)) {
    throw taskError(503, 'The shared NairaTag task catalog could not be verified.', 'TASK_CATALOG_ERROR');
  }
  return payload.tasks;
}

async function requireVerifiedTaskIdentity(tag, account) {
  const identity = await getTagIdentityVerificationStatus({ tag, accountAddress: account });
  if (!identity.registered || !identity.verified) {
    throw taskError(403, identity.error || 'Register this Concordium tag and verify its owner with Concordium ID before participating.', 'TASK_IDENTITY_REQUIRED');
  }
  return identity;
}

function taskIsOpen(task) {
  return String(task?.status || 'open').toLowerCase() === 'open';
}

function taskAcceptsSubmission(task) {
  return ['open', 'in_progress', 'ongoing'].includes(String(task?.status || 'open').toLowerCase());
}

export async function prepareConcordiumTaskAction({ action: actionInput, taskId: taskIdInput, account: accountInput, tag: tagInput, submission: submissionInput }) {
  const action = normalizeTaskAction(actionInput);
  const taskId = normalizeConcordiumTaskId(taskIdInput);
  const account = normalizeIdentityAccount(accountInput);
  const tag = normalizeIdentitySubject(normalizeTag(tagInput));
  const submission = action === 'submit' ? normalizeTaskSubmission(submissionInput) : '';
  if (action === 'read' && (taskId !== 'catalog' || submission)) {
    throw taskError(400, 'Invalid task progress request.', 'INVALID_TASK_READ');
  }
  if (action !== 'read') {
    const tasks = await fetchConcordiumTaskCatalog();
    const task = tasks.find((item) => String(item?.id) === taskId);
    if (!task) throw taskError(404, 'This task is not in the current shared task catalog.', 'TASK_NOT_FOUND');
    if (action === 'start' && !taskIsOpen(task)) {
      throw taskError(409, 'This task is not open for new participants.', 'TASK_NOT_OPEN');
    }
    if (action === 'submit' && ['closed', 'cancelled'].includes(String(task.status || '').toLowerCase())) {
      throw taskError(409, 'This task is no longer accepting submissions.', 'TASK_CLOSED');
    }
  }
  await requireVerifiedTaskIdentity(tag, account);

  const challenge = randomBytes(32).toString('hex');
  const payloadHash = sha256(submission);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const message = buildConcordiumTaskMessage({ challenge, action, taskId, account, tag, payloadHash, expiresAt });
  await supabase('concordium_task_action_challenges', {
    method: 'POST',
    body: [{
      challenge_hash: sha256(challenge),
      message_hash: sha256(message),
      payload_hash: payloadHash,
      task_id: taskId,
      action,
      concordium_account: account,
      subject_ref: tag,
      expires_at: expiresAt,
    }],
    prefer: 'return=minimal',
  });
  return { challenge, action, taskId, account, tag, submission, payloadHash, expiresAt, message };
}

function grpcClient() {
  return new ConcordiumGRPCNodeClient(
    process.env.CONCORDIUM_TESTNET_GRPC_HOST || 'grpc.testnet.concordium.com',
    Number(process.env.CONCORDIUM_TESTNET_GRPC_PORT || 20000),
    credentials.createSsl(),
  );
}

export async function applyConcordiumTaskAction({ action: actionInput, taskId: taskIdInput, account: accountInput, tag: tagInput, challenge: challengeInput, submission: submissionInput, signature }) {
  const action = normalizeTaskAction(actionInput);
  const taskId = normalizeConcordiumTaskId(taskIdInput);
  const account = normalizeIdentityAccount(accountInput);
  const tag = normalizeIdentitySubject(normalizeTag(tagInput));
  if (action === 'read' && taskId !== 'catalog') {
    throw taskError(400, 'Invalid task progress request.', 'INVALID_TASK_READ');
  }
  if (action === 'read' && submissionInput) {
    throw taskError(400, 'Invalid task progress request.', 'INVALID_TASK_READ');
  }
  const challenge = String(challengeInput || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(challenge)) throw taskError(400, 'The Concordium task signature challenge is invalid.', 'INVALID_TASK_CHALLENGE');
  const submission = action === 'submit' ? normalizeTaskSubmission(submissionInput) : '';
  if (!signature || typeof signature !== 'object' || Array.isArray(signature)) {
    throw taskError(400, 'Approve the task action signature in Concordium Wallet.', 'TASK_SIGNATURE_REQUIRED');
  }

  const challengeHash = sha256(challenge);
  const rows = await supabase(
    `concordium_task_action_challenges?select=message_hash,payload_hash,task_id,action,concordium_account,subject_ref,expires_at,consumed_at&challenge_hash=eq.${challengeHash}&limit=1`,
  );
  const record = Array.isArray(rows) ? rows[0] : null;
  if (!record || record.consumed_at || Date.parse(record.expires_at) <= Date.now()
    || record.task_id !== taskId || record.action !== action
    || record.concordium_account !== account || record.subject_ref !== tag
    || record.payload_hash !== sha256(submission)) {
    throw taskError(409, 'This task authorization expired or does not match your request. Start again.', 'TASK_CHALLENGE_MISMATCH');
  }
  const message = buildConcordiumTaskMessage({
    challenge,
    action,
    taskId,
    account,
    tag,
    payloadHash: record.payload_hash,
    expiresAt: record.expires_at,
  });
  if (sha256(message) !== record.message_hash) {
    throw taskError(409, 'This Concordium task authorization could not be verified. Start again.', 'TASK_MESSAGE_MISMATCH');
  }

  const client = grpcClient();
  const accountInfo = await client.getAccountInfo(AccountAddress.fromBase58(account)).catch(() => null);
  if (!accountInfo) throw taskError(409, 'The Concordium account is not active on Testnet.', 'TASK_ACCOUNT_INACTIVE');
  let signatureValid = false;
  try { signatureValid = await verifyMessageSignature(message, signature, accountInfo); }
  catch { signatureValid = false; }
  if (!signatureValid) throw taskError(403, 'The Concordium wallet signature does not match this task action.', 'TASK_SIGNATURE_INVALID');

  await requireVerifiedTaskIdentity(tag, account);
  if (action === 'submit') {
    const tasks = await fetchConcordiumTaskCatalog();
    const task = tasks.find((item) => String(item?.id) === taskId);
    if (!task || !taskAcceptsSubmission(task)) {
      throw taskError(409, 'This task is no longer accepting submissions.', 'TASK_CLOSED');
    }
  }
  const result = await supabase('rpc/concordium_apply_task_action', {
    method: 'POST',
    body: {
      p_challenge_hash: challengeHash,
      p_message_hash: record.message_hash,
      p_payload_hash: record.payload_hash,
      p_task_id: taskId,
      p_action: action,
      p_concordium_account: account,
      p_subject_ref: tag,
      p_submission_deliverable: action === 'submit' ? submission : null,
    },
  });
  if (!result?.ok) {
    const messages = {
      challenge_expired: 'This Concordium task authorization expired or was already used. Start again.',
      task_already_submitted: 'This task has already been submitted for review.',
      task_not_in_progress: 'Start this task before submitting your work.',
      invalid_submission: 'The task submission is invalid.',
    };
    const code = String(result?.code || 'TASK_ACTION_REJECTED');
    throw taskError(code === 'challenge_expired' ? 409 : 400, messages[code] || 'The task action was rejected.', code);
  }
  if (action === 'read') {
    return {
      status: 'read',
      taskProgress: await listConcordiumTaskProgress(account, tag),
    };
  }
  return result.progress;
}

export async function listConcordiumTaskProgress(accountInput, tagInput) {
  const account = normalizeIdentityAccount(accountInput);
  const tag = normalizeIdentitySubject(normalizeTag(tagInput));
  const query = new URLSearchParams({
    select: 'task_id,status,submission_deliverable,started_at,submitted_at',
    concordium_account: `eq.${account}`,
    subject_ref: `eq.${tag}`,
    order: 'updated_at.desc',
  });
  const rows = await supabase(`concordium_task_participation?${query.toString()}`);
  return Object.fromEntries((Array.isArray(rows) ? rows : []).map((row) => [row.task_id, {
    taskId: row.task_id,
    status: row.status,
    submissionDeliverable: row.submission_deliverable,
    startedAt: row.started_at,
    submittedAt: row.submitted_at,
  }]));
}
