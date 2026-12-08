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
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign as signBytes,
  verify as verifyBytes,
} from 'node:crypto';
import { RESOLVER_V2_MODULE_SCHEMA_BASE64 } from './_resolver-v2-schema.js';
import { normalizeAccount, normalizeTag } from './_claim-common.js';

export const RESOLVER_V2_DOMAIN = 'nairatag.concordium.tag-link.v2';
export const RESOLVER_V2_NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const RESOLVER_V2_NAME = 'nairatag_resolver_v2';
let schemaCache;

function resolverConfig() {
  const index = Number(process.env.CONCORDIUM_RESOLVER_V2_INDEX);
  const subindex = Number(process.env.CONCORDIUM_RESOLVER_V2_SUBINDEX || '0');
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(subindex) || subindex < 0) {
    throw Object.assign(new Error('The Concordium V2 resolver is not configured.'), { status: 503 });
  }
  return { index, subindex, contract: ContractAddress.create(index, subindex) };
}

function attestorConfig() {
  const expectedPublicKey = String(process.env.CONCORDIUM_RESOLVER_V2_ATTESTOR_PUBLIC_KEY || '').toLowerCase();
  const privateKeyPem = String(process.env.CONCORDIUM_RESOLVER_V2_ATTESTOR_PRIVATE_KEY_PEM || '').split(String.fromCharCode(92) + 'n').join(String.fromCharCode(10));
  if (!/^[0-9a-f]{64}$/.test(expectedPublicKey) || !privateKeyPem) {
    throw Object.assign(new Error('The Concordium V2 claim attestor is not configured.'), { status: 503 });
  }
  try {
    const privateKey = createPrivateKey(privateKeyPem);
    if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Wrong key type');
    const publicDer = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    const derivedPublicKey = Buffer.from(publicDer).subarray(-32).toString('hex');
    if (derivedPublicKey !== expectedPublicKey) throw new Error('Key mismatch');
    return { privateKey, expectedPublicKey };
  } catch {
    throw Object.assign(new Error('The Concordium V2 claim attestor key is invalid or does not match its public key.'), { status: 503 });
  }
}

export function getResolverV2Contract() {
  return resolverConfig();
}

export function getResolverV2Schema() {
  if (!schemaCache) {
    const bytes = Buffer.from(RESOLVER_V2_MODULE_SCHEMA_BASE64, 'base64');
    if (bytes.length < 3 || bytes[0] !== 255 || bytes[1] !== 255) {
      throw Object.assign(new Error('The Concordium V2 resolver schema is invalid.'), { status: 503 });
    }
    schemaCache = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  return schemaCache;
}

function arrayBufferOf(bytes) {
  return bytes instanceof ArrayBuffer
    ? bytes
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function parseIdentityType(value) {
  const identityType = String(value || '').trim().toLowerCase();
  if (identityType !== 'human' && identityType !== 'agent') {
    throw Object.assign(new Error('Choose a human or agent tag.'), { status: 400 });
  }
  return identityType;
}

function tagKindValue(identityType) {
  return identityType === 'agent' ? { Agent: [] } : { Human: [] };
}

function identityTypeFromKind(value) {
  if (typeof value === 'string') {
    const normalized = value.toLowerCase();
    if (normalized === 'human' || normalized === 'agent') return normalized;
  }
  if (Array.isArray(value?.Enum) && value.Enum.length) {
    const variant = value.Enum[0];
    if (variant && Object.hasOwn(variant, 'Agent')) return 'agent';
    if (variant && Object.hasOwn(variant, 'Human')) return 'human';
  }
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, 'Agent')) return 'agent';
    if (Object.hasOwn(value, 'Human')) return 'human';
  }
  return null;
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

function nodeClient() {
  return new ConcordiumGRPCNodeClient(
    process.env.CONCORDIUM_TESTNET_GRPC_HOST || 'grpc.testnet.concordium.com',
    Number(process.env.CONCORDIUM_TESTNET_GRPC_PORT || 20000),
    credentials.createSsl(),
  );
}

export function createV2ClaimPermit(rawTag, rawController, rawIdentityType, nonceHex, expiresAt) {
  const tag = normalizeTag(rawTag);
  const controller = normalizeAccount(rawController);
  const identityType = parseIdentityType(rawIdentityType);
  const { index, subindex, contract } = resolverConfig();
  const { privateKey } = attestorConfig();
  const schema = getResolverV2Schema();
  const contractName = ContractName.fromString(RESOLVER_V2_NAME);
  const entrypoint = EntrypointName.fromString('link_tag');
  const parameterSchema = getUpdateContractParameterSchema(schema, contractName, entrypoint);
  const parameterType = deserializeSchemaType(arrayBufferOf(parameterSchema));
  const permitField = parameterType.type === 'Struct' && parameterType.fields.type === 'Named'
    ? parameterType.fields.fields.find((field) => field.name === 'permit')
    : null;
  if (!permitField) throw Object.assign(new Error('The Concordium V2 link_tag schema is invalid.'), { status: 503 });

  const permitSchema = arrayBufferOf(serializeSchemaType(permitField.field));
  const identityHash = createHash('sha256')
    .update('nairatag:concordium-account:' + controller, 'utf8')
    .digest();
  const permit = {
    domain: RESOLVER_V2_DOMAIN,
    network: RESOLVER_V2_NETWORK,
    contract: { index: BigInt(index), subindex: BigInt(subindex) },
    tag,
    controller,
    identity_id_hash: Array.from(identityHash),
    kind: tagKindValue(identityType),
    nonce: Array.from(Buffer.from(nonceHex, 'hex')),
    expires_at: new Date(expiresAt).toISOString(),
  };
  const encoded = serializeTypeValue(permit, permitSchema).buffer;
  const signature = signBytes(null, Buffer.from(encoded), privateKey);
  if (signature.length !== 64) throw Object.assign(new Error('The V2 claim authorization could not be signed.'), { status: 503 });
  return {
    contract: { index, subindex },
    identityType,
    resolverVersion: 'v2',
    permit: {
      ...permit,
      contract: { index, subindex },
    },
    signature: signature.toString('hex'),
  };
}

export function validateAndSerializeV2ClaimAuthorization({ tag: rawTag, sender: rawSender, identityType: rawIdentityType, authorization }) {
  const tag = normalizeTag(rawTag);
  const sender = normalizeAccount(rawSender);
  const identityType = parseIdentityType(rawIdentityType);
  const raw = authorization?.permit;
  if (!raw || authorization?.operation !== 'claim' || authorization?.resolverVersion !== 'v2') {
    throw Object.assign(new Error('Request a V2 Concordium claim authorization first.'), { status: 400 });
  }

  const { index, subindex, contract } = resolverConfig();
  const contractIndex = Number(raw.contract?.index);
  const contractSubindex = Number(raw.contract?.subindex);
  const permitIdentityType = identityTypeFromKind(raw.kind);
  const permitTag = normalizeTag(raw.tag);
  const controller = normalizeAccount(raw.controller);
  const expiryMs = Date.parse(raw.expires_at);
  if (
    raw.domain !== RESOLVER_V2_DOMAIN ||
    raw.network !== RESOLVER_V2_NETWORK ||
    permitTag !== tag ||
    controller !== sender ||
    permitIdentityType !== identityType ||
    authorization.identityType !== identityType ||
    !Number.isSafeInteger(contractIndex) || contractIndex !== index ||
    !Number.isSafeInteger(contractSubindex) || contractSubindex !== subindex ||
    !Number.isFinite(expiryMs) || expiryMs <= Date.now() || expiryMs > Date.now() + 20 * 60 * 1000 ||
    !Array.isArray(raw.identity_id_hash) || raw.identity_id_hash.length !== 32 ||
    raw.identity_id_hash.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255) ||
    !Array.isArray(raw.nonce) || raw.nonce.length !== 32 ||
    raw.nonce.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  ) {
    throw Object.assign(new Error('The V2 claim authorization does not match this tag, account, identity type, resolver, or expiry.'), { status: 400 });
  }

  const identityHash = createHash('sha256')
    .update('nairatag:concordium-account:' + controller, 'utf8')
    .digest();
  if (!Buffer.from(raw.identity_id_hash).equals(identityHash)) {
    throw Object.assign(new Error('The V2 authorization is not bound to this Concordium account.'), { status: 403 });
  }
  const signatureHex = String(authorization.signature || '').replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(signatureHex)) {
    throw Object.assign(new Error('The V2 claim authorization signature is invalid.'), { status: 400 });
  }

  const { expectedPublicKey } = attestorConfig();
  let signatureValid = false;
  try {
    const publicKey = createPublicKey({
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(expectedPublicKey, 'hex')]),
      format: 'der',
      type: 'spki',
    });
    const schema = getResolverV2Schema();
    const contractName = ContractName.fromString(RESOLVER_V2_NAME);
    const parameterSchema = getUpdateContractParameterSchema(
      schema,
      contractName,
      EntrypointName.fromString('link_tag'),
    );
    const parameterType = deserializeSchemaType(arrayBufferOf(parameterSchema));
    const permitField = parameterType.type === 'Struct' && parameterType.fields.type === 'Named'
      ? parameterType.fields.fields.find((field) => field.name === 'permit')
      : null;
    if (!permitField) throw new Error('Missing permit schema');
    const permitSchema = arrayBufferOf(serializeSchemaType(permitField.field));
    const permit = {
      domain: raw.domain,
      network: raw.network,
      contract: { index: BigInt(index), subindex: BigInt(subindex) },
      tag,
      controller,
      identity_id_hash: [...raw.identity_id_hash],
      kind: tagKindValue(identityType),
      nonce: [...raw.nonce],
      expires_at: new Date(expiryMs).toISOString(),
    };
    const encoded = serializeTypeValue(permit, permitSchema).buffer;
    signatureValid = verifyBytes(null, Buffer.from(encoded), publicKey, Buffer.from(signatureHex, 'hex'));
    if (!signatureValid) throw new Error('Invalid attestor signature');

    const parameter = serializeUpdateContractParameters(
      contractName,
      EntrypointName.fromString('link_tag'),
      { permit, signature: signatureHex },
      schema,
    );
    return {
      controller,
      identityType,
      identityHashHex: identityHash.toString('hex'),
      nonceHex: Buffer.from(raw.nonce).toString('hex'),
      expiresAt: permit.expires_at,
      contract,
      parameter,
    };
  } catch (error) {
    if (error?.status) throw error;
    throw Object.assign(new Error('The V2 claim authorization could not be verified or serialized.'), { status: 403 });
  }
}

export async function getResolverV2TagRecord(rawTag, client = nodeClient()) {
  const tag = normalizeTag(rawTag);
  const { contract } = resolverConfig();
  const schema = getResolverV2Schema();
  const contractName = ContractName.fromString(RESOLVER_V2_NAME);
  const entrypoint = EntrypointName.fromString('get_record');
  const result = await client.invokeContract({
    contract,
    method: ReceiveName.fromString(RESOLVER_V2_NAME + '.get_record'),
    parameter: serializeUpdateContractParameters(contractName, entrypoint, tag, schema),
    energy: Energy.create(20_000),
  });
  if (!result || result.tag !== 'success' || !result.returnValue) {
    throw Object.assign(new Error('The Concordium V2 resolver could not confirm this claim.'), { status: 502 });
  }
  const decoded = deserializeReceiveReturnValue(
    result.returnValue.buffer.slice().buffer,
    schema,
    contractName,
    entrypoint,
  );
  const record = unwrapOption(decoded);
  if (!record || typeof record !== 'object') return null;
  const identityType = identityTypeFromKind(record.kind);
  if (!identityType) throw Object.assign(new Error('The Concordium V2 resolver returned an invalid tag kind.'), { status: 502 });
  return {
    tag,
    controller: normalizeAccount(record.controller),
    recipient: unwrapOption(record.recipient) === null
      ? null
      : normalizeAccount(String(unwrapOption(record.recipient))),
    identityType,
  };
}