import { createHash } from 'node:crypto';
import {
  applyCors,
  databaseRpc,
  normalizeAccount,
  normalizeTag,
  parseBody,
  send,
} from '../../../server/concordium/_claim-common.js';
import { getResolverV2TagRecord } from '../../../server/concordium/_claim-v2-common.js';

export default async function handler(req, res) {
  const originAllowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!originAllowed) return send(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });

  try {
    const body = parseBody(req.body);
    const tag = normalizeTag(body.tag);
    const controller = normalizeAccount(body.controller);
    const identityType = String(body.identityType || '').trim().toLowerCase();
    if (identityType !== 'human' && identityType !== 'agent') {
      return send(res, 400, { ok: false, error: 'Choose a human or agent tag.' });
    }
    const transactionHash = String(body.transactionHash || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(transactionHash)) {
      return send(res, 400, { ok: false, error: 'The Concordium transaction hash is invalid.' });
    }

    const record = await getResolverV2TagRecord(tag);
    if (
      !record ||
      record.controller !== controller ||
      record.recipient !== controller ||
      record.identityType !== identityType
    ) {
      return send(res, 409, {
        ok: false,
        error: 'The V2 resolver has not confirmed this tag, account, and identity type yet.',
      });
    }

    const finalized = await databaseRpc('concordium_finalize_tag_claim', {
      p_tag: tag,
      p_account_address: controller,
      p_identity_id_hash: createHash('sha256')
        .update('nairatag:concordium-account:' + controller, 'utf8')
        .digest('hex'),
      p_tx_hash: transactionHash,
      p_identity_type: identityType,
    });
    if (finalized !== true) {
      return send(res, 409, { ok: false, error: 'The on-chain claim is confirmed, but its shared record could not be finalized. Retry record sync.' });
    }

    const rewardId = identityType === 'agent'
      ? await databaseRpc('concordium_agent_tag_claim_reward_id', {
        p_tag: tag,
        p_account_address: controller,
        p_tx_hash: transactionHash,
      })
      : null;

    return send(res, 200, {
      ok: true,
      tag: '₦' + tag.toUpperCase(),
      cleanTag: tag,
      accountAddress: controller,
      identityType,
      resolverVersion: 'v2',
      ntagRewardId: rewardId || null,
      ntagRewardAmount: rewardId ? '10' : null,
      network: 'Concordium Testnet',
      transactionHash,
      explorerUrl: 'https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=' + encodeURIComponent(transactionHash),
    });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium V2 claim confirm]', error?.message || 'unknown error');
    return send(res, status, {
      ok: false,
      error: status >= 500 ? 'The Concordium V2 claim record could not be synchronized yet.' : error.message,
    });
  }
}
