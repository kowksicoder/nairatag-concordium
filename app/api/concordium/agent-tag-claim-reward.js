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
  return respond(res, 409, {
    ok: false,
    code: 'OWNER_REVIEW_REQUIRED',
    error: 'Sponsored NTAG reward minting is paused until the owner-review and signing flow is implemented.',
  });
}
