const TASKS_API = '/api/concordium/tasks';
const TAG_ELIGIBILITY_API = '/api/concordium/sponsored-transaction?operation=tag_eligibility';

function mapTask(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    categoryLabel: row.category_label || row.categoryLabel,
    creatorTag: row.creator_tag || row.creatorTag,
    deliverable: row.deliverable,
    rewardAmount: Number(row.rewardAmount || row.reward_amount || row.rewardUSDC || row.reward_usdc || 0),
    rewardToken: row.rewardToken || row.reward_token || 'USDT',
    rewardUSDC: Number(row.reward_usdc || row.rewardUSDC || 0),
    rewardNGN: row.reward_ngn || row.rewardNGN,
    points: Number(row.points || 0),
    deadline: row.deadline_label || row.deadline || 'Open until filled',
    status: row.status || 'open',
    escrowStatus: row.escrow_status || row.escrowStatus || 'Not verified on Concordium',
    escrowContract: row.escrow_contract || null,
    escrowTxHash: row.escrow_tx_hash || row.escrowTxHash || null,
    assignedWorkerTag: row.assigned_worker_tag || row.assignedWorkerTag || null,
    assignedWorkerAddress: row.assigned_worker_address || row.assignedWorkerAddress || null,
    submissionDeliverable: row.submission_deliverable || row.submissionDeliverable || null,
    payoutHash: row.payout_hash || row.payoutHash || null,
    payoutDelivered: row.payout_delivered || row.payoutDelivered || null,
    payoutToken: row.payout_token || row.payoutToken || null,
    sourceChainId: Number(row.chain_id || row.chainId || 0),
    createdAt: row.created_at || row.createdAt || Date.now(),
  };
}

async function readJson(response, fallback) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok !== true) {
    throw new Error(payload?.error || `${fallback} (HTTP ${response.status}).`);
  }
  return payload;
}

async function postTaskAction(body) {
  const response = await fetch(TASKS_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
  });
  return readJson(response, 'Concordium task request failed');
}

/** Reads the shared task catalog; task progress is only returned after a signed wallet request. */
export async function listConcordiumTasks() {
  const response = await fetch(`${TASKS_API}?operation=catalog`, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  const payload = await readJson(response, 'Could not load the Concordium task catalog');
  if (!Array.isArray(payload.tasks)) throw new Error('The shared task catalog returned an invalid response.');
  return { tasks: payload.tasks.map(mapTask), progress: {} };
}

export async function getConcordiumTaskIdentity(account, tag, { signal } = {}) {
  const query = new URLSearchParams({ account: String(account || ''), tag: String(tag || '') });
  const response = await fetch(`${TAG_ELIGIBILITY_API}&${query.toString()}`, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  });
  const payload = await readJson(response, 'Could not check Concordium ID task eligibility');
  return {
    eligible: payload.registered === true && payload.verified === true,
    registered: payload.registered === true,
    verified: payload.verified === true,
    error: payload.error || null,
    tag: payload.tag,
    accountAddress: payload.accountAddress,
  };
}

async function signPreparedAction({ connection, account, action, taskId, tag, submission = '' }) {
  if (!connection || typeof connection.signMessage !== 'function') {
    throw new Error('Connect Concordium Wallet to authorize this task action.');
  }
  const prepared = await postTaskAction({
    operation: 'prepare',
    action,
    taskId,
    account,
    tag,
    ...(action === 'submit' ? { submission } : {}),
  });
  let signature;
  try {
    signature = await connection.signMessage(account, {
      type: 'StringMessage',
      value: prepared.message,
    });
  } catch (error) {
    if (error?.message?.toLowerCase()?.includes('reject')) {
      throw new Error('Task authorization was rejected in Concordium Wallet.');
    }
    throw error;
  }
  const result = await postTaskAction({
    operation: 'execute',
    action,
    taskId,
    account,
    tag,
    challenge: prepared.challenge,
    ...(action === 'submit' ? { submission } : {}),
    signature,
  });
  return result.progress;
}

export function startConcordiumTask({ connection, account, tag, taskId }) {
  return signPreparedAction({ connection, account, action: 'start', taskId, tag });
}

export function submitConcordiumTask({ connection, account, tag, taskId, submission }) {
  return signPreparedAction({ connection, account, action: 'submit', taskId, tag, submission });
}

export async function loadConcordiumTaskProgress({ connection, account, tag }) {
  const result = await signPreparedAction({
    connection,
    account,
    action: 'read',
    taskId: 'catalog',
    tag,
  });
  return result?.taskProgress || {};
}
