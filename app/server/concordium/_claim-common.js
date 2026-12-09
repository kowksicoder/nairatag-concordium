import {
  AccountAddress,
  ContractAddress,
  ContractName,
  deserializeReceiveReturnValue,
  deserializeSchemaType,
  Energy,
  EntrypointName,
  getUpdateContractParameterSchema,
  ReceiveName,
  serializeSchemaType,
  serializeTypeValue,
  serializeUpdateContractParameters,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, sign as signBytes } from 'node:crypto';
import { RESOLVER_MODULE_SCHEMA_BASE64 } from './_resolver-schema.js';

export const RESOLVER_DOMAIN = 'nairatag.concordium.tag-link.v1';
export const RESOLVER_NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';

const ALLOWED_ORIGINS = new Set([
  'https://concordium.nairatag.ng',
  'https://www.concordium.nairatag.ng',
  'https://nairatag-concordium-hazel.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
  ...(process.env.CONCORDIUM_CLAIM_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
]);

let schemaCache;

export function send(res, status, body) {
  return res.status(status).json(body);
}

export function applyCors(req, res) {
  const origin = String(req.headers?.origin || '');
  if (ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  return !origin || ALLOWED_ORIGINS.has(origin);
}

export function parseBody(body) {
  if (body && typeof body === 'object') {
    if (JSON.stringify(body).length > 4096) throw Object.assign(new Error('Invalid claim request.'), { status: 400 });
    return body;
  }
  if (typeof body !== 'string' || body.length > 4096) throw Object.assign(new Error('Invalid claim request.'), { status: 400 });
  try { return JSON.parse(body); }
  catch { throw Object.assign(new Error('Invalid claim request.'), { status: 400 }); }
}

export function normalizeTag(raw) {
  let tag = String(raw || '').trim();
  tag = tag.replace(/^[\$₦@#]/, '');
  if (tag.length < 3 || tag.length > 32 || !/^[A-Za-z0-9]+(?:_?[A-Za-z0-9]+)*$/.test(tag)) {
    throw Object.assign(new Error('Enter a valid 3–32 character NairaTag.'), { status: 400 });
  }
  return tag.toLowerCase();
}

export async function isCanonicalTagAvailable(tag) {
  const url = new URL('https://nairatag.ng/api/claims');
  url.searchParams.set('action', 'check');
  url.searchParams.set('tag', tag);
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw Object.assign(new Error('The shared NairaTag availability service is temporarily unavailable.'), { status: 503 });
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true || typeof result.available !== 'boolean') {
    throw Object.assign(new Error('The shared NairaTag availability service could not verify this tag.'), { status: 503 });
  }
  return result.available;
}

export function normalizeAccount(raw) {
  try { return AccountAddress.toBase58(AccountAddress.fromBase58(String(raw || '').trim())); }
  catch { throw Object.assign(new Error('Connect a valid Concordium Testnet account.'), { status: 400 }); }
}

export function databaseConfig() {
  const url = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) throw Object.assign(new Error('Concordium claim storage is not configured.'), { status: 503 });
  return { url, key };
}

export async function databaseRpc(name, payload) {
  const { url, key } = databaseConfig();
  let response;
  try {
    response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw Object.assign(new Error('Concordium claim storage is temporarily unavailable.'), { status: 503 });
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.error(`[${name}] database RPC failed`, response.status, detail.slice(0, 400));
    throw Object.assign(new Error('Concordium claim storage is not ready. Apply the Concordium tag-claim migration.'), { status: 503 });
  }
  return response.json().catch(() => null);
}

export function claimRequesterHash(req) {
  const { key } = databaseConfig();
  const ip = String(req.headers?.['x-real-ip'] || req.headers?.['x-forwarded-for'] || 'unknown')
    .split(',')[0].trim().slice(0, 128) || 'unknown';
  return createHmac('sha256', key).update(ip).digest('hex');
}

function getResolverConfig() {
  const index = Number(process.env.CONCORDIUM_RESOLVER_INDEX);
  const subindex = Number(process.env.CONCORDIUM_RESOLVER_SUBINDEX || '0');
  const expectedPublicKey = String(process.env.CONCORDIUM_RESOLVER_ATTESTOR_PUBLIC_KEY || '').toLowerCase();
  const privateKeyPem = String(process.env.CONCORDIUM_RESOLVER_ATTESTOR_PRIVATE_KEY_PEM || '').replace(/\\n/g, '\n');
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(subindex) || subindex < 0) {
    throw Object.assign(new Error('The Concordium resolver is not configured.'), { status: 503 });
  }
  if (!/^[0-9a-f]{64}$/.test(expectedPublicKey) || !privateKeyPem) {
    throw Object.assign(new Error('The Concordium claim attestor is not configured.'), { status: 503 });
  }
  let privateKey;
  let derivedPublicKey;
  try {
    privateKey = createPrivateKey(privateKeyPem);
    if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Wrong key type');
    const publicDer = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    derivedPublicKey = Buffer.from(publicDer).subarray(-32).toString('hex');
  } catch {
    throw Object.assign(new Error('The Concordium claim attestor key is invalid.'), { status: 503 });
  }
  if (derivedPublicKey !== expectedPublicKey) {
    throw Object.assign(new Error('The configured attestor key does not match the resolver contract.'), { status: 503 });
  }
  return { contract: ContractAddress.create(index, subindex), privateKey };
}

function getModuleSchema() {
  if (!schemaCache) {
    const bytes = Buffer.from(RESOLVER_MODULE_SCHEMA_BASE64, 'base64');
    if (bytes.length < 3 || bytes[0] !== 255 || bytes[1] !== 255) {
      throw Object.assign(new Error('The Concordium resolver schema is invalid.'), { status: 503 });
    }
    schemaCache = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  return schemaCache;
}

function arrayBufferOf(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

export function createClaimPermit(tag, controller, nonceHex, expiresAt) {
  const { contract, privateKey } = getResolverConfig();
  const identityHash = createHash('sha256').update('nairatag:concordium-account:' + controller, 'utf8').digest();
  const moduleSchema = getModuleSchema();
  const parameterSchema = getUpdateContractParameterSchema(
    moduleSchema,
    ContractName.fromString('nairatag_resolver'),
    EntrypointName.fromString('link_tag'),
  );
  const parameterType = deserializeSchemaType(arrayBufferOf(parameterSchema));
  const permitField = parameterType.type === 'Struct' && parameterType.fields.type === 'Named'
    ? parameterType.fields.fields.find((field) => field.name === 'permit')
    : null;
  if (!permitField) throw Object.assign(new Error('The resolver link_tag schema is invalid.'), { status: 503 });
  const permitSchema = arrayBufferOf(serializeSchemaType(permitField.field));
  const contractIndex = Number(contract.index);
  const contractSubindex = Number(contract.subindex);
  const permit = {
    domain: RESOLVER_DOMAIN,
    network: RESOLVER_NETWORK,
    contract: { index: BigInt(contractIndex), subindex: BigInt(contractSubindex) },
    tag,
    controller,
    identity_id_hash: Array.from(identityHash),
    nonce: Array.from(Buffer.from(nonceHex, 'hex')),
    expires_at: new Date(expiresAt).toISOString(),
  };
  const encoded = serializeTypeValue(permit, permitSchema).buffer;
  const signature = signBytes(null, Buffer.from(encoded), privateKey);
  if (signature.length !== 64) throw Object.assign(new Error('The claim authorization could not be signed.'), { status: 503 });
  return {
    contract: { index: contractIndex, subindex: contractSubindex },
    permit: {
      ...permit,
      contract: { index: contractIndex, subindex: contractSubindex },
    },
    signature: signature.toString('hex'),
  };
}

function unwrapOption(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value.Enum)) {
    const variant = value.Enum[0];
    if (!variant || Object.hasOwn(variant, 'None')) return null;
    if (Object.hasOwn(variant, 'Some')) return unwrapOption(variant.Some);
  }
  if (Object.hasOwn(value, 'None')) return null;
  if (Object.hasOwn(value, 'Some')) return unwrapOption(value.Some);
  if (Array.isArray(value) && value.length === 1) return unwrapOption(value[0]);
  return value;
}

export async function resolveTagOnTestnet(rawTag) {
  const tag = normalizeTag(rawTag);
  const contractIndex = Number(process.env.CONCORDIUM_RESOLVER_INDEX);
  const contractSubindex = Number(process.env.CONCORDIUM_RESOLVER_SUBINDEX || '0');
  if (!Number.isSafeInteger(contractIndex) || contractIndex < 0 || !Number.isSafeInteger(contractSubindex) || contractSubindex < 0) {
    throw Object.assign(new Error('The Concordium resolver is not configured.'), { status: 503 });
  }
  const schema = getModuleSchema();
  const contractName = ContractName.fromString('nairatag_resolver');
  const entrypoint = EntrypointName.fromString('resolve');
  const client = new ConcordiumGRPCNodeClient(
    process.env.CONCORDIUM_TESTNET_GRPC_HOST || 'grpc.testnet.concordium.com',
    Number(process.env.CONCORDIUM_TESTNET_GRPC_PORT || 20000),
    credentials.createSsl(),
  );
  const result = await client.invokeContract({
    contract: ContractAddress.create(contractIndex, contractSubindex),
    method: ReceiveName.fromString('nairatag_resolver.resolve'),
    parameter: serializeUpdateContractParameters(
      contractName,
      entrypoint,
      tag,
      schema,
    ),
    energy: Energy.create(10_000),
  });
  if (!result || result.tag !== 'success' || !result.returnValue) {
    throw Object.assign(new Error('The Concordium Testnet resolver could not confirm this claim.'), { status: 502 });
  }
  const decoded = deserializeReceiveReturnValue(
    result.returnValue.buffer.slice().buffer,
    schema,
    contractName,
    entrypoint,
  );
  const address = unwrapOption(decoded);
  if (address === null) return null;
  try { return AccountAddress.toBase58(AccountAddress.fromBase58(String(address))); }
  catch { throw Object.assign(new Error('The Concordium resolver returned an invalid account address.'), { status: 502 }); }
}

export function randomPermitNonce() {
  return randomBytes(32).toString('hex');
}

export function claimExpiry() {
  return Date.now() + 15 * 60 * 1000;
}

export function claimConflictMessage(code) {
  const messages = {
    tag_claimed: 'This tag has already been claimed.',
    tag_reserved: 'This tag has a pending claim from another account. Try again after it expires.',
    human_tag_exists: 'This account already has its primary human tag. Choose Agent to claim another tag.',
    human_claim_pending: 'This account has a different human-tag claim in progress. Finish it or wait for it to expire.',
    claim_rate_limited: 'Too many claim attempts were made from this connection. Wait a little and try again.',
    invalid_request: 'The claim request is invalid. Refresh the page and try again.',
    claim_unavailable: 'Concordium could not confirm this tag claim. Please try again.',
  };
  return messages[code] || messages.claim_unavailable;
}

export function claimConflictStatus(code) {
  if (code === 'claim_rate_limited') return 429;
  if (code === 'invalid_request') return 400;
  return 409;
}

