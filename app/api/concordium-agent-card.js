const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const CLEAN_TAG = /^[a-z0-9]+(?:_?[a-z0-9]+)*$/;

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const tag = String(req.query?.tag || '').trim().replace(/^[₦$@#]/, '').toLowerCase();
  if (!CLEAN_TAG.test(tag) || tag.length < 3 || tag.length > 32) {
    return res.status(400).json({ error: 'A valid NairaTag is required.' });
  }
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return res.status(503).json({ error: 'The Concordium Agent Card service is unavailable.' });
  }

  try {
    const query = new URLSearchParams({
      select: 'card_json,card_hash',
      clean_tag: 'eq.' + tag,
      status: 'in.(card_ready,submitted,registered)',
      limit: '1',
    });
    const response = await fetch(new URL('/rest/v1/concordium_agent_tag_registry?' + query.toString(), SUPABASE_URL), {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: 'Bearer ' + SUPABASE_KEY,
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    const rows = await response.json().catch(() => null);
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!response.ok || !row || typeof row.card_json !== 'string' || !/^[0-9a-f]{64}$/.test(row.card_hash || '')) {
      return res.status(response.ok ? 404 : 503).json({ error: 'No published Concordium Agent Card was found for this tag.' });
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.setHeader('ETag', '"' + row.card_hash + '"');
    if (req.method === 'HEAD') return res.status(200).end();
    return res.status(200).send(row.card_json);
  } catch {
    return res.status(503).json({ error: 'The Concordium Agent Card service is temporarily unavailable.' });
  }
}
