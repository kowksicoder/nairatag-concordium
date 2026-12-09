import { verifyHumanProof } from '../../api/concordium/_identity-proof.js';

const ALLOWED_ORIGINS = new Set([
  'https://concordium.nairatag.ng',
  'https://www.concordium.nairatag.ng',
  'https://nairatag-concordium-hazel.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
  ...(process.env.CONCORDIUM_ID_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
]);

export default async function handler(req, res) {
  const origin = String(req.headers?.origin || '');
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (origin && !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed.' });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const result = await verifyHumanProof({
      account: body?.account,
      challenge: body?.challenge,
      badge: body?.badge,
      presentation: body?.presentation,
      signature: body?.signature,
    });
    return res.status(200).json({ ok: true, ...result });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium ID proof]', error?.code || 'ID_PROOF_VERIFY_ERROR');
    return res.status(status).json({
      ok: false,
      code: error?.code || 'CONCORDIUM_ID_PROOF_ERROR',
      error: status >= 500 ? 'Concordium ID proof verification is temporarily unavailable.' : error.message,
    });
  }
}

