import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  ContractName,
  deserializeReceiveReturnValue,
  deserializeSchemaType,
  Energy,
  EntrypointName,
  getUpdateContractParameterSchema,
  Parameter,
  parseWallet,
  ReceiveName,
  serializeSchemaType,
  serializeTypeValue,
  serializeUpdateContractParameters,
  TransactionExpiry,
  buildAccountSigner,
} from '@concordium/web-sdk';
import { Transaction } from '@concordium/web-sdk/transactions';
import * as PLT from '@concordium/web-sdk/plt';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { createHash, createHmac, createPublicKey, randomUUID, verify as verifyBytes } from 'node:crypto';
import { RESOLVER_MODULE_SCHEMA_BASE64 } from '../../server/concordium/_resolver-schema.js';
import { getResolverV2Contract, getResolverV2TagRecord, validateAndSerializeV2ClaimAuthorization } from '../../server/concordium/_claim-v2-common.js';
import { getResolverV3Contract, getResolverV3TagRecord, validateAndSerializeV3ClaimAuthorization } from '../../server/concordium/_claim-v3-common.js';
import { buildNativeAgentRegistration } from '../../server/concordium/_agent-tag-registry.js';
import { getTagIdentityVerificationStatus, requireVerifiedTagIdentity } from '../../server/concordium/_identity-proof.js';

const TESTNET_GENESIS_HASH = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const RESOLVER_TESTNET_ID = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const ALLOWED_ORIGINS = new Set([
  'https://concordium.nairatag.ng',
  'https://www.concordium.nairatag.ng',
  'https://nairatag-concordium-hazel.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
  ...(process.env.CONCORDIUM_SPONSOR_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
]);
const USDT_PLT_TOKEN_ID = String(process.env.CONCORDIUM_USDT_PLT_TOKEN_ID || '').trim();
const NTAG_PLT_TOKEN_ID = String(process.env.CONCORDIUM_NTAG_TOKEN_ID || 'hh-NTAG').trim();
const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function reply(res, status, body) {
  return res.status(status).json(body);
}

function parseBody(body) {
  if (body && typeof body === 'object') {
    if (JSON.stringify(body).length > 4096) throw httpError(400, 'Invalid sponsor request.');
    return body;
  }
  if (typeof body !== 'string' || body.length > 4096) throw httpError(400, 'Invalid sponsor request.');
  try { return JSON.parse(body); } catch { throw httpError(400, 'Invalid sponsor request.'); }
}

function normalizeTag(value) {
  let tag = String(value || '').trim().replace(/^[₦@#]/, '');
  if (tag.length < 3 || tag.length > 32 || !/^[A-Za-z0-9]+(?:_?[A-Za-z0-9]+)*$/.test(tag)) {
    throw httpError(400, 'Enter a valid 3–32 character NairaTag.');
  }
  return tag.toLowerCase();
}

function normalizeAccount(value) {
  try { return AccountAddress.toBase58(AccountAddress.fromBase58(String(value || '').trim())); }
  catch { throw httpError(400, 'Connect a valid Concordium Testnet sender account.'); }
}

function normalizeAmount(value) {
  const amount = String(value ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,12})?$/.test(amount) || Number(amount) <= 0) {
    throw httpError(400, 'Enter a valid amount greater than zero.');
  }
  return amount;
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

function grpcClient() {
  return new ConcordiumGRPCNodeClient(
    process.env.CONCORDIUM_TESTNET_GRPC_HOST || 'grpc.testnet.concordium.com',
    Number(process.env.CONCORDIUM_TESTNET_GRPC_PORT || 20000),
    credentials.createSsl(),
  );
}

function configuredResolverVersion() {
  if (String(process.env.CONCORDIUM_RESOLVER_V3_INDEX || '').trim()) return 'v3';
  return String(process.env.CONCORDIUM_RESOLVER_V2_INDEX || '').trim() ? 'v2' : 'v1';
}

function configuredResolverContractId(resolverVersion) {
  if (resolverVersion === 'v3') {
    const { index, subindex } = getResolverV3Contract();
    return `${index}.${subindex}`;
  }
  if (resolverVersion === 'v2') {
    const { index, subindex } = getResolverV2Contract();
    return `${index}.${subindex}`;
  }
  const index = Number(process.env.CONCORDIUM_RESOLVER_INDEX);
  const subindex = Number(process.env.CONCORDIUM_RESOLVER_SUBINDEX || '0');
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(subindex) || subindex < 0) {
    throw httpError(503, 'The Concordium Testnet tag resolver is not configured on the sponsor service.');
  }
  return `${index}.${subindex}`;
}

async function resolveTagOnTestnet(client, tag, resolverVersion = 'v1') {
  if (resolverVersion === 'v3') {
    const record = await getResolverV3TagRecord(tag, client);
    if (!record?.recipient) {
      throw httpError(404, `₦${tag.toUpperCase()} is not linked to a Concordium Testnet account.`);
    }
    try { return AccountAddress.fromBase58(record.recipient); }
    catch { throw httpError(502, 'The Concordium V3 resolver returned an invalid account address.'); }
  }
  if (resolverVersion === 'v2') {
    const record = await getResolverV2TagRecord(tag, client);
    if (!record?.recipient) {
      throw httpError(404, `₦${tag.toUpperCase()} is not linked to a Concordium Testnet account.`);
    }
    try { return AccountAddress.fromBase58(record.recipient); }
    catch { throw httpError(502, 'The Concordium V2 resolver returned an invalid account address.'); }
  }
  if (resolverVersion !== 'v1') throw httpError(400, 'Choose a supported Concordium resolver version.');

  const index = Number(process.env.CONCORDIUM_RESOLVER_INDEX);
  const subindex = Number(process.env.CONCORDIUM_RESOLVER_SUBINDEX || '0');
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(subindex) || subindex < 0) {
    throw httpError(503, 'The Concordium Testnet tag resolver is not configured on the sponsor service.');
  }

  const schemaBytes = Buffer.from(RESOLVER_MODULE_SCHEMA_BASE64, 'base64');
  if (schemaBytes.length < 3 || schemaBytes[0] !== 255 || schemaBytes[1] !== 255) {
    throw httpError(503, 'The Concordium tag resolver schema is not available.');
  }
  const schema = schemaBytes.buffer.slice(schemaBytes.byteOffset, schemaBytes.byteOffset + schemaBytes.byteLength);
  const contractName = ContractName.fromString('nairatag_resolver');
  const entrypoint = EntrypointName.fromString('resolve');
  const result = await client.invokeContract({
    contract: ContractAddress.create(index, subindex),
    method: ReceiveName.fromString('nairatag_resolver.resolve'),
    parameter: serializeUpdateContractParameters(contractName, entrypoint, tag, schema),
    energy: Energy.create(10_000),
  });
  if (!result || result.tag !== 'success' || !result.returnValue) {
    throw httpError(502, 'The Concordium Testnet resolver could not resolve this tag.');
  }

  const decoded = deserializeReceiveReturnValue(
    result.returnValue.buffer.slice().buffer,
    schema,
    contractName,
    entrypoint,
  );
  const address = unwrapOption(decoded);
  if (address === null) throw httpError(404, `₦${tag.toUpperCase()} is not linked to a Concordium Testnet account.`);
  try { return AccountAddress.fromBase58(String(address)); }
  catch { throw httpError(502, 'The Concordium resolver returned an invalid account address.'); }
}

function loadSponsor() {
  const sponsorPrivateKey = String(process.env.CONCORDIUM_SPONSOR_PRIVATE_KEY || '').trim();
  const sponsorAddress = String(process.env.CONCORDIUM_SPONSOR_ADDRESS || '').trim();
  if (sponsorPrivateKey && sponsorAddress) {
    const wallet = {
      environment: 'testnet',
      type: 'concordium-browser-wallet-account',
      value: {
        address: sponsorAddress,
        accountKeys: {
          keys: { 0: { keys: { 0: { signKey: sponsorPrivateKey } } } },
          threshold: 1,
        },
      },
    };
    return {
      account: AccountAddress.fromBase58(sponsorAddress),
      signer: buildAccountSigner(wallet),
    };
  }
  const walletText = String(process.env.CONCORDIUM_SPONSOR_WALLET_JSON || '').trim();
  if (!walletText) throw httpError(503, 'The Concordium Testnet sponsor wallet is not configured.');
  let wallet;
  try { wallet = parseWallet(walletText); }
  catch { throw httpError(503, 'The Concordium sponsor wallet export is invalid.'); }
  if (String(wallet.environment || '').toLowerCase() !== 'testnet') {
    throw httpError(503, 'The sponsor wallet must be a Concordium Testnet wallet.');
  }
  return {
    account: AccountAddress.fromBase58(wallet.value.address),
    signer: buildAccountSigner(wallet),
  };
}

async function reserveSponsorSlot(sender, req) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw httpError(503, 'Sponsor rate limiting is not configured.');
  }
  const ip = String(req.headers?.['x-real-ip'] || req.headers?.['x-forwarded-for'] || 'unknown')
    .split(',')[0].trim().slice(0, 128) || 'unknown';
  const requesterHash = createHmac('sha256', SUPABASE_KEY).update(ip).digest('hex');
  let response;
  try {
    response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/concordium_reserve_sponsor_slot`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        p_request_id: randomUUID(),
        p_subject_account: sender,
        p_requester_hash: requesterHash,
      }),
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
  } catch {
    throw httpError(503, 'Sponsor protection is temporarily unavailable.');
  }
  if (!response.ok) {
    throw httpError(503, 'Apply the Concordium sponsor limits migration before enabling sponsored transfers.');
  }
  const allowed = await response.json().catch(() => false);
  if (allowed !== true) throw httpError(429, 'This sender has reached the sponsored-transfer limit. Try again later.');
}

function serializeSignable(transaction) {
  return JSON.parse(JSON.stringify(Transaction.toJSON(transaction), (_key, value) => {
    if (typeof value === 'bigint') {
      return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
        ? Number(value)
        : value.toString();
    }
    return value;
  }));
}

function arrayBufferOf(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function normalizeClaimAuthorization({ tag, sender, authorization }) {
  const raw = authorization?.permit;
  if (!raw || authorization?.operation !== 'claim' || authorization?.network !== 'Concordium Testnet') {
    throw httpError(400, 'Request a valid Concordium claim authorization first.');
  }

  const contractIndex = Number(raw.contract?.index);
  const contractSubindex = Number(raw.contract?.subindex);
  const configuredIndex = Number(process.env.CONCORDIUM_RESOLVER_INDEX);
  const configuredSubindex = Number(process.env.CONCORDIUM_RESOLVER_SUBINDEX || '0');
  const permitTag = normalizeTag(raw.tag);
  const controller = normalizeAccount(raw.controller);
  const expiryMs = Date.parse(raw.expires_at);
  if (
    raw.domain !== 'nairatag.concordium.tag-link.v1' ||
    raw.network !== RESOLVER_TESTNET_ID ||
    permitTag !== tag ||
    controller !== AccountAddress.toBase58(sender) ||
    !Number.isSafeInteger(contractIndex) || contractIndex !== configuredIndex ||
    !Number.isSafeInteger(contractSubindex) || contractSubindex !== configuredSubindex ||
    !Number.isFinite(expiryMs) || expiryMs <= Date.now() || expiryMs > Date.now() + 20 * 60 * 1000 ||
    !Array.isArray(raw.identity_id_hash) || raw.identity_id_hash.length !== 32 ||
    raw.identity_id_hash.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255) ||
    !Array.isArray(raw.nonce) || raw.nonce.length !== 32 ||
    raw.nonce.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  ) {
    throw httpError(400, 'The claim authorization does not match this tag, account, resolver, or expiry. Request a new authorization.');
  }

  const identityHash = createHash('sha256').update('nairatag:concordium-account:' + controller, 'utf8').digest();
  if (!Buffer.from(raw.identity_id_hash).equals(identityHash)) {
    throw httpError(403, 'The claim authorization is not bound to this Concordium account.');
  }

  const signatureHex = String(authorization.signature || '').replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(signatureHex)) throw httpError(400, 'The claim authorization signature is invalid.');

  const schemaBytes = Buffer.from(RESOLVER_MODULE_SCHEMA_BASE64, 'base64');
  const schema = arrayBufferOf(schemaBytes);
  const parameterSchema = getUpdateContractParameterSchema(
    schema,
    ContractName.fromString('nairatag_resolver'),
    EntrypointName.fromString('link_tag'),
  );
  const parameterType = deserializeSchemaType(arrayBufferOf(parameterSchema));
  const permitField = parameterType.type === 'Struct' && parameterType.fields.type === 'Named'
    ? parameterType.fields.fields.find((field) => field.name === 'permit')
    : null;
  if (!permitField) throw httpError(503, 'The resolver claim schema is invalid.');
  const permitSchema = arrayBufferOf(serializeSchemaType(permitField.field));
  const permit = {
    domain: raw.domain,
    network: raw.network,
    contract: { index: BigInt(contractIndex), subindex: BigInt(contractSubindex) },
    tag,
    controller,
    identity_id_hash: [...raw.identity_id_hash],
    nonce: [...raw.nonce],
    expires_at: new Date(expiryMs).toISOString(),
  };
  const encodedPermit = serializeTypeValue(permit, permitSchema).buffer;

  const publicKeyHex = String(process.env.CONCORDIUM_RESOLVER_ATTESTOR_PUBLIC_KEY || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(publicKeyHex)) throw httpError(503, 'The Concordium claim attestor is not configured.');
  let signatureValid = false;
  try {
    const publicKey = createPublicKey({
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKeyHex, 'hex')]),
      format: 'der',
      type: 'spki',
    });
    signatureValid = verifyBytes(null, Buffer.from(encodedPermit), publicKey, Buffer.from(signatureHex, 'hex'));
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) throw httpError(403, 'The claim authorization signature could not be verified. Request a new authorization.');

  const parameter = serializeUpdateContractParameters(
    ContractName.fromString('nairatag_resolver'),
    EntrypointName.fromString('link_tag'),
    { permit, signature: signatureHex },
    schema,
  );

  return {
    controller,
    identityHashHex: identityHash.toString('hex'),
    nonceHex: Buffer.from(raw.nonce).toString('hex'),
    expiresAt: permit.expires_at,
    parameter,
  };
}

async function requireActiveClaimReservation({ tag, controller, identityHashHex, nonceHex, expiresAt, identityType }) {
  if (!SUPABASE_URL || !SUPABASE_KEY) throw httpError(503, 'Concordium claim reservation storage is not configured.');
  const url = new URL('/rest/v1/concordium_tag_claim_reservations', SUPABASE_URL);
  url.searchParams.set('select', identityType
    ? 'clean_tag,account_address,identity_id_hash,identity_type,nonce,expires_at'
    : 'clean_tag,account_address,identity_id_hash,nonce,expires_at');
  url.searchParams.set('clean_tag', `eq.${tag}`);
  if (identityType) url.searchParams.set('identity_type', `eq.${identityType}`);
  url.searchParams.set('account_address', `eq.${controller}`);
  url.searchParams.set('identity_id_hash', `eq.${identityHashHex}`);
  url.searchParams.set('nonce', `eq.${nonceHex}`);
  url.searchParams.set('expires_at', `gt.${new Date().toISOString()}`);
  url.searchParams.set('limit', '2');
  let response;
  try {
    response = await fetch(url, {
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw httpError(503, 'Concordium claim reservation verification is temporarily unavailable.');
  }
  if (!response.ok) throw httpError(503, 'Apply the Concordium tag-claim migration before sponsoring claims.');
  const rows = await response.json().catch(() => null);
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!row || (identityType && row.identity_type !== identityType)
    || Math.abs(Date.parse(row.expires_at) - Date.parse(expiresAt)) > 1000) {
    throw httpError(409, 'This claim authorization has no matching active tag reservation. Request a new authorization.');
  }
}

async function buildSponsoredClaim(client, { sender, tag, authorization }) {
  const verified = normalizeClaimAuthorization({ tag, sender, authorization });
  await requireActiveClaimReservation({ tag, ...verified });

  try {
    await resolveTagOnTestnet(client, tag);
    throw httpError(409, 'This tag is already linked on Concordium Testnet.');
  } catch (error) {
    if (error?.status !== 404) throw error;
  }

  const contract = ContractAddress.create(
    Number(process.env.CONCORDIUM_RESOLVER_INDEX),
    Number(process.env.CONCORDIUM_RESOLVER_SUBINDEX || '0'),
  );
  const contractName = ContractName.fromString('nairatag_resolver');
  const entrypoint = EntrypointName.fromString('link_tag');
  const method = ReceiveName.fromString('nairatag_resolver.link_tag');
  const [simulation, nonce, senderInfo] = await Promise.all([
    client.invokeContract({
      invoker: sender,
      contract,
      amount: CcdAmount.zero(),
      method,
      parameter: verified.parameter,
      energy: Energy.create(2_000_000),
    }),
    client.getNextAccountNonce(sender),
    client.getAccountInfo(sender).catch(() => null),
  ]);
  if (!senderInfo) throw httpError(404, 'The Concordium Testnet sender account is not active.');
  if (!simulation || simulation.tag !== 'success') {
    throw httpError(409, 'Concordium rejected this tag claim during sponsor-side simulation. Request a fresh claim authorization.');
  }
  const usedEnergy = simulation.usedEnergy?.value;
  if (typeof usedEnergy !== 'bigint' || usedEnergy < 0n || usedEnergy > 1_800_000n) {
    throw httpError(502, 'Concordium returned an invalid claim fee estimate.');
  }

  const executionEnergy = Energy.create(usedEnergy + usedEnergy / 5n + 2_000n);
  return Transaction.updateContract({
    address: contract,
    amount: CcdAmount.zero(),
    receiveName: ReceiveName.fromString(contractName.toString() + '.' + entrypoint.toString()),
    message: verified.parameter,
  }, executionEnergy).addMetadata({
    sender,
    nonce: nonce.nonce,
    expiry: TransactionExpiry.futureMinutes(5),
  });
}

async function buildSponsoredClaimV2(client, { sender, tag, identityType, authorization }) {
  const verified = validateAndSerializeV2ClaimAuthorization({
    tag,
    sender: AccountAddress.toBase58(sender),
    identityType,
    authorization,
  });
  await requireActiveClaimReservation({ tag, ...verified });

  const existing = await getResolverV2TagRecord(tag, client);
  if (existing) throw httpError(409, 'This tag is already linked on the Concordium V2 resolver.');

  const contract = verified.contract;
  const method = ReceiveName.fromString('nairatag_resolver_v2.link_tag');
  const [simulation, nonce, senderInfo] = await Promise.all([
    client.invokeContract({
      invoker: sender,
      contract,
      amount: CcdAmount.zero(),
      method,
      parameter: verified.parameter,
      energy: Energy.create(2_000_000),
    }),
    client.getNextAccountNonce(sender),
    client.getAccountInfo(sender).catch(() => null),
  ]);
  if (!senderInfo) throw httpError(404, 'The Concordium Testnet sender account is not active.');
  if (!simulation || simulation.tag !== 'success') {
    throw httpError(409, 'Concordium rejected this V2 claim during sponsor-side simulation. Request a fresh authorization.');
  }
  const usedEnergy = simulation.usedEnergy?.value;
  if (typeof usedEnergy !== 'bigint' || usedEnergy < 0n || usedEnergy > 1_800_000n) {
    throw httpError(502, 'Concordium returned an invalid V2 claim fee estimate.');
  }

  const executionEnergy = Energy.create(usedEnergy + usedEnergy / 5n + 2_000n);
  return Transaction.updateContract({
    address: contract,
    amount: CcdAmount.zero(),
    receiveName: method,
    message: verified.parameter,
  }, executionEnergy).addMetadata({
    sender,
    nonce: nonce.nonce,
    expiry: TransactionExpiry.futureMinutes(5),
  });
}

async function buildSponsoredClaimV3(client, { sender, tag, identityType, authorization }) {
  const verified = validateAndSerializeV3ClaimAuthorization({
    tag,
    sender: AccountAddress.toBase58(sender),
    identityType,
    authorization,
  });
  await requireActiveClaimReservation({ tag, ...verified });

  const existing = await getResolverV3TagRecord(tag, client);
  if (existing) throw httpError(409, 'This tag is already linked on the Concordium V3 resolver.');

  const contract = verified.contract;
  const method = ReceiveName.fromString('nairatag_resolver_v3.link_tag');
  const [simulation, nonce, senderInfo] = await Promise.all([
    client.invokeContract({
      invoker: sender,
      contract,
      amount: CcdAmount.zero(),
      method,
      parameter: verified.parameter,
      energy: Energy.create(2_000_000),
    }),
    client.getNextAccountNonce(sender),
    client.getAccountInfo(sender).catch(() => null),
  ]);
  if (!senderInfo) throw httpError(404, 'The Concordium Testnet sender account is not active.');
  if (!simulation || simulation.tag !== 'success') {
    throw httpError(409, 'Concordium rejected this V3 claim during sponsor-side simulation. Request a fresh claim authorization.');
  }
  const usedEnergy = simulation.usedEnergy?.value;
  if (typeof usedEnergy !== 'bigint' || usedEnergy < 0n || usedEnergy > 1_800_000n) {
    throw httpError(502, 'Concordium returned an invalid V3 claim fee estimate.');
  }

  const executionEnergy = Energy.create(usedEnergy + usedEnergy / 5n + 2_000n);
  return Transaction.updateContract({
    address: contract,
    amount: CcdAmount.zero(),
    receiveName: method,
    message: verified.parameter,
  }, executionEnergy).addMetadata({
    sender,
    nonce: nonce.nonce,
    expiry: TransactionExpiry.futureMinutes(5),
  });
}

async function buildSponsoredNativeAgentRegistration(client, { sender, tag }) {
  const registration = await buildNativeAgentRegistration({
    tag,
    accountAddress: AccountAddress.toBase58(sender),
  });
  if (registration.alreadyRegistered) return { transaction: null, registration };
  const contract = ContractAddress.create(registration.contractAddress.index, registration.contractAddress.subindex);
  const receiveName = ReceiveName.fromString(registration.receiveName);
  const parameter = Parameter.fromHexString(registration.parameterHex);
  const simulation = await client.invokeContract({
    invoker: sender,
    contract,
    amount: CcdAmount.zero(),
    method: receiveName,
    parameter,
    energy: Energy.create(Math.min(registration.energy * 2, 2_000_000)),
  });
  if (!simulation || simulation.tag !== 'success') {
    throw httpError(409, 'Concordium rejected this agent registration during sponsor-side simulation.');
  }
  const usedEnergy = simulation.usedEnergy?.value;
  if (typeof usedEnergy !== 'bigint' || usedEnergy < 0n || usedEnergy > 1_800_000n) {
    throw httpError(502, 'Concordium returned an invalid agent registration fee estimate.');
  }
  const executionEnergy = Energy.create(usedEnergy + usedEnergy / 5n + 2_000n);
  const { nonce } = await client.getNextAccountNonce(sender);
  const transaction = Transaction.updateContract({
    address: contract,
    amount: CcdAmount.zero(),
    receiveName,
    message: parameter,
  }, executionEnergy).addMetadata({
    sender,
    nonce,
    expiry: TransactionExpiry.futureMinutes(5),
  });
  return { transaction, registration };
}

async function buildCcdTransfer(client, { sender, recipient, amount }) {
  let ccdAmount;
  try { ccdAmount = CcdAmount.fromCcd(amount); }
  catch { throw httpError(400, 'CCD supports up to 6 decimal places.'); }
  if (Number(amount) > 1000) throw httpError(400, 'A sponsored CCD transfer is limited to 1,000 CCD per transaction.');

  const [nonce, senderInfo, recipientInfo] = await Promise.all([
    client.getNextAccountNonce(sender),
    client.getAccountInfo(sender),
    client.getAccountInfo(recipient).catch(() => null),
  ]);
  if (!senderInfo || !recipientInfo) throw httpError(404, 'Sender or recipient account is not active on Concordium Testnet.');
  if (senderInfo.accountAmount.microCcdAmount < ccdAmount.microCcdAmount) {
    throw httpError(400, 'The sender does not have enough CCD for this transfer amount.');
  }
  return Transaction.transfer({ to: recipient, amount: ccdAmount })
    .addMetadata({ sender, nonce: nonce.nonce, expiry: TransactionExpiry.futureMinutes(5) });
}

async function buildPltTransfer(client, { sender, recipient, amount, asset }) {
  const tokenIdText = asset === 'NTAG' ? NTAG_PLT_TOKEN_ID : asset === 'USDT' ? USDT_PLT_TOKEN_ID : '';
  if (!tokenIdText) throw httpError(503, `${asset} is not configured as a Concordium Testnet PLT.`);
  let tokenId;
  try { tokenId = PLT.TokenId.fromString(tokenIdText); }
  catch { throw httpError(503, `The configured Concordium ${asset} PLT ID is invalid.`); }

  let token;
  try { token = await PLT.Token.fromId(client, tokenId); }
  catch { throw httpError(503, `The configured ${asset} PLT could not be found on Concordium Testnet.`); }
  const decimals = token.info.state.decimals;
  let tokenAmount;
  try { tokenAmount = PLT.TokenAmount.fromDecimal(amount, decimals); }
  catch { throw httpError(400, `${asset} supports up to ${decimals} decimal places.`); }
  if (Number(amount) > 100_000) throw httpError(400, `A sponsored ${asset} transfer is limited to 100,000 tokens per transaction.`);

  const [nonce, senderInfo, recipientInfo] = await Promise.all([
    client.getNextAccountNonce(sender),
    client.getAccountInfo(sender),
    client.getAccountInfo(recipient).catch(() => null),
  ]);
  if (!senderInfo || !recipientInfo) throw httpError(404, 'Sender or recipient account is not active on Concordium Testnet.');
  const held = (senderInfo.accountTokens || []).find((entry) => entry.id?.value === tokenId.value)?.state?.balance;
  if (!held || held.value < tokenAmount.value) throw httpError(400, `The sender does not have enough ${asset} for this transfer.`);

  const payload = PLT.createTokenUpdatePayload(tokenId, [{
    [PLT.TokenOperationType.Transfer]: {
      amount: tokenAmount,
      recipient: PLT.CborAccountAddress.fromAccountAddress(recipient),
    },
  }]);
  return Transaction.tokenUpdate(payload)
    .addMetadata({ sender, nonce: nonce.nonce, expiry: TransactionExpiry.futureMinutes(5) });
}

export default async function handler(req, res) {
  const origin = String(req.headers?.origin || '');
  if (origin && !ALLOWED_ORIGINS.has(origin)) return reply(res, 403, { error: 'Origin is not allowed.' });
  if (req.method === 'GET') {
    try {
      if (String(req.query?.operation || '') !== 'tag_eligibility') {
        return reply(res, 400, { error: 'Choose the tag_eligibility read operation.' });
      }
      const tag = normalizeTag(req.query?.tag);
      const requestedAccount = req.query?.account ? normalizeAccount(req.query.account) : null;
      const resolverVersion = configuredResolverVersion();
      const client = grpcClient();
      const resolved = await resolveTagOnTestnet(client, tag, resolverVersion);
      const accountAddress = AccountAddress.toBase58(resolved);
      if (requestedAccount && requestedAccount !== accountAddress) {
        return reply(res, 403, { ok: false, error: `NairaTag ${tag.toUpperCase()} is not linked to this Concordium account.` });
      }
      const identity = await getTagIdentityVerificationStatus({ tag, accountAddress });
      return reply(res, 200, {
        ...identity,
        network: 'testnet',
        resolverVersion,
        resolverContract: configuredResolverContractId(resolverVersion),
      });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status >= 500) console.error('[concordium tag eligibility]', error?.message || 'Tag verification lookup failed.');
      return reply(res, status, { ok: false, error: status === 500 ? 'Could not check Concordium tag verification.' : error.message });
    }
  }
  if (req.method !== 'POST') return reply(res, 405, { error: 'Method not allowed.' });
  if (!String(req.headers?.['content-type'] || '').toLowerCase().includes('application/json')) {
    return reply(res, 415, { error: 'Send a JSON request.' });
  }

  try {
    const body = parseBody(req.body);
    const operation = String(body.operation || 'transfer').toLowerCase();
    if (!['claim', 'transfer', 'agent_registration'].includes(operation)) {
      throw httpError(400, 'Choose a supported sponsored operation.');
    }

    const sender = AccountAddress.fromBase58(normalizeAccount(body.sender));
    const senderText = AccountAddress.toBase58(sender);
    const sponsor = loadSponsor();
    if (senderText === AccountAddress.toBase58(sponsor.account)) {
      throw httpError(400, 'The sponsor account cannot also be the transaction sender.');
    }

    const client = grpcClient();
    let tag;
    let senderTag;
    let asset;
    let amount;
    let recipient;
    let sponsorable;
    let resolverVersion;
    let identityType;
    let agentRegistration;
    if (operation === 'agent_registration') {
      tag = normalizeTag(body.tag);
      const prepared = await buildSponsoredNativeAgentRegistration(client, { sender, tag });
      sponsorable = prepared.transaction;
      agentRegistration = prepared.registration;
      if (agentRegistration.alreadyRegistered) {
        return reply(res, 200, {
          operation,
          status: 'registered',
          network: 'testnet',
          genesisHash: TESTNET_GENESIS_HASH,
          sender: senderText,
          tag,
          agentUri: agentRegistration.agentUri,
          metadataHash: agentRegistration.metadataHash,
          registry: `${agentRegistration.contractAddress.index}.${agentRegistration.contractAddress.subindex}`,
          tokenId: agentRegistration.tokenId,
          badge: agentRegistration.badge,
          transactionHash: agentRegistration.transactionHash || null,
          explorerUrl: agentRegistration.transactionHash
            ? `https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=${encodeURIComponent(agentRegistration.transactionHash)}`
            : null,
        });
      }
    } else if (operation === 'claim') {
      tag = normalizeTag(body.tag);
      resolverVersion = String(body.resolverVersion || body.authorization?.resolverVersion || 'v1').toLowerCase();
      if (resolverVersion !== configuredResolverVersion()) {
        throw httpError(409, 'The claim page and sponsor service use different Concordium resolver versions. Refresh the app and check the resolver configuration.');
      }
      if (resolverVersion === 'v3' || resolverVersion === 'v2') {
        identityType = String(body.identityType || body.authorization?.identityType || '').toLowerCase();
        if (identityType !== 'human' && identityType !== 'agent') {
          throw httpError(400, `Choose a human or agent tag for the ${resolverVersion.toUpperCase()} claim.`);
        }
        const buildClaim = resolverVersion === 'v3' ? buildSponsoredClaimV3 : buildSponsoredClaimV2;
        sponsorable = await buildClaim(client, {
          sender,
          tag,
          identityType,
          authorization: body.authorization,
        });
      } else if (resolverVersion === 'v1') {
        sponsorable = await buildSponsoredClaim(client, {
          sender,
          tag,
          authorization: body.authorization,
        });
      } else {
        throw httpError(400, 'Choose a supported Concordium resolver version.');
      }
    } else {
      resolverVersion = String(body.resolverVersion || configuredResolverVersion()).toLowerCase();
      if (resolverVersion !== configuredResolverVersion()) {
        throw httpError(409, 'The Swap page and sponsor service use different Concordium resolver versions. Refresh the app and check the resolver configuration.');
      }
      senderTag = normalizeTag(body.senderTag);
      tag = normalizeTag(body.tag);
      amount = normalizeAmount(body.amount);
      asset = String(body.asset || '').toUpperCase();
      if (!['CCD', 'USDT', 'NTAG'].includes(asset)) throw httpError(400, 'Choose CCD, USDT, or NTAG.');

      const resolvedSender = await resolveTagOnTestnet(client, senderTag, resolverVersion);
      if (senderText !== AccountAddress.toBase58(resolvedSender)) {
        throw httpError(403, `NairaTag ${senderTag.toUpperCase()} is not linked to this sender account.`);
      }
      recipient = await resolveTagOnTestnet(client, tag, resolverVersion);
      if (senderText === AccountAddress.toBase58(recipient)) {
        throw httpError(400, 'You cannot send to your own Concordium account.');
      }

      await requireVerifiedTagIdentity({ tag: senderTag, accountAddress: senderText });
      await requireVerifiedTagIdentity({ tag, accountAddress: AccountAddress.toBase58(recipient) });

      sponsorable = asset === 'CCD'
        ? await buildCcdTransfer(client, { sender, recipient, amount })
        : await buildPltTransfer(client, { sender, recipient, amount, asset });
    }

    const sponsorInfo = await client.getAccountInfo(sponsor.account);
    if (!sponsorInfo || sponsorInfo.accountAmount.microCcdAmount < 100_000n) {
      throw httpError(503, 'The Concordium Testnet sponsor account needs more CCD to cover network fees.');
    }

    await reserveSponsorSlot(senderText, req);
    const sponsored = await Transaction.sponsor(
      sponsorable.addSponsor(sponsor.account).build(),
      sponsor.signer,
    );
    const serialized = serializeSignable(sponsored);
    return reply(res, 200, {
      operation,
      network: 'testnet',
      genesisHash: TESTNET_GENESIS_HASH,
      resolverNetwork: RESOLVER_TESTNET_ID,
      ...(resolverVersion ? {
        resolverVersion,
        resolverContract: configuredResolverContractId(resolverVersion),
        ...(identityType ? { identityType } : {}),
      } : {}),
      ...(operation === 'agent_registration' ? {
        agentUri: agentRegistration.agentUri,
        metadataHash: agentRegistration.metadataHash,
        registry: `${agentRegistration.contractAddress.index}.${agentRegistration.contractAddress.subindex}`,
        receiveName: agentRegistration.receiveName,
        parameterHex: agentRegistration.parameterHex,
      } : {}),
      ...(senderTag ? { senderTag } : {}),
      tag,
      ...(asset ? { asset } : {}),
      ...(amount ? { amount } : {}),
      sender: senderText,
      ...(recipient ? { recipient: AccountAddress.toBase58(recipient) } : {}),
      sponsor: AccountAddress.toBase58(sponsor.account),
      sponsoredTransaction: serialized,
    });
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    if (status >= 500) console.error('[concordium sponsor]', error?.message || 'Sponsor transaction failed.');
    return reply(res, status, { error: status === 500 ? 'Could not prepare the Concordium sponsored transaction.' : error.message });
  }
}
