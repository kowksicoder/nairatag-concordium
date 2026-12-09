import {
  AccountAddress,
  AccountTransactionType,
  CcdAmount,
  ConcordiumGRPCWebClient,
  ContractAddress,
  ContractName,
  deserializeReceiveReturnValue,
  Energy,
  EntrypointName,
  getUpdateContractParameterSchema,
  Parameter,
  ReceiveName,
  serializeUpdateContractParameters,
  TransactionHash,
} from '@concordium/web-sdk';
import { Transaction } from '@concordium/web-sdk/transactions';
import { typeSchemaFromBase64 } from '@concordium/wallet-connectors';
import { CONCORDIUM_TESTNET, concordiumTransactionExplorerUrl } from './concordiumAgentRegistry.js';

const CONTRACT_NAME = 'nairatag_resolver';
const V2_CONTRACT_NAME = 'nairatag_resolver_v2';
const V3_CONTRACT_NAME = 'nairatag_resolver_v3';
const RECEIVE_NAME = 'resolve';
const TESTNET_GRPC_HOST = typeof window !== 'undefined' ? window.location.origin : 'https://grpc.testnet.concordium.com';
const TESTNET_GRPC_PORT = typeof window !== 'undefined' ? (window.location.port ? Number(window.location.port) : (window.location.protocol === 'https:' ? 443 : 80)) : 20000;
const MODULE_SCHEMA_URL = '/concordium/nairatag_resolver.schema.bin';
const V2_MODULE_SCHEMA_URL = '/concordium/nairatag_resolver_v2.schema.bin';
const V3_MODULE_SCHEMA_URL = '/concordium/nairatag_resolver_v3.schema.bin';
const RESOLVE_ENERGY_LIMIT = 10_000;
const LINK_DOMAIN = 'nairatag.concordium.tag-link.v1';
const V2_LINK_DOMAIN = 'nairatag.concordium.tag-link.v2';
const V3_LINK_DOMAIN = 'nairatag.concordium.tag-link.v3';
const TESTNET_ID = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const LINK_SIMULATION_ENERGY_LIMIT = 2_000_000;
const LINK_RECEIVE_NAME = 'link_tag';
const CANONICAL_CLAIMS_API = 'https://nairatag.ng/api/claims';

let moduleSchemaPromise;
let v2ModuleSchemaPromise;
let v3ModuleSchemaPromise;

export function isConcordiumResolverV3Configured() {
  return typeof import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_INDEX === 'string'
    && import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_INDEX.trim() !== '';
}

export function isConcordiumResolverV2Configured() {
  return typeof import.meta.env.VITE_CONCORDIUM_RESOLVER_V2_INDEX === 'string'
    && import.meta.env.VITE_CONCORDIUM_RESOLVER_V2_INDEX.trim() !== '';
}

export function getConfiguredConcordiumResolverVersion() {
  if (isConcordiumResolverV3Configured()) return 'v3';
  return isConcordiumResolverV2Configured() ? 'v2' : 'v1';
}

/** Match the exact ASCII rules enforced by the Concordium contract. */
export function normalizeConcordiumTag(rawTag) {
  if (typeof rawTag !== 'string') {
    throw new Error('Enter a NairaTag to resolve.');
  }

  let tag = rawTag.trim();
  tag = tag.replace(/^[\$\u20A6@#]/u, '');

  if (
    tag.length < 3 ||
    tag.length > 32 ||
    !/^[A-Za-z0-9]+(?:_?[A-Za-z0-9]+)*$/.test(tag)
  ) {
    throw new Error('Use 3\u201332 ASCII letters, numbers, or single underscores for a Concordium tag.');
  }
  return tag.toLowerCase();
}

function configuredContractAddress(resolverVersion = 'v1') {
  const isV3 = resolverVersion === 'v3';
  const isV2 = resolverVersion === 'v2';
  const indexValue = isV3
    ? import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_INDEX
    : isV2
      ? import.meta.env.VITE_CONCORDIUM_RESOLVER_V2_INDEX
      : import.meta.env.VITE_CONCORDIUM_RESOLVER_INDEX;
  const subindexValue = isV3
    ? (import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_SUBINDEX ?? '0')
    : isV2
      ? (import.meta.env.VITE_CONCORDIUM_RESOLVER_V2_SUBINDEX ?? '0')
      : (import.meta.env.VITE_CONCORDIUM_RESOLVER_SUBINDEX ?? '0');

  if (indexValue === undefined || indexValue === '') {
    throw new Error(isV2 || isV3
      ? `The Concordium ${resolverVersion.toUpperCase()} resolver is not deployed/configured yet.`
      : 'The Concordium resolver is not deployed/configured yet.');
  }

  const index = Number(indexValue);
  const subindex = Number(subindexValue);
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(subindex) || subindex < 0) {
    throw new Error('Concordium resolver contract address configuration is invalid.');
  }
  return ContractAddress.create(index, subindex);
}

async function getModuleSchema(resolverVersion = 'v1') {
  const isV3 = resolverVersion === 'v3';
  const isV2 = resolverVersion === 'v2';
  const current = isV3 ? v3ModuleSchemaPromise : isV2 ? v2ModuleSchemaPromise : moduleSchemaPromise;
  if (current) return current;
  const schemaUrl = isV3 ? V3_MODULE_SCHEMA_URL : isV2 ? V2_MODULE_SCHEMA_URL : MODULE_SCHEMA_URL;
  const request = fetch(schemaUrl, {
    method: 'GET',
    headers: { Accept: 'application/octet-stream' },
  }).then(async (response) => {
    if (!response.ok) {
      throw new Error('Could not load the Concordium resolver schema (HTTP ' + response.status + ').');
    }
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength < 3) throw new Error('The Concordium resolver schema file is empty or invalid.');
    return bytes;
  }).catch((error) => {
    if (isV3) v3ModuleSchemaPromise = undefined;
    else if (isV2) v2ModuleSchemaPromise = undefined;
    else moduleSchemaPromise = undefined;
    throw error;
  });
  if (isV3) v3ModuleSchemaPromise = request;
  else if (isV2) v2ModuleSchemaPromise = request;
  else moduleSchemaPromise = request;
  return request;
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

/**
 * Resolve a NairaTag using only the Concordium Testnet resolver contract.
 * This function performs a read-only contract invocation and needs no wallet.
 * It returns null address for an unknown or disabled tag; it never uses the
 * shared NairaTag EVM API as a fallback.
 */
export async function resolveConcordiumTag(rawTag, { signal, resolverVersion = getConfiguredConcordiumResolverVersion() } = {}) {
  const tag = normalizeConcordiumTag(rawTag);
  const contract = configuredContractAddress(resolverVersion);
  const contractNameValue = resolverVersion === 'v3'
    ? V3_CONTRACT_NAME
    : resolverVersion === 'v2' ? V2_CONTRACT_NAME : CONTRACT_NAME;
  if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');

  const schema = await getModuleSchema(resolverVersion);
  if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');

  const client = new ConcordiumGRPCWebClient(TESTNET_GRPC_HOST, TESTNET_GRPC_PORT);
  const contractName = ContractName.fromString(contractNameValue);
  const entrypoint = EntrypointName.fromString(RECEIVE_NAME);
  const parameter = serializeUpdateContractParameters(
    contractName,
    entrypoint,
    tag,
    schema,
  );

  const result = await client.invokeContract({
    contract,
    method: ReceiveName.fromString(contractNameValue + '.' + RECEIVE_NAME),
    parameter,
    energy: Energy.create(RESOLVE_ENERGY_LIMIT),
  });

  if (!result) {
    throw new Error('Concordium Testnet returned no resolver result.');
  }
  if (result.tag !== 'success') {
    const reason = result.reason?.tag || 'contract invocation failed';
    throw new Error('Concordium resolver lookup failed: ' + reason + '.');
  }
  if (!result.returnValue) {
    throw new Error('The Concordium resolver returned no value.');
  }

  const decoded = deserializeReceiveReturnValue(
    result.returnValue.buffer.slice().buffer,
    schema,
    contractName,
    entrypoint,
  );
  const recipient = unwrapOption(decoded);
  if (recipient === null) {
    return {
      tag: '\u20A6' + tag,
      cleanTag: tag,
      accountAddress: null,
      network: 'Concordium Testnet',
      resolverVersion,
      contractAddress: contract.toString(),
    };
  }

  let accountAddress;
  try {
    accountAddress = AccountAddress.toBase58(AccountAddress.fromBase58(String(recipient)));
  } catch {
    throw new Error('The resolver returned an invalid Concordium account address.');
  }

  return {
    tag: '\u20A6' + tag,
    cleanTag: tag,
    accountAddress,
    network: 'Concordium Testnet',
    resolverVersion,
    contractAddress: contract.toString(),
  };
}

/** Request a server-attested Concordium link permit after Privy authentication. */
export async function requestConcordiumLinkPermit({ tag, controller, accessToken, signal }) {
  if (!accessToken) throw new Error('Sign in with NairaTag before linking your tag.');
  const response = await fetch('/api/concordium/link-permit', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    cache: 'no-store',
    signal,
    body: JSON.stringify({ tag, controller }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    throw new Error(result.error || 'Could not authorize this Concordium tag link.');
  }
  return result;
}

/** Reserve a globally unique NairaTag and request the Concordium claim permit. */
export async function requestConcordiumClaimPermit({ tag, controller, identityType = 'human', resolverVersion = 'v1', signal }) {
  const endpoint = resolverVersion === 'v3'
    ? '/api/concordium/v3/claim-permit'
    : resolverVersion === 'v2'
      ? '/api/concordium/v2/claim-permit'
      : '/api/concordium/claim-permit';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    cache: 'no-store',
    signal,
    body: JSON.stringify({ tag, controller, identityType, resolverVersion }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    throw new Error(result.error || 'Could not reserve this NairaTag for the Concordium account.');
  }
  return result;
}

/** Check Concordium tag and account eligibility without creating a reservation. */
export async function checkConcordiumClaimAvailability({ tag, controller, identityType = 'human', resolverVersion = getConfiguredConcordiumResolverVersion(), signal }) {
  const endpoint = resolverVersion === 'v3'
    ? '/api/concordium/v3/claim-permit'
    : '/api/concordium/v2/claim-permit';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    cache: 'no-store',
    signal,
    body: JSON.stringify({ action: 'availability', tag, controller, identityType }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    throw new Error(result.error || 'Could not check Concordium claim eligibility.');
  }
  return {
    available: result.available === true,
    code: result.code || 'claim_unavailable',
    error: result.error || null,
    message: result.message || null,
  };
}

/** Finalize a claim in the shared NairaTag database after Testnet resolution is confirmed. */
export async function confirmConcordiumTagClaim({ tag, controller, transactionHash, identityType = 'human', resolverVersion = 'v1', signal }) {
  const endpoint = resolverVersion === 'v3'
    ? '/api/concordium/v3/claim-confirm'
    : resolverVersion === 'v2'
      ? '/api/concordium/v2/claim-confirm'
      : '/api/concordium/claim-confirm';
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    cache: 'no-store',
    signal,
    body: JSON.stringify({ tag, controller, transactionHash, identityType, resolverVersion }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    throw new Error(result.error || 'The Concordium tag claim has not synchronized yet.');
  }
  return result;
}

/** Restore a Concordium account's existing public NairaTag from the canonical service. */
export async function getConcordiumClaimForAccount(controller, { signal } = {}) {
  const account = AccountAddress.toBase58(AccountAddress.fromBase58(String(controller || '')));
  const response = await fetch(`${CANONICAL_CLAIMS_API}?wallet=${encodeURIComponent(account)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) return null;
  const claim = result.claim;
  if (!result.hasClaim || !claim || claim.network !== 'Concordium Testnet' || claim.address !== account) return null;
  return {
    cleanTag: String(claim.cleanTag || claim.tag || '').replace(/^â‚¦/, '').toLowerCase(),
    tag: claim.tag,
    accountAddress: account,
    transactionHash: claim.txHash || claim.tx || null,
    network: claim.network,
  };
}

function permitBytes(value, expectedLength, label) {
  if (!Array.isArray(value)
    || value.length !== expectedLength
    || value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new Error('The link authorization contains an invalid ' + label + '.');
  }
  return value;
}

function encodeSchemaBase64(schema) {
  const bytes = new Uint8Array(schema);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

function identityTypeFromPermitKind(kind) {
  if (kind && typeof kind === 'object') {
    if (Object.hasOwn(kind, 'Agent')) return 'agent';
    if (Object.hasOwn(kind, 'Human')) return 'human';
    if (Array.isArray(kind.Enum) && kind.Enum[0]) {
      if (Object.hasOwn(kind.Enum[0], 'Agent')) return 'agent';
      if (Object.hasOwn(kind.Enum[0], 'Human')) return 'human';
    }
  }
  return null;
}

function validateLinkAuthorization(authorization, tag, controller, contract, resolverVersion = 'v1', identityType = 'human') {
  const permit = authorization?.permit;
  if (authorization?.ok !== true || authorization?.network !== 'Concordium Testnet' || !permit) {
    throw new Error('The NairaTag service did not return a valid Concordium link authorization.');
  }

  const permitContractIndex = Number(permit.contract?.index);
  const permitContractSubindex = Number(permit.contract?.subindex);
  const expectedTag = normalizeConcordiumTag(tag);
  const expiry = Date.parse(permit.expires_at);
  const structuredPermit = resolverVersion === 'v2' || resolverVersion === 'v3';
  const expectedDomain = resolverVersion === 'v3'
    ? V3_LINK_DOMAIN
    : resolverVersion === 'v2' ? V2_LINK_DOMAIN : LINK_DOMAIN;
  const permitKind = structuredPermit ? identityTypeFromPermitKind(permit.kind) : null;
  if (
    permit.domain !== expectedDomain
    || (structuredPermit && (authorization.resolverVersion !== resolverVersion || permitKind !== identityType || authorization.identityType !== identityType))
    || permit.network !== TESTNET_ID
    || permit.tag !== expectedTag
    || permit.controller !== controller
    || permitContractIndex !== Number(contract.index)
    || permitContractSubindex !== Number(contract.subindex)
    || !Number.isFinite(expiry)
    || expiry <= Date.now()
  ) {
    throw new Error('The link authorization does not match this tag, wallet, or deployed resolver. Request a new authorization.');
  }

  const identityIdHash = permitBytes(permit.identity_id_hash, 32, 'identity');
  const nonce = permitBytes(permit.nonce, 32, 'nonce');
  const signatureHex = String(authorization.signature || '').replace(/^0x/i, '');
  if (!/^[0-9a-f]{128}$/i.test(signatureHex)) {
    throw new Error('The link authorization signature is invalid. Request a new authorization.');
  }

  return {
    permit: {
      ...permit,
      contract: { index: BigInt(permitContractIndex), subindex: BigInt(permitContractSubindex) },
      identity_id_hash: identityIdHash,
      nonce,
      expires_at: new Date(expiry).toISOString(),
    },
    signature: signatureHex.toLowerCase(),
  };
}

/** Build, simulate, and submit the user-approved on-chain tag link transaction. */
export async function submitConcordiumTagLink({
  session,
  tag,
  authorization,
  resolverVersion: requestedResolverVersion,
  identityType: requestedIdentityType,
  signal,
}) {
  if (!session?.connection || !session.account) throw new Error('Connect your Concordium Testnet wallet first.');
  if (String(session.genesisHash || '').toLowerCase() !== CONCORDIUM_TESTNET.genesisHash) {
    throw new Error('Switch the Concordium Browser Wallet to Concordium Testnet before linking your tag.');
  }

  const resolverVersion = requestedResolverVersion || authorization?.resolverVersion || 'v1';
  const identityType = requestedIdentityType || authorization?.identityType || 'human';
  if (resolverVersion !== 'v1' && resolverVersion !== 'v2' && resolverVersion !== 'v3') throw new Error('Unsupported Concordium resolver version.');
  if (identityType !== 'human' && identityType !== 'agent') throw new Error('Choose a human or agent tag.');
  const cleanTag = normalizeConcordiumTag(tag);
  const controller = AccountAddress.toBase58(AccountAddress.fromBase58(String(session.account)));
  const contract = configuredContractAddress(resolverVersion);
  const schema = await getModuleSchema(resolverVersion);
  if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');

  const normalized = validateLinkAuthorization(authorization, cleanTag, controller, contract, resolverVersion, identityType);
  const contractNameValue = resolverVersion === 'v3'
    ? V3_CONTRACT_NAME
    : resolverVersion === 'v2' ? V2_CONTRACT_NAME : CONTRACT_NAME;
  const contractName = ContractName.fromString(contractNameValue);
  const receiveName = ReceiveName.fromString(contractNameValue + '.' + LINK_RECEIVE_NAME);
  const entrypoint = EntrypointName.fromString(LINK_RECEIVE_NAME);
  const parameterValue = {
    permit: normalized.permit,
    signature: normalized.signature,
  };
  const parameter = serializeUpdateContractParameters(contractName, entrypoint, parameterValue, schema);
  const rpc = new ConcordiumGRPCWebClient(TESTNET_GRPC_HOST, TESTNET_GRPC_PORT);
  const simulation = await rpc.invokeContract({
    invoker: AccountAddress.fromBase58(controller),
    contract,
    amount: CcdAmount.zero(),
    method: receiveName,
    parameter,
    energy: Energy.create(LINK_SIMULATION_ENERGY_LIMIT),
  });

  if (!simulation || simulation.tag !== 'success') {
    const reason = simulation?.reason?.tag;
    throw new Error(reason
      ? 'Concordium rejected the link before wallet approval (' + reason + '). Request a fresh authorization and try again.'
      : 'Concordium could not simulate the tag link. Request a fresh authorization and try again.');
  }
  if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');

  const usedEnergy = simulation.usedEnergy?.value;
  if (typeof usedEnergy !== 'bigint' || usedEnergy < 0n) {
    throw new Error('Concordium did not return a valid transaction fee estimate.');
  }
  const energyLimit = Energy.create(usedEnergy + (usedEnergy / 5n) + 2_000n);
  const typedParams = {
    parameters: {
      permit: {
        ...normalized.permit,
        contract: { index: Number(normalized.permit.contract.index), subindex: Number(normalized.permit.contract.subindex) },
      },
      signature: normalized.signature,
    },
    schema: { type: 'ModuleSchema', value: { toString: () => encodeSchemaBase64(schema) } },
  };

  let transactionHash;
  let sponsored = false;
  let sponsorAccount = null;
  if (authorization.operation === 'claim') {
    const response = await fetch('/api/concordium/sponsored-transaction', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      cache: 'no-store',
      signal,
      body: JSON.stringify({
        operation: 'claim',
        resolverVersion,
        identityType,
        sender: controller,
        tag: cleanTag,
        authorization,
      }),
    });
    const prepared = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(prepared.error || `Sponsor service failed (${response.status}).`);
    if (
      prepared.operation !== 'claim' ||
      prepared.resolverVersion !== resolverVersion ||
      ((resolverVersion === 'v2' || resolverVersion === 'v3') && prepared.identityType !== identityType) ||
      prepared.network !== 'testnet' ||
      prepared.resolverNetwork !== TESTNET_ID ||
      prepared.sender !== controller ||
      prepared.tag !== cleanTag ||
      !prepared.sponsor ||
      !prepared.sponsoredTransaction
    ) {
      throw new Error('The sponsor service returned a claim transaction that does not match this request.');
    }

    let sponsoredTransaction;
    try { sponsoredTransaction = Transaction.signableFromJSON(prepared.sponsoredTransaction); }
    catch { throw new Error('The sponsor service returned an invalid Concordium transaction.'); }
    if (sponsoredTransaction.version !== 1 || !sponsoredTransaction.signatures?.sponsor) {
      throw new Error('The claim transaction is not signed by a Concordium fee sponsor.');
    }

    const signed = Transaction.toJSON(sponsoredTransaction);
    const payload = signed.payload;
    const header = signed.header;
    const expectedParameter = Parameter.toHexString(parameter).toLowerCase();
    const expirySeconds = Number(header.expiry);
    if (
      header.sender !== controller ||
      header.sponsor?.account !== prepared.sponsor ||
      !Number.isFinite(expirySeconds) ||
      expirySeconds <= Math.floor(Date.now() / 1000) ||
      expirySeconds > Math.floor(Date.now() / 1000) + 6 * 60 ||
      payload.type !== 'update' ||
      String(payload.amount) !== '0' ||
      String(payload.address?.index) !== String(contract.index) ||
      String(payload.address?.subindex) !== String(contract.subindex) ||
      payload.receiveName !== contractNameValue + '.' + LINK_RECEIVE_NAME ||
      String(payload.message).toLowerCase() !== expectedParameter
    ) {
      throw new Error('The sponsored claim does not match the tag, account, or resolver request.');
    }

    const sponsorInfo = await new ConcordiumGRPCWebClient(TESTNET_GRPC_HOST, TESTNET_GRPC_PORT)
      .getAccountInfo(AccountAddress.fromBase58(prepared.sponsor));
    if (!await Transaction.verifySignature(sponsoredTransaction, sponsoredTransaction.signatures.sponsor, sponsorInfo)) {
      throw new Error('The Concordium sponsor signature could not be verified.');
    }
    sponsorAccount = prepared.sponsor;

    // The connected user still reviews and signs; the sponsor pays the network fee.
    const walletTransaction = prepared.sponsoredTransaction;
    const walletEnergy = walletTransaction?.header?.executionEnergyAmount;
    if (!Number.isSafeInteger(walletEnergy) || walletEnergy < 0) {
      throw new Error('The sponsor service returned an invalid wallet energy amount.');
    }
    transactionHash = await session.connection.signAndSendSponsoredTransaction(
      AccountAddress.fromBase58(controller),
      sponsoredTransaction,
      typeSchemaFromBase64(encodeSchemaBase64(getUpdateContractParameterSchema(schema, contractName, entrypoint))),
    );
    sponsored = true;
  } else {
    // Existing-tag linking keeps its current owner-paid flow until it has its own
    // issued-permit sponsorship validation path.
    transactionHash = await session.connection.signAndSendTransaction(
      session.account,
      AccountTransactionType.Update,
      {
        address: contract,
        amount: CcdAmount.zero(),
        receiveName,
        message: parameter,
        maxContractExecutionEnergy: energyLimit,
      },
      typedParams,
    );
  }

  const finalized = await rpc.waitForTransactionFinalization(
    TransactionHash.fromHexString(String(transactionHash)),
    120_000,
  );
  if (finalized?.summary?.transactionType !== 'update') {
    throw new Error('The link transaction did not finalize successfully on Concordium Testnet.');
  }

  const resolved = await resolveConcordiumTag(cleanTag, { resolverVersion });
  if (resolved.accountAddress !== controller) {
    throw new Error('The transaction finalized, but the resolver did not confirm the expected account. Check the transaction before retrying.');
  }

  return {
    tag: resolved.tag,
    accountAddress: resolved.accountAddress,
    transactionHash: String(transactionHash),
    explorerUrl: concordiumTransactionExplorerUrl(transactionHash),
    contractAddress: contract.toString(),
    identityType,
    resolverVersion,
    sponsored,
    sponsor: sponsorAccount,
  };
}


