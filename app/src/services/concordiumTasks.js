const SHARED_TASKS_API = 'https://nairatag.ng/api/arc-tasks';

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

/** Reads the shared task catalog; it never falls back to browser storage. */
export async function listConcordiumTasks(walletAddress = '') {
  const url = new URL(SHARED_TASKS_API);
  if (walletAddress) url.searchParams.set('wallet', walletAddress);
  const response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  if (!response.ok) throw new Error(`Task catalog returned HTTP ${response.status}.`);
  const payload = await response.json();
  if (!payload?.ok || !Array.isArray(payload.tasks)) {
    throw new Error('The shared task catalog returned an invalid response.');
  }
  return {
    tasks: payload.tasks.map(mapTask),
    progress: payload.progress && typeof payload.progress === 'object' ? payload.progress : {},
  };
}
