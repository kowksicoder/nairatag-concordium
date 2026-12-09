import { applyCors, send } from '../../server/concordium/_claim-common.js';
import { runConcordiumChat } from '../../server/concordium/_chat.js';

const rateLimitBuckets = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 12;

function isRateLimited(req) {
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const key = forwarded || String(req.headers?.['x-real-ip'] || 'unknown');
  const now = Date.now();
  const previous = rateLimitBuckets.get(key);
  if (!previous || now - previous.start >= RATE_LIMIT_WINDOW_MS) {
    rateLimitBuckets.set(key, { start: now, count: 1 });
    if (rateLimitBuckets.size > 2000) {
      for (const [bucketKey, bucket] of rateLimitBuckets) {
        if (now - bucket.start >= RATE_LIMIT_WINDOW_MS) rateLimitBuckets.delete(bucketKey);
      }
    }
    return false;
  }
  previous.count += 1;
  return previous.count > RATE_LIMIT_MAX_REQUESTS;
}

function parseBody(body) {
  if (body && typeof body === 'object') {
    if (JSON.stringify(body).length > 32000) {
      throw Object.assign(new Error('Chat request is too large.'), { status: 413 });
    }
    return body;
  }
  if (typeof body !== 'string' || body.length > 32000) {
    throw Object.assign(new Error('Invalid chat request.'), { status: 400 });
  }
  try { return JSON.parse(body); }
  catch { throw Object.assign(new Error('Invalid chat request.'), { status: 400 }); }
}

export default async function handler(req, res) {
  const originAllowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!originAllowed) return send(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });
  if (isRateLimited(req)) return send(res, 429, { ok: false, code: 'CHAT_RATE_LIMITED', error: 'Too many chat requests. Wait a minute and try again.' });
  if (!String(req.headers?.['content-type'] || '').toLowerCase().includes('application/json')) {
    return send(res, 415, { ok: false, error: 'Send a JSON request.' });
  }

  try {
    const body = parseBody(req.body);
    const result = await runConcordiumChat({
      messages: body.messages,
      account: body.account,
      tag: body.tag,
      recentReceipts: body.recentReceipts,
    });
    return send(res, 200, { ok: true, ...result });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium chat]', error?.code || 'CONCORDIUM_CHAT_ERROR');
    return send(res, status, {
      ok: false,
      code: error?.code || 'CONCORDIUM_CHAT_ERROR',
      error: status >= 500 && !error?.code ? 'Concordium Chat could not complete this request.' : error.message,
    });
  }
}
