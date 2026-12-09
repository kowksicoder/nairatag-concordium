import { createHash } from 'node:crypto';
import {
  databaseRpc,
  normalizeAccount,
  normalizeTag,
  parseBody,
  resolveTagOnTestnet,
  send,
} from '../../server/concordium/_claim-common.js';

const ALLOWED_ORIGINS = new Set([
  'https://concordium.nairatag.ng',
  'https://www.concordium.nairatag.ng',
  'https://nairatag-concordium-hazel.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
  ...(process.env.CONCORDIUM_CLAIM_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
]);

export default async function handler(req, res) {
  const origin = String(req.headers?.origin || '');
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });

  try {
    const body = parseBody(req.body);
    const tag = normalizeTag(body.tag);
    const controller = normalizeAccount(body.controller);
    const transactionHash = String(body.transactionHash || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(transactionHash)) {
      return send(res, 400, { ok: false, error: 'The Concordium transaction hash is invalid.' });
    }

    // Confirm the current on-chain resolver state independently of the browser
    // before the shared claim record is created.
    const resolvedAccount = await resolveTagOnTestnet(tag);
    if (resolvedAccount !== controller) {
      return send(res, 409, { ok: false, error: 'The Concordium resolver has not confirmed this tag for the connected account yet.' });
    }

    const finalized = await databaseRpc('concordium_finalize_tag_claim', {
      p_tag: tag,
      p_account_address: controller,
      p_identity_id_hash: createHash('sha256')
        .update('nairatag:concordium-account:' + controller, 'utf8')
        .digest('hex'),
      p_tx_hash: transactionHash,
    });
    if (finalized !== true) {
      return send(res, 409, { ok: false, error: 'The chain claim is confirmed, but its global NairaTag record could not be finalized. Retry record sync.' });
    }

    return send(res, 200, {
      ok: true,
      tag: '₦' + tag.toUpperCase(),
      cleanTag: tag,
      accountAddress: controller,
      network: 'Concordium Testnet',
      transactionHash,
      explorerUrl: 'https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=' + encodeURIComponent(transactionHash),
    });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium claim confirm]', error?.message || 'unknown error');
    return send(res, status, {
      ok: false,
      error: status >= 500 ? 'The Concordium claim record could not be synchronized yet.' : error.message,
    });
  }
}

