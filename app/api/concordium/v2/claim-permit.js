import { createHash } from 'node:crypto';
import {
  applyCors,
  claimExpiry,
  claimRequesterHash,
  claimConflictMessage,
  claimConflictStatus,
  databaseRpc,
  normalizeAccount,
  normalizeTag,
  parseBody,
  randomPermitNonce,
  RESOLVER_NETWORK,
  send,
} from '../../../server/concordium/_claim-common.js';
import { createV2ClaimPermit } from '../../../server/concordium/_claim-v2-common.js';

export default async function handler(req, res) {
  const originAllowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!originAllowed) return send(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });

  try {
    const body = parseBody(req.body);
    if (String(process.env.CONCORDIUM_RESOLVER_V3_INDEX || '').trim()) {
      return send(res, 409, {
        ok: false,
        error: 'This deployment is using the Concordium V3 resolver for new tag claims. Refresh the app and check its resolver configuration.',
      });
    }
    if (body.action === 'availability') {
      const tag = normalizeTag(body.tag);
      const controller = normalizeAccount(body.controller);
      const identityType = String(body.identityType || '').trim().toLowerCase();
      if (identityType !== 'human' && identityType !== 'agent') {
        return send(res, 400, { ok: false, error: 'Choose a human or agent tag.' });
      }
      const status = await databaseRpc('concordium_check_tag_claim_v2', {
        p_tag: tag,
        p_account_address: controller,
        p_identity_type: identityType,
        p_requester_hash: claimRequesterHash(req),
      });
      if (!status || typeof status.ok !== 'boolean') {
        return send(res, 503, { ok: false, error: 'Concordium could not check claim eligibility.' });
      }
      const code = status.code || (status.ok ? 'available' : 'claim_unavailable');
      return send(res, 200, {
        ok: true,
        available: status.ok,
        code,
        error: status.ok ? null : claimConflictMessage(code),
        message: code === 'pending_same_claim'
          ? 'Your previous attempt is still reserved for this account. You can safely retry.'
          : null,
      });
    }
    if (body.action && body.action !== 'permit') {
      return send(res, 400, { ok: false, error: 'Unsupported claim operation.' });
    }
    const tag = normalizeTag(body.tag);
    const controller = normalizeAccount(body.controller);
    const identityType = String(body.identityType || '').trim().toLowerCase();
    if (identityType !== 'human' && identityType !== 'agent') {
      return send(res, 400, { ok: false, error: 'Choose a human or agent tag.' });
    }
    const identityIdHash = createHash('sha256')
      .update('nairatag:concordium-account:' + controller, 'utf8')
      .digest('hex');
    const nonce = randomPermitNonce();
    const expiresAt = claimExpiry();
    const authorization = createV2ClaimPermit(tag, controller, identityType, nonce, expiresAt);
    const reserved = await databaseRpc('concordium_reserve_tag_claim_detailed', {
      p_tag: tag,
      p_account_address: controller,
      p_identity_id_hash: identityIdHash,
      p_nonce: nonce,
      p_expires_at: new Date(expiresAt).toISOString(),
      p_requester_hash: claimRequesterHash(req),
      p_identity_type: identityType,
    });
    if (!reserved || reserved.ok !== true) {
      const code = reserved?.code || 'claim_unavailable';
      return send(res, claimConflictStatus(code), {
        ok: false,
        code,
        error: claimConflictMessage(code),
      });
    }
    return send(res, 200, {
      ok: true,
      operation: 'claim',
      identityType,
      resolverVersion: 'v2',
      network: 'Concordium Testnet',
      resolverNetwork: RESOLVER_NETWORK,
      ...authorization,
      expiresAt: new Date(expiresAt).toISOString(),
    });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium V2 claim permit]', error?.message || 'unknown error');
    return send(res, status, {
      ok: false,
      error: status >= 500 ? 'Concordium V2 tag claiming is temporarily unavailable.' : error.message,
    });
  }
}
