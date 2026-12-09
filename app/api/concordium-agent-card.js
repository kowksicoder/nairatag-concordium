import { randomUUID } from 'node:crypto';
import { AccountAddress } from '@concordium/web-sdk';
import { getResolverV3TagRecord } from '../server/concordium/_claim-v3-common.js';
import { getTagIdentityVerificationStatus } from '../server/concordium/_identity-proof.js';

const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const CLEAN_TAG = /^[a-z0-9]+(?:_?[a-z0-9]+)*$/;

function normalizeTag(value) {
  const tag = String(value || '').trim().replace(/^[₦$@#]/, '').toLowerCase();
  if (tag.length < 3 || tag.length > 32 || !CLEAN_TAG.test(tag)) throw new Error('Enter a valid NairaTag.');
  return tag;
}

function a2aError(res, id, code, message) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
}

async function handleA2AMessage(req, res, recipientTag) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, A2A-Version');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!String(req.headers?.['content-type'] || '').toLowerCase().includes('application/json')) {
    return res.status(415).json({ error: 'A2A requests must use application/json.' });
  }
  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    if (!body || typeof body !== 'object' || JSON.stringify(body).length > 16384) throw new Error();
  } catch {
    return res.status(400).json({ error: 'The A2A request is invalid or too large.' });
  }
  const id = body.id;
  if (body.jsonrpc !== '2.0' || !['message/send', 'SendMessage'].includes(body.method) || !body.params?.message) {
    return a2aError(res, id, -32600, 'This agent supports A2A message/send requests.');
  }

  try {
    const message = body.params.message;
    const dataPart = Array.isArray(message.parts)
      ? message.parts.find((part) => part?.kind === 'data' && part.data?.type === 'nairatag.swap.offer.v1')
      : null;
    const offer = dataPart?.data;
    if (message.role !== 'user' || !offer) {
      return a2aError(res, id, -32602, 'Send a nairatag.swap.offer.v1 data part to this agent.');
    }

    const senderTag = normalizeTag(offer.senderTag);
    const toTag = normalizeTag(offer.recipientTag);
    const asset = String(offer.asset || '').toUpperCase();
    const amount = String(offer.amount || '').trim();
    if (toTag !== recipientTag || !['CCD', 'USDT', 'NTAG'].includes(asset)
      || !/^(?:0|[1-9]\d*)(?:\.\d{1,12})?$/.test(amount) || Number(amount) <= 0) {
      return a2aError(res, id, -32602, 'The payment offer does not match this agent or a supported amount.');
    }
    if (!String(process.env.CONCORDIUM_RESOLVER_V3_INDEX || '').trim()) {
      return a2aError(res, id, -32010, 'The Concordium Testnet resolver is not configured.');
    }

    const senderRecord = await getResolverV3TagRecord(senderTag);
    const recipientRecord = await getResolverV3TagRecord(recipientTag);
    const senderAddress = senderRecord?.recipient;
    const recipientAddress = recipientRecord?.recipient;
    if (!senderAddress || !recipientAddress || !offer.senderAccount
      || AccountAddress.toBase58(AccountAddress.fromBase58(offer.senderAccount)) !== senderAddress) {
      return a2aError(res, id, -32010, 'The sender or recipient tag is not linked to the offered Concordium accounts.');
    }

    const [senderIdentity, recipientIdentity] = await Promise.all([
      getTagIdentityVerificationStatus({ tag: senderTag, accountAddress: senderAddress }),
      getTagIdentityVerificationStatus({ tag: recipientTag, accountAddress: recipientAddress }),
    ]);
    if (!senderIdentity.registered || !senderIdentity.verified || !recipientIdentity.registered || !recipientIdentity.verified) {
      return a2aError(res, id, -32010, 'Both tags need an active Agent Registry badge and Concordium ID owner proof before A2A settlement.');
    }

    const now = new Date().toISOString();
    const taskId = randomUUID();
    const contextId = String(message.contextId || randomUUID());
    return res.status(200).json({
      jsonrpc: '2.0',
      id: id ?? null,
      result: {
        task: {
          kind: 'task',
          id: taskId,
          contextId,
          status: { state: 'completed', timestamp: now },
          artifacts: [{
            artifactId: randomUUID(),
            name: 'nairatag.swap.preflight.v1',
            parts: [{
              kind: 'data',
              data: {
                type: 'nairatag.swap.preflight.v1',
                network: 'Concordium Testnet',
                status: 'verified_wallet_signature_required',
                senderTag,
                recipientTag,
                senderAccount: senderAddress,
                recipientAccount: recipientAddress,
                senderBadge: senderIdentity.badge,
                recipientBadge: recipientIdentity.badge,
                asset,
                amount,
                settlement: 'Concordium sponsored transaction; sender reviews and signs in wallet',
              },
            }],
          }],
          history: [message],
        },
      },
    });
  } catch (error) {
    console.error('[Concordium A2A payment preflight]', error?.message || 'A2A preflight failed.');
    return a2aError(res, id, -32010, 'This A2A payment offer could not be verified on Concordium Testnet.');
  }
}

export default async function handler(req, res) {
  if (!['GET', 'HEAD', 'POST', 'OPTIONS'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const tag = String(req.query?.tag || '').trim().replace(/^[₦$@#]/, '').toLowerCase();
  if (!CLEAN_TAG.test(tag) || tag.length < 3 || tag.length > 32) {
    return res.status(400).json({ error: 'A valid NairaTag is required.' });
  }
  if (req.method === 'POST' || req.method === 'OPTIONS') return handleA2AMessage(req, res, tag);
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
