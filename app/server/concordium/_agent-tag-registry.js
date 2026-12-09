import { ContractAddress } from '@concordium/web-sdk';
import { tokenAddressToBase58 } from '@concordium/web-sdk/cis2';

const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const MCP_URL = 'https://agent-registry-mcp.concordium.com/mcp';
const REGISTRY = Object.freeze({ index: 12802, subindex: 0, receiveName: 'CIS-8004.register' });

export function agentRegistryError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function supabase(path, { method = 'GET', body, prefer } = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw agentRegistryError(503, 'Concordium Agent Registry storage is not configured.');
  }
  let response;
  try {
    response = await fetch(new URL('/rest/v1/' + path, SUPABASE_URL), {
      method,
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: 'Bearer ' + SUPABASE_KEY,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw agentRegistryError(503, 'Concordium Agent Registry storage is temporarily unavailable.');
  }
  const text = await response.text();
  let value;
  try { value = text ? JSON.parse(text) : null; } catch { value = null; }
  if (!response.ok) {
    const message = value?.message || value?.hint || '';
    throw agentRegistryError(503, message.includes('schema cache') || message.includes('relation')
      ? 'Apply the Concordium agent-tag registry migration before registering agents.'
      : 'Concordium Agent Registry storage rejected the request.');
  }
  return value;
}

export async function callAgentRegistryTool(name, args) {
  let response;
  try {
    response = await fetch(MCP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'nairatag-' + name + '-' + Date.now(),
        method: 'tools/call',
        params: { name, arguments: args },
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw agentRegistryError(503, 'The Concordium Agent Registry service is temporarily unavailable.');
  }
  const envelope = await response.json().catch(() => ({}));
  if (!response.ok) throw agentRegistryError(502, 'The Concordium Agent Registry service rejected the request.');
  const result = envelope.result;
  const text = result?.content?.find((entry) => entry.type === 'text')?.text;
  let payload = result?.structuredContent || null;
  if (!payload && text) {
    try { payload = JSON.parse(text); } catch { /* Return the generic service error below. */ }
  }
  if (!payload || result?.isError) {
    throw agentRegistryError(502, text || 'The Concordium Agent Registry could not prepare this operation.');
  }
  return payload;
}

async function getRows(path) {
  const rows = await supabase(path);
  if (!Array.isArray(rows)) throw agentRegistryError(503, 'Concordium Agent Registry storage returned an invalid response.');
  return rows;
}

export async function getClaimedAgentTag(tag, accountAddress) {
  const query = new URLSearchParams({
    select: 'clean_tag,account_address,identity_type,tx_hash',
    clean_tag: 'eq.' + tag,
    account_address: 'eq.' + accountAddress,
    limit: '2',
  });
  const rows = await getRows('concordium_tag_claims?' + query.toString());
  if (rows.length !== 1) throw agentRegistryError(403, 'Only the Concordium account that claimed this tag can register it.');
  return rows[0];
}

export function nativeAgentBadgeFromTokenId(tokenId) {
  let value;
  try { value = BigInt(String(tokenId)); }
  catch { throw agentRegistryError(502, 'The Concordium Agent Registry returned an invalid token ID.'); }
  if (value < 0n || value > 18446744073709551615n) {
    throw agentRegistryError(502, 'The Concordium Agent Registry returned an invalid token ID.');
  }
  const id = Array.from({ length: 8 }, (_, index) => Number((value >> BigInt(index * 8)) & 255n)
    .toString(16).padStart(2, '0')).join('');
  return tokenAddressToBase58({
    contract: ContractAddress.create(REGISTRY.index, REGISTRY.subindex),
    id,
  });
}

export async function getRegisteredNativeAgentTag({ tag, accountAddress }) {
  const claim = await getClaimedAgentTag(tag, accountAddress);
  const record = await getAgentTagRegistryRecord(tag);
  if (!record || record.status !== 'registered' || !record.token_id) {
    throw agentRegistryError(403, 'This NairaTag must be registered in the Concordium Agent Registry before swapping.');
  }
  if (record.account_address !== claim.account_address) {
    throw agentRegistryError(403, 'The Concordium Agent Registry owner does not match this claimed tag.');
  }
  return { ...record, badge: nativeAgentBadgeFromTokenId(record.token_id) };
}

export async function getAgentTagRegistryRecord(tag) {
  const query = new URLSearchParams({
    select: 'clean_tag,account_address,agent_uri,card_json,card_hash,status,registration_tx_hash,token_id',
    clean_tag: 'eq.' + tag,
    limit: '2',
  });
  const rows = await getRows('concordium_agent_tag_registry?' + query.toString());
  if (rows.length > 1) throw agentRegistryError(503, 'The Concordium agent-tag registry contains duplicate tag records.');
  return rows[0] || null;
}

export async function ensureNativeAgentCard({ tag, accountAddress }) {
  const claim = await getClaimedAgentTag(tag, accountAddress);
  const existing = await getAgentTagRegistryRecord(tag);
  if (existing) {
    if (existing.account_address !== claim.account_address) {
      throw agentRegistryError(409, 'The saved Agent Card belongs to a different Concordium account.');
    }
    return { claim, record: existing };
  }

  const agentUri = 'https://concordium.nairatag.ng/api/concordium-agent-card/' + encodeURIComponent(tag);
  const built = await callAgentRegistryTool('build_agent_card', {
    network: 'testnet',
    name: '₦' + tag.toUpperCase(),
    description: 'A verified NairaTag identity owned by a Concordium Testnet account. The tag resolves to its owner and supports verified tag-to-tag payment offers over A2A.',
    agent_uri: agentUri,
    owner_account: claim.account_address,
    skills: [{
      id: 'nairatag-verified-tag-payment',
      name: 'Verified tag-to-tag payment',
      description: 'Receive a structured NairaTag payment offer, verify both CIS-8004 badges and Concordium ID owner proofs, then return the exact Concordium Testnet settlement terms for wallet approval.',
      tags: ['payments', 'concordium', 'nairatag'],
    }],
    external_reference: null,
  });
  const cardJson = String(built.agent_card_json || '');
  if (!cardJson || Buffer.byteLength(cardJson, 'utf8') > 32768 || !/^[0-9a-f]{64}$/i.test(built.metadata_hash_hex || '')) {
    throw agentRegistryError(502, 'The Concordium service returned an invalid Agent Card.');
  }
  let card;
  try { card = JSON.parse(cardJson); } catch { throw agentRegistryError(502, 'The Concordium service returned invalid Agent Card JSON.'); }
  if (built.network !== 'testnet' || card.url !== agentUri) {
    throw agentRegistryError(502, 'The Agent Card does not match this Testnet tag URL.');
  }

  const insertQuery = new URLSearchParams({ on_conflict: 'clean_tag' });
  await supabase('concordium_agent_tag_registry?' + insertQuery.toString(), {
    method: 'POST',
    body: {
      clean_tag: tag,
      account_address: claim.account_address,
      claim_tx_hash: claim.tx_hash.toLowerCase(),
      agent_uri: agentUri,
      card_json: cardJson,
      card_hash: built.metadata_hash_hex.toLowerCase(),
      status: 'card_ready',
    },
    prefer: 'resolution=ignore-duplicates,return=minimal',
  });

  const record = await getAgentTagRegistryRecord(tag);
  if (!record || record.account_address !== claim.account_address || record.agent_uri !== agentUri) {
    throw agentRegistryError(503, 'The Agent Card could not be saved for this tag.');
  }
  return { claim, record };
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

function bytesToHex(value) {
  return Array.isArray(value) ? value.map((byte) => Number(byte).toString(16).padStart(2, '0')).join('') : '';
}

function agentCandidates(value, result = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => agentCandidates(item, result));
    return result;
  }
  if (!value || typeof value !== 'object') return result;
  if (value.agent_uri || value.agentUri) result.push(value);
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'agent_uri' && key !== 'agentUri') agentCandidates(child, result);
  }
  return result;
}

function ownerAddress(value) {
  const raw = typeof value === 'object' && value
    ? value.account || value.address || value.value || ''
    : value;
  const text = String(raw || '').trim();
  return text.includes(':') ? text.split(':').pop() : text;
}

async function findNativeAgentByUri(accountAddress, agentUri) {
  const result = await callAgentRegistryTool('agents_by_owner', { network: 'testnet', owner_account: accountAddress });
  return agentCandidates(result).find((agent) => String(agent.agent_uri || agent.agentUri || '') === agentUri
    && ownerAddress(agent.owner_account || agent.owner || accountAddress) === accountAddress) || null;
}

async function saveRegisteredAgent(tag, tokenId, transactionHash = null) {
  return supabase('concordium_agent_tag_registry?clean_tag=eq.' + encodeURIComponent(tag), {
    method: 'PATCH',
    body: {
      status: 'registered',
      ...(transactionHash ? { registration_tx_hash: transactionHash.toLowerCase() } : {}),
      token_id: String(tokenId),
      updated_at: new Date().toISOString(),
    },
    prefer: 'return=minimal',
  });
}

export async function buildNativeAgentRegistration({ tag, accountAddress }) {
  const { claim, record } = await ensureNativeAgentCard({ tag, accountAddress });
  if (record.status === 'registered') {
    return {
      network: 'testnet',
      tag,
      sender: claim.account_address,
      agentUri: record.agent_uri,
      metadataHash: record.card_hash,
      contractAddress: REGISTRY,
      receiveName: REGISTRY.receiveName,
      alreadyRegistered: true,
      tokenId: record.token_id,
      badge: nativeAgentBadgeFromTokenId(record.token_id),
      transactionHash: record.registration_tx_hash,
    };
  }

  const existingAgent = await findNativeAgentByUri(claim.account_address, record.agent_uri);
  const existingTokenId = existingAgent?.token_id ?? existingAgent?.tokenId ?? existingAgent?.agent_id ?? existingAgent?.agentId ?? existingAgent?.id;
  if (existingTokenId !== undefined && /^[0-9]+$/.test(String(existingTokenId))) {
    await saveRegisteredAgent(tag, existingTokenId);
    return {
      network: 'testnet',
      tag,
      sender: claim.account_address,
      agentUri: record.agent_uri,
      metadataHash: record.card_hash,
      contractAddress: REGISTRY,
      receiveName: REGISTRY.receiveName,
      alreadyRegistered: true,
      tokenId: String(existingTokenId),
      badge: nativeAgentBadgeFromTokenId(existingTokenId),
      transactionHash: record.registration_tx_hash,
    };
  }

  const payload = await callAgentRegistryTool('build_register', {
    network: 'testnet',
    sender: claim.account_address,
    agent_uri: record.agent_uri,
    metadata_hash_hex: record.card_hash,
    external_reference: null,
  });
  const parameter = payload.parameter_json || {};
  const uri = unwrapOption(parameter.agent_uri);
  const hash = bytesToHex(unwrapOption(parameter.metadata_hash));
  const externalReference = unwrapOption(parameter.external_reference);
  if (payload.network !== 'testnet'
    || payload.sender !== claim.account_address
    || Number(payload.contract_address?.index) !== REGISTRY.index
    || Number(payload.contract_address?.subindex) !== REGISTRY.subindex
    || payload.receive_name !== REGISTRY.receiveName
    || !/^[0-9a-f]+$/i.test(payload.parameter_hex || '')
    || !Number.isInteger(Number(payload.suggested_energy))
    || Number(payload.suggested_energy) <= 0
    || uri !== record.agent_uri
    || hash !== record.card_hash
    || externalReference !== null) {
    throw agentRegistryError(502, 'The registration payload does not match the claimed tag, card, or Testnet registry.');
  }

  return {
    network: 'testnet',
    tag,
    sender: claim.account_address,
    agentUri: record.agent_uri,
    metadataHash: record.card_hash,
    contractAddress: REGISTRY,
    receiveName: REGISTRY.receiveName,
    parameterHex: payload.parameter_hex.toLowerCase(),
    energy: Number(payload.suggested_energy),
  };
}

export async function confirmNativeAgentRegistration({ tag, accountAddress, transactionHash }) {
  const { claim, record } = await ensureNativeAgentCard({ tag, accountAddress });
  const agent = await findNativeAgentByUri(claim.account_address, record.agent_uri);
  const tokenId = agent?.token_id ?? agent?.tokenId ?? agent?.agent_id ?? agent?.agentId ?? agent?.id;
  if (tokenId === undefined || !/^[0-9]+$/.test(String(tokenId))) {
    throw agentRegistryError(202, 'The Agent Registry is still indexing the registration. Check again in a few seconds.');
  }

  await saveRegisteredAgent(tag, tokenId, transactionHash);
  return {
    tag,
    accountAddress: claim.account_address,
    agentUri: record.agent_uri,
    tokenId: String(tokenId),
    badge: nativeAgentBadgeFromTokenId(tokenId),
  };
}
