const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const ALLOWED_ORIGINS = new Set([
  'https://concordium.nairatag.ng',
  'https://www.concordium.nairatag.ng',
  'https://nairatag-concordium-hazel.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
]);
const BASE58_BADGE = /^[1-9A-HJ-NP-Za-km-z]{10,64}$/;
const CLEAN_TAG = /^[a-z0-9]+(?:_?[a-z0-9]+)*$/;

function respond(res, status, body) {
  return res.status(status).json(body);
}

function formatAtomic(value, decimals) {
  const amount = BigInt(value);
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? whole.toString() + '.' + fraction : whole.toString();
}

async function readSupabase(path) {
  if (!SUPABASE_URL || !SUPABASE_KEY) throw new Error('NTAG reward storage is unavailable.');
  const response = await fetch(new URL('/rest/v1/' + path, SUPABASE_URL), {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + SUPABASE_KEY,
      Accept: 'application/json',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('NTAG reward storage is unavailable.');
  return response.json();
}

export default async function handler(req, res) {
  const origin = String(req.headers?.origin || '');
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (origin && !ALLOWED_ORIGINS.has(origin)) return respond(res, 403, { ok: false, error: 'Origin not allowed.' });
  if (req.method !== 'GET') return respond(res, 405, { ok: false, error: 'Method not allowed.' });

  const badge = String(req.query?.badge || '').trim();
  const tag = String(req.query?.tag || '').trim().replace(/^[₦$@#]/, '').toLowerCase();
  if ((!badge && !tag) || (badge && !BASE58_BADGE.test(badge)) || (tag && (tag.length < 3 || tag.length > 32 || !CLEAN_TAG.test(tag)))) {
    return respond(res, 400, { ok: false, error: 'Provide a valid Concordium agent tag or registry badge.' });
  }

  try {
    const configs = await readSupabase(
      'concordium_ntag_config?select=network,token_id,token_decimals,issuance_started_at&singleton=eq.true&limit=1',
    );
    const config = Array.isArray(configs) ? configs[0] : null;
    if (!config || config.network !== 'testnet' || !config.token_id || !config.issuance_started_at) {
      return respond(res, 200, {
        ok: true,
        status: 'not-issued',
        badge,
        amount: null,
        rewardCount: 0,
      });
    }

    const rewardQueries = [];
    if (tag) {
      rewardQueries.push(readSupabase(
        'concordium_agent_tag_claim_rewards?select=amount_atomic,transaction_hash&clean_tag=eq.' + encodeURIComponent(tag) +
        '&status=eq.minted&minted_at=not.is.null&transaction_hash=not.is.null&order=minted_at.asc',
      ));
    }
    if (badge) {
      rewardQueries.push(readSupabase(
        'concordium_ntag_rewards?select=amount_atomic,transaction_hash&beneficiary_type=eq.agent' +
        '&beneficiary_id=eq.' + encodeURIComponent(badge) +
        '&status=eq.minted&minted_at=not.is.null&transaction_hash=not.is.null&order=minted_at.asc',
      ));
    }
    const rewardGroups = await Promise.all(rewardQueries);
    if (rewardGroups.some((group) => !Array.isArray(group))) throw new Error('NTAG reward storage is unavailable.');
    const rewards = rewardGroups.flat();

    const decimals = Number(config.token_decimals);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
      throw new Error('NTAG token precision is unavailable.');
    }

    const totalAtomic = rewards.reduce((total, reward) => {
      if (!/^[0-9]+$/.test(String(reward.amount_atomic))) throw new Error('NTAG reward record is invalid.');
      if (!/^[0-9a-f]{64}$/i.test(String(reward.transaction_hash || ''))) throw new Error('NTAG reward finality record is invalid.');
      return total + BigInt(reward.amount_atomic);
    }, 0n);

    return respond(res, 200, {
      ok: true,
      status: 'ready',
      ...(badge ? { badge } : {}),
      ...(tag ? { tag } : {}),
      tokenId: config.token_id,
      decimals,
      amount: formatAtomic(totalAtomic, decimals),
      rewardCount: rewards.length,
    });
  } catch {
    return respond(res, 503, {
      ok: false,
      status: 'unavailable',
      error: 'Finalized NTAG reward data is unavailable.',
    });
  }
}
