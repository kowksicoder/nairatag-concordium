import { applyCors, normalizeAccount, normalizeTag, parseBody, send } from '../../server/concordium/_claim-common.js';
import { confirmNativeAgentRegistration } from '../../server/concordium/_agent-tag-registry.js';

export default async function handler(req, res) {
  const originAllowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!originAllowed) return send(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });

  try {
    const body = parseBody(req.body);
    const tag = normalizeTag(body.tag);
    const accountAddress = normalizeAccount(body.accountAddress);
    const transactionHash = String(body.transactionHash || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(transactionHash)) {
      return send(res, 400, { ok: false, error: 'The Concordium registration transaction hash is invalid.' });
    }

    const result = await confirmNativeAgentRegistration({ tag, accountAddress, transactionHash });
    return send(res, 200, {
      ok: true,
      status: 'registered',
      tag: '₦' + result.tag.toUpperCase(),
      accountAddress: result.accountAddress,
      agentUri: result.agentUri,
      tokenId: result.tokenId,
      badge: result.badge,
      registry: '12802.0',
      transactionHash,
      explorerUrl: 'https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=' + encodeURIComponent(transactionHash),
    });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium agent registration confirm]', error?.message || 'unknown error');
    return send(res, status, {
      ok: false,
      status: status === 202 ? 'indexing' : undefined,
      error: status >= 500
        ? 'The Concordium Agent Registry has not confirmed this registration yet.'
        : error.message,
    });
  }
}
