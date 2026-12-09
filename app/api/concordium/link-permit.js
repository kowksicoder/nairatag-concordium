import {
  AccountAddress,
  ConcordiumGRPCWebClient,
  ContractAddress,
  ContractName,
  deserializeSchemaType,
  Energy,
  EntrypointName,
  getUpdateContractParameterSchema,
  serializeSchemaType,
  serializeTypeValue,
} from '@concordium/web-sdk';
import { createHash, createPrivateKey, createPublicKey, randomBytes, verify as verifySignature, sign as signBytes } from 'node:crypto';
import { RESOLVER_MODULE_SCHEMA_BASE64 } from '../../server/concordium/_resolver-schema.js';

const PRIVY_APP_ID = process.env.PRIVY_APP_ID || process.env.VITE_PRIVY_APP_ID || '';
const PRIVY_APP_SECRET = process.env.PRIVY_APP_SECRET || '';
const PRIVY_JWKS_URL = process.env.PRIVY_JWKS_URL || (PRIVY_APP_ID
  ? 'https://auth.privy.io/api/v1/apps/' + PRIVY_APP_ID + '/jwks.json'
  : '');
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const ALLOWED_ORIGINS = new Set([
  'https://concordium.nairatag.ng',
  'https://www.concordium.nairatag.ng',
  'https://nairatag-concordium-hazel.vercel.app',
  'http://localhost:5173',
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
]);
const RESOLVER_DOMAIN = 'nairatag.concordium.tag-link.v1';
const RESOLVER_NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const MAX_PERMITS_PER_HOUR = 5;

let jwksCache = { keys: [], expiresAt: 0 };
let schemaCache;

function send(res, status, body) {
  return res.status(status).json(body);
}

function normalizeTag(raw) {
  let tag = String(raw || '').trim();
  if (tag.startsWith('₦')) tag = tag.slice(1);
  if (tag.length < 3 || tag.length > 32 || !/^[A-Za-z0-9]+(?:_?[A-Za-z0-9]+)*$/.test(tag)) {
    throw Object.assign(new Error('Enter a valid 3–32 character NairaTag.'), { status: 400 });
  }
  return tag.toLowerCase();
}

function normalizeAccount(raw) {
  try {
    return AccountAddress.toBase58(AccountAddress.fromBase58(String(raw || '').trim()));
  } catch {
    throw Object.assign(new Error('Enter a valid Concordium Testnet account address.'), { status: 400 });
  }
}

async function loadJwks() {
  const now = Date.now();
  if (jwksCache.expiresAt > now && jwksCache.keys.length) return jwksCache.keys;
  if (!PRIVY_JWKS_URL) throw Object.assign(new Error('Privy verification is not configured.'), { status: 503 });
  let response;
  try {
    response = await fetch(PRIVY_JWKS_URL, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw Object.assign(new Error('Privy verification is temporarily unavailable.'), { status: 503 });
  }
  if (!response.ok) throw Object.assign(new Error('Privy verification is temporarily unavailable.'), { status: 503 });
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.keys) || !body.keys.length) {
    throw Object.assign(new Error('Privy verification returned an invalid key set.'), { status: 503 });
  }
  jwksCache = { keys: body.keys, expiresAt: now + 5 * 60 * 1000 };
  return jwksCache.keys;
}

async function verifyPrivyAccessToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || token.length > 8192) {
    throw Object.assign(new Error('Sign in with Privy before linking your tag.'), { status: 401 });
  }

  let header;
  let claims;
  let signature;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    signature = Buffer.from(parts[2], 'base64url');
  } catch {
    throw Object.assign(new Error('Privy sign-in token is invalid.'), { status: 401 });
  }

  if (header.alg !== 'ES256' || typeof header.kid !== 'string') {
    throw Object.assign(new Error('Privy sign-in token is invalid.'), { status: 401 });
  }

  const jwks = await loadJwks();
  const jwk = jwks.find((key) => key.kid === header.kid && key.kty === 'EC' && key.crv === 'P-256');
  if (!jwk) throw Object.assign(new Error('Privy sign-in token is invalid or expired.'), { status: 401 });

  let valid = false;
  try {
    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    valid = verifySignature('sha256', Buffer.from(parts[0] + '.' + parts[1]), {
      key: publicKey,
      dsaEncoding: 'ieee-p1363',
    }, signature);
  } catch {
    valid = false;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    !valid ||
    claims.iss !== 'privy.io' ||
    !PRIVY_APP_ID ||
    !audience.includes(PRIVY_APP_ID) ||
    typeof claims.sub !== 'string' ||
    !claims.sub.startsWith('did:privy:') ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= nowSeconds ||
    (Number.isFinite(claims.iat) && claims.iat > nowSeconds + 60)
  ) {
    throw Object.assign(new Error('Privy sign-in token is invalid or expired.'), { status: 401 });
  }
  return claims;
}

async function fetchPrivyUser(privyId) {
  if (!PRIVY_APP_ID || !PRIVY_APP_SECRET) {
    throw Object.assign(new Error('Privy server verification is not configured.'), { status: 503 });
  }
  let response;
  try {
    response = await fetch('https://auth.privy.io/api/v1/users/' + encodeURIComponent(privyId), {
      headers: {
        Authorization: 'Basic ' + Buffer.from(PRIVY_APP_ID + ':' + PRIVY_APP_SECRET).toString('base64'),
        'privy-app-id': PRIVY_APP_ID,
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw Object.assign(new Error('Privy account verification is temporarily unavailable.'), { status: 503 });
  }
  if (!response.ok) throw Object.assign(new Error('Privy account verification is temporarily unavailable.'), { status: 503 });
  const payload = await response.json().catch(() => null);
  const user = payload?.user || payload;
  if (user?.id !== privyId || !Array.isArray(user.linked_accounts)) {
    throw Object.assign(new Error('Privy account could not be verified.'), { status: 401 });
  }
  return user;
}

async function loadSchema() {
  if (schemaCache) return schemaCache;
  const bytes = Buffer.from(RESOLVER_MODULE_SCHEMA_BASE64, 'base64');
  if (bytes.length < 3 || bytes[0] !== 255 || bytes[1] !== 255) {
    throw Object.assign(new Error('The resolver module schema is invalid.'), { status: 503 });
  }
  schemaCache = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return schemaCache;
}

function arrayBufferOf(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function resolverConfig() {
  const indexText = process.env.CONCORDIUM_RESOLVER_INDEX;
  const subindexText = process.env.CONCORDIUM_RESOLVER_SUBINDEX || '0';
  const index = Number(indexText);
  const subindex = Number(subindexText);
  const expectedPublicKey = String(process.env.CONCORDIUM_RESOLVER_ATTESTOR_PUBLIC_KEY || '').toLowerCase();
  const privateKeyPem = String(process.env.CONCORDIUM_RESOLVER_ATTESTOR_PRIVATE_KEY_PEM || '').replace(/\\n/g, '\n');

  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(subindex) || subindex < 0) {
    throw Object.assign(new Error('The Concordium resolver contract is not configured.'), { status: 503 });
  }
  if (!/^[0-9a-f]{64}$/.test(expectedPublicKey) || !privateKeyPem) {
    throw Object.assign(new Error('The Concordium link attestor is not configured.'), { status: 503 });
  }

  let privateKey;
  let derivedPublicKey;
  try {
    privateKey = createPrivateKey(privateKeyPem);
    if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Wrong key type');
    const publicDer = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    derivedPublicKey = Buffer.from(publicDer).subarray(-32).toString('hex');
  } catch {
    throw Object.assign(new Error('The Concordium link attestor key is invalid.'), { status: 503 });
  }
  if (derivedPublicKey !== expectedPublicKey) {
    throw Object.assign(new Error('The configured attestor key does not match the deployed public key.'), { status: 503 });
  }

  return {
    contract: ContractAddress.create(index, subindex),
    privateKey,
  };
}

async function getPermitSchema(moduleSchema) {
  const parameterSchema = getUpdateContractParameterSchema(
    moduleSchema,
    ContractName.fromString('nairatag_resolver'),
    EntrypointName.fromString('link_tag'),
  );
  const parameterType = deserializeSchemaType(arrayBufferOf(parameterSchema));
  const permitField = parameterType.type === 'Struct' && parameterType.fields.type === 'Named'
    ? parameterType.fields.fields.find((field) => field.name === 'permit')
    : null;
  if (!permitField) throw new Error('The resolver link_tag schema has no permit field.');
  return arrayBufferOf(serializeSchemaType(permitField.field));
}

async function checkClaimOwner(tag, linkedWallets) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw Object.assign(new Error('Canonical NairaTag account lookup is not configured.'), { status: 503 });
  }

  const url = new URL('/rest/v1/user_claims', SUPABASE_URL);
  url.searchParams.set('select', 'clean_tag,wallet_address');
  url.searchParams.set('clean_tag', 'eq.' + tag);
  url.searchParams.set('limit', '2');

  let response;
  try {
    response = await fetch(url, {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: 'Bearer ' + SUPABASE_KEY,
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw Object.assign(new Error('Canonical NairaTag ownership lookup is temporarily unavailable.'), { status: 503 });
  }
  if (!response.ok) throw Object.assign(new Error('Canonical NairaTag ownership lookup is temporarily unavailable.'), { status: 503 });

  const rows = await response.json().catch(() => null);
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw Object.assign(new Error(rows?.length > 1
      ? 'This NairaTag has conflicting ownership records and cannot be linked yet.'
      : 'No canonical claim was found for this NairaTag.'), { status: rows?.length > 1 ? 409 : 404 });
  }

  const owner = String(rows[0]?.wallet_address || '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(owner) || !linkedWallets.has(owner)) {
    throw Object.assign(new Error('This Privy account does not own the requested NairaTag.'), { status: 403 });
  }
}

async function recordPermit(row) {
  const url = new URL('/rest/v1/rpc/concordium_record_tag_link_permit', SUPABASE_URL);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + SUPABASE_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      p_tag: row.tag,
      p_identity_id_hash: row.identity_id_hash,
      p_controller_account: row.controller_account,
      p_nonce: row.nonce,
      p_expires_at: row.expires_at,
      p_signature: row.signature,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!response?.ok) {
    const body = await response?.text().catch(() => '');
    if (body.includes('CONCORDIUM_LINK_RATE_LIMIT')) {
      throw Object.assign(new Error('Too many link attempts. Wait before requesting another authorization.'), { status: 429 });
    }
    throw Object.assign(new Error('Link authorization could not be recorded; no permit was issued.'), { status: 503 });
  }
}

export default async function handler(req, res) {
  const origin = String(req.headers?.origin || '');
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { ok: false, error: 'Origin not allowed.' });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const tag = normalizeTag(body.tag);
    const controller = normalizeAccount(body.controller);
    const bearer = String(req.headers?.authorization || '').match(/^Bearer\\s+(.+)$/i);
    if (!bearer) throw Object.assign(new Error('Sign in with Privy before linking your tag.'), { status: 401 });

    const claims = await verifyPrivyAccessToken(bearer[1]);
    const privyUser = await fetchPrivyUser(claims.sub);
    const linkedWallets = new Set(privyUser.linked_accounts
      .filter((account) => account?.type === 'wallet' && account?.chain_type === 'ethereum')
      .map((account) => String(account.address || '').toLowerCase())
      .filter((address) => /^0x[0-9a-f]{40}$/.test(address)));
    await checkClaimOwner(tag, linkedWallets);

    const { contract, privateKey } = resolverConfig();
    const identityHash = createHash('sha256').update('nairatag:privy:' + claims.sub, 'utf8').digest();
    const identityHashHex = identityHash.toString('hex');

    const moduleSchema = await loadSchema();
    const permitSchema = await getPermitSchema(moduleSchema);
    const nonce = randomBytes(32);
    const expiresAt = Date.now() + 5 * 60 * 1000;
    const permit = {
      domain: RESOLVER_DOMAIN,
      network: RESOLVER_NETWORK,
      contract: { index: BigInt(contract.index), subindex: BigInt(contract.subindex) },
      tag,
      controller,
      identity_id_hash: Array.from(identityHash),
      nonce: Array.from(nonce),
      expires_at: new Date(expiresAt).toISOString(),
    };
    const encodedPermit = serializeTypeValue(permit, permitSchema).buffer;
    const signature = signBytes(null, Buffer.from(encodedPermit), privateKey);
    if (signature.length !== 64) throw new Error('Unexpected Ed25519 signature size.');

    const signatureHex = signature.toString('hex');
    await recordPermit({
      tag,
      identity_id_hash: identityHashHex,
      controller_account: controller,
      nonce: nonce.toString('hex'),
      expires_at: new Date(expiresAt).toISOString(),
      signature: signatureHex,
      status: 'issued',
    });

    return send(res, 200, {
      ok: true,
      network: 'Concordium Testnet',
      contract: { index: Number(contract.index), subindex: Number(contract.subindex) },
      permit: {
        ...permit,
        contract: { index: Number(contract.index), subindex: Number(contract.subindex) },
      },
      signature: signatureHex,
      expiresAt: new Date(expiresAt).toISOString(),
    });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium link permit]', error?.message || 'unknown error');
    return send(res, status, {
      ok: false,
      error: status >= 500 ? 'Concordium tag linking is temporarily unavailable.' : error.message,
    });
  }
}
