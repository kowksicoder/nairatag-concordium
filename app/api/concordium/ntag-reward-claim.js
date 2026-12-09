import { mintHttpError, processConcordiumNtagMint } from '../../server/concordium/_ntag-reward-mint.js';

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

export default async function handler(req, res) {
  const origin = String(req.headers?.origin || '');
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (origin && !ALLOWED_ORIGINS.has(origin)) return respond(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return respond(res, 405, { ok: false, error: 'Method not allowed.' });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const rewardId = String(body?.rewardId || '').trim().toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(rewardId)) {
      return respond(res, 400, { ok: false, error: 'A valid NTAG reward reference is required.' });
    }

    const result = await processConcordiumNtagMint(rewardId, req);
    const explorerUrl = result.transactionHash
      ? `https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=${encodeURIComponent(result.transactionHash)}`
      : null;
    if (result.status === 'minted') {
      return respond(res, 200, {
        ok: true,
        status: 'minted',
        rewardId: result.rewardId,
        transactionHash: result.transactionHash,
        recipient: result.recipient,
        explorerUrl,
        message: 'NTAG reward minted and transferred. The project sponsor paid the CCD transaction fee.',
      });
    }
    if (result.status === 'pending' || result.status === 'queued') {
      return respond(res, 202, {
        ok: true,
        status: result.status,
        rewardId,
        transactionHash: result.transactionHash || null,
        explorerUrl,
        message: result.status === 'pending'
          ? 'The sponsored NTAG transaction is submitted and awaiting Testnet finality.'
          : 'The verified NTAG reward is queued for sponsored minting. The user does not pay CCD fees.',
      });
    }
    if (result.status === 'failed') {
      return respond(res, 409, {
        ok: false,
        status: 'failed',
        rewardId: result.rewardId,
        transactionHash: result.transactionHash,
        explorerUrl,
        error: 'Concordium rejected the NTAG mint transaction. The reward was not marked as paid.',
      });
    }
    return respond(res, 404, { ok: false, error: 'No eligible NTAG reward was found for this claim.' });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium NTAG mint]', error?.code || 'NTAG_MINT_ERROR');
    return respond(res, status, {
      ok: false,
      code: error?.code || 'CONCORDIUM_NTAG_MINT_ERROR',
      error: status >= 500 ? 'The sponsored NTAG mint service is temporarily unavailable.' : error.message,
    });
  }
}
