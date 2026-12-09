import { createHash } from 'node:crypto';
import {
  applyCors,
  claimExpiry,
  claimRequesterHash,
  claimConflictMessage,
  claimConflictStatus,
  databaseRpc,
  isCanonicalTagAvailable,
  normalizeAccount,
  normalizeTag,
  parseBody,
  randomPermitNonce,
  RESOLVER_NETWORK,
  send,
} from './_claim-common.js';
import { createV3ClaimPermit } from './_claim-v3-common.js';

export default async function handler(req, res) {
  const originAllowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!originAllowed) return send(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });

  try {
    const body = parseBody(req.body);
    if (body.action === 'availability') {
      const tag = normalizeTag(body.tag);
      const controller = normalizeAccount(body.controller);
      const identityType = String(body.identityType || '').trim().toLowerCase();
      if (identityType !== 'human' && identityType !== 'agent') {
        return send(res, 400, { ok: false, error: 'Choose a human or agent tag.' });
      }
      if (!await isCanonicalTagAvailable(tag)) {
        return send(res, 200, {
          ok: true,
          available: false,
          code: 'tag_claimed',
          error: 'This NairaTag is already claimed in the shared NairaTag namespace.',
        });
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
    if (!await isCanonicalTagAvailable(tag)) {
      return send(res, 409, {
        ok: false,
        code: 'tag_claimed',
        error: 'This NairaTag is already claimed in the shared NairaTag namespace.',
      });
    }
    const identityIdHash = createHash('sha256')
      .update('nairatag:concordium-account:' + controller, 'utf8')
      .digest('hex');
    const nonce = randomPermitNonce();
    const expiresAt = claimExpiry();
    const authorization = createV3ClaimPermit(tag, controller, identityType, nonce, expiresAt);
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
      resolverVersion: 'v3',
      network: 'Concordium Testnet',
      resolverNetwork: RESOLVER_NETWORK,
      ...authorization,
      expiresAt: new Date(expiresAt).toISOString(),
    });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium V3 claim permit]', error?.message || 'unknown error');
    return send(res, status, {
      ok: false,
      error: status >= 500 ? 'Concordium V3 tag claiming is temporarily unavailable.' : error.message,
    });
  }
}
