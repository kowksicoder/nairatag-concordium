import { createHash } from 'node:crypto';
import {
  applyCors,
  claimRequesterHash,
  claimExpiry,
  createClaimPermit,
  databaseRpc,
  normalizeAccount,
  normalizeTag,
  parseBody,
  randomPermitNonce,
  RESOLVER_NETWORK,
  send,
} from '../../server/concordium/_claim-common.js';

export default async function handler(req, res) {
  const originAllowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!originAllowed) return send(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });

  try {
    if (String(process.env.CONCORDIUM_RESOLVER_V3_INDEX || '').trim()
      || String(process.env.CONCORDIUM_RESOLVER_V2_INDEX || '').trim()) {
      return send(res, 409, {
        ok: false,
        error: 'This deployment is using a newer Concordium resolver for new tag claims. Refresh the app and check its resolver configuration.',
      });
    }
    const body = parseBody(req.body);
    const tag = normalizeTag(body.tag);
    const controller = normalizeAccount(body.controller);
    const identityIdHash = createHash('sha256')
      .update('nairatag:concordium-account:' + controller, 'utf8')
      .digest('hex');
    const nonce = randomPermitNonce();
    const expiresAt = claimExpiry();
    const authorization = createClaimPermit(tag, controller, nonce, expiresAt);

    const reserved = await databaseRpc('concordium_reserve_tag_claim', {
      p_tag: tag,
      p_account_address: controller,
      p_identity_id_hash: identityIdHash,
      p_nonce: nonce,
      p_expires_at: new Date(expiresAt).toISOString(),
      p_requester_hash: claimRequesterHash(req),
    });
    if (reserved !== true) {
      return send(res, 409, {
        ok: false,
        error: 'This NairaTag is claimed or reserved, or this Concordium account already owns a tag.',
      });
    }

    return send(res, 200, {
      ok: true,
      operation: 'claim',
      network: 'Concordium Testnet',
      resolverNetwork: RESOLVER_NETWORK,
      ...authorization,
      expiresAt: new Date(expiresAt).toISOString(),
    });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium claim permit]', error?.message || 'unknown error');
    return send(res, status, {
      ok: false,
      error: status >= 500 ? 'Concordium tag claiming is temporarily unavailable.' : error.message,
    });
  }
}

