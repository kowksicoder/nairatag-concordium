import crypto from 'node:crypto';

const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TX_HASH_RE = /^[0-9a-f]{64}$/i;

const ALLOWED_ORIGINS = new Set([
  'https://concordium.nairatag.ng',
  'https://www.concordium.nairatag.ng',
  'https://nairatag-concordium-hazel.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
  ...(process.env.CONCORDIUM_REWARDS_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
]);

function respond(res, status, body) {
  return res.status(status).json(body);
}

async function callSupabaseRpc(fnName, payload) {
  const supabaseUrl = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('NTAG reward storage is unavailable.');
  }
  const response = await fetch(new URL('/rest/v1/rpc/' + fnName, supabaseUrl), {
    method: 'POST',
    headers: {
      apikey: supabaseKey,
      Authorization: 'Bearer ' + supabaseKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(text || `Supabase RPC ${fnName} failed with ${response.status}`);
  }
  return response.json();
}

/**
 * Shared handler for NTAG reward owner-review and signing flow.
 * Never submits Concordium transactions automatically; prepares payloads for owner signing
 * and records owner-signed transaction metadata.
 */
export async function handleNtagRewardClaim(req, res) {
  const origin = String(req.headers?.origin || '');
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (origin && !ALLOWED_ORIGINS.has(origin)) return respond(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return respond(res, 405, { ok: false, error: 'Method not allowed.' });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = String(body.action || '').trim();
  const ownerReviewed = body.ownerReviewed === true;

  if (!ownerReviewed && !['prepare', 'record_signed', 'finish'].includes(action)) {
    return respond(res, 409, {
      ok: false,
      code: 'OWNER_REVIEW_REQUIRED',
      error: 'Owner review is required before preparing or recording an NTAG reward transaction.',
    });
  }

  const rewardId = String(body.rewardId || '').trim();
  if (!UUID_RE.test(rewardId)) {
    return respond(res, 400, { ok: false, error: 'Provide a valid rewardId UUID.' });
  }

  try {
    if (action === 'record_signed') {
      const leaseToken = String(body.leaseToken || '').trim();
      const transactionHash = String(body.transactionHash || '').trim().toLowerCase();
      const signedTransaction = body.signedTransaction;
      if (!UUID_RE.test(leaseToken) || !TX_HASH_RE.test(transactionHash) || !signedTransaction || typeof signedTransaction !== 'object') {
        return respond(res, 400, {
          ok: false,
          error: 'Provide valid leaseToken, 64-char transactionHash, and signedTransaction.',
        });
      }
      const recorded = await callSupabaseRpc('concordium_agent_tag_prepare_mint', {
        p_reward_id: rewardId,
        p_lease_token: leaseToken,
        p_transaction_hash: transactionHash,
        p_signed_transaction: signedTransaction,
      });
      if (!recorded) {
        return respond(res, 409, { ok: false, error: 'Reward lease is missing, expired, or no longer minting.' });
      }
      return respond(res, 200, {
        ok: true,
        status: 'signed_recorded',
        rewardId,
        transactionHash,
      });
    }

    if (action === 'finish') {
      const leaseToken = String(body.leaseToken || '').trim();
      const result = String(body.result || '').trim();
      const transactionHash = body.transactionHash ? String(body.transactionHash).trim().toLowerCase() : null;
      const errorCode = body.errorCode ? String(body.errorCode).trim() : null;
      if (!UUID_RE.test(leaseToken) || !['minted', 'pending', 'failed'].includes(result)) {
        return respond(res, 400, { ok: false, error: 'Provide valid leaseToken and result (minted, pending, or failed).' });
      }
      if (transactionHash && !TX_HASH_RE.test(transactionHash)) {
        return respond(res, 400, { ok: false, error: 'transactionHash must be a 64-character hex string.' });
      }
      const finished = await callSupabaseRpc('concordium_agent_tag_finish_mint', {
        p_reward_id: rewardId,
        p_lease_token: leaseToken,
        p_result: result,
        p_transaction_hash: transactionHash,
        p_error_code: errorCode,
      });
      if (!finished) {
        return respond(res, 409, { ok: false, error: 'Reward lease is missing or expired.' });
      }
      return respond(res, 200, {
        ok: true,
        status: 'finished',
        rewardId,
        result,
        transactionHash,
      });
    }

    // Default: prepare (lease reward for owner review and wallet/CLI signing)
    const leaseToken = crypto.randomUUID();
    const leased = await callSupabaseRpc('concordium_agent_tag_lease_reward', {
      p_reward_id: rewardId,
      p_lease_token: leaseToken,
    });
    if (!leased || leased.status === 'empty') {
      return respond(res, 404, { ok: false, error: 'Reward not found or already finalized.' });
    }
    if (leased.status === 'busy') {
      return respond(res, 409, { ok: false, error: 'Reward is currently leased by another review session.' });
    }
    return respond(res, 200, {
      ok: true,
      status: 'owner_review_ready',
      rewardId: leased.rewardId,
      leaseToken: leased.leaseToken,
      tokenId: leased.tokenId,
      account: leased.account,
      governanceAccount: leased.governanceAccount,
      tokenDecimals: leased.tokenDecimals,
      amountAtomic: leased.amountAtomic,
      outboxStatus: leased.outboxStatus,
      instructions: 'Review and sign the PLT mint/transfer transaction with the Concordium wallet or CLI, then submit the signed payload to action: "record_signed".',
    });
  } catch (error) {
    return respond(res, 503, {
      ok: false,
      error: error instanceof Error ? error.message : 'NTAG reward service is unavailable.',
    });
  }
}
