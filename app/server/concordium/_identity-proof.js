import {
  AccountAddress,
  Web3StatementBuilder,
  verifyMessageSignature,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { createHash, randomBytes } from 'node:crypto';
import { getRegisteredNativeAgentTag } from './_agent-tag-registry.js';

const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const VERIFIER_URL = 'https://web3id-verifier.testnet.concordium.com/v0/verify';
const REGISTRY_API = 'https://agent-registry-mcp.concordium.com';
const IDENTITY_PROVIDER_INDICES = [0, 1, 2, 3, 4, 5, 6, 7];

export function identityHttpError(status, message, code = 'CONCORDIUM_ID_PROOF_ERROR') {
  return Object.assign(new Error(message), { status, code });
}

export function normalizeIdentityAccount(value) {
  try { return AccountAddress.toBase58(AccountAddress.fromBase58(String(value || '').trim())); }
  catch { throw identityHttpError(400, 'Connect a valid Concordium Testnet account.'); }
}

export function normalizeIdentitySubject(value) {
  const subject = String(value || '').trim().replace(/^[₦$@#]/, '').toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9:_-]{0,198}[a-z0-9_])?$/.test(subject)) {
    throw identityHttpError(400, 'A valid NairaTag or agent reference is required.');
  }
  return subject;
}

export function normalizeIdentityBadge(value) {
  const badge = String(value || '').trim().replace(/^.*cis-2:/i, '');
  if (!/^[1-9A-HJ-NP-Za-km-z]{10,64}$/.test(badge)) {
    throw identityHttpError(400, 'A valid Concordium Testnet Agent Registry badge is required.');
  }
  return badge;
}

export function buildHumanIdentityStatement() {
  return new Web3StatementBuilder()
    .addForIdentityCredentials(IDENTITY_PROVIDER_INDICES, (builder) => builder.addMinimumAge(18))
    .getStatements();
}

async function supabase(path, { method = 'GET', body, prefer } = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw identityHttpError(503, 'The Concordium identity verification database is not configured.', 'ID_PROOF_STORAGE_NOT_CONFIGURED');
  }
  let response;
  try {
    response = await fetch(new URL(`/rest/v1/${path}`, SUPABASE_URL), {
      method,
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw identityHttpError(503, 'Concordium identity verification storage is temporarily unavailable.', 'ID_PROOF_STORAGE_UNAVAILABLE');
  }
  const text = await response.text();
  let value;
  try { value = text ? JSON.parse(text) : null; } catch { value = null; }
  if (!response.ok) {
    const detail = value?.message || '';
    throw identityHttpError(503, detail.includes('function') || detail.includes('schema cache')
      ? 'Apply the Concordium identity proof migration before verification.'
      : 'Concordium identity verification storage rejected the request.', 'ID_PROOF_STORAGE_ERROR');
  }
  return value;
}

function rpc(name, body) {
  return supabase(`rpc/${name}`, { method: 'POST', body });
}

function grpcClient() {
  return new ConcordiumGRPCNodeClient(
    process.env.CONCORDIUM_TESTNET_GRPC_HOST || 'grpc.testnet.concordium.com',
    Number(process.env.CONCORDIUM_TESTNET_GRPC_PORT || 20000),
    credentials.createSsl(),
  );
}

async function verifyRegistryBadgeOwner(badgeInput, account) {
  const badge = normalizeIdentityBadge(badgeInput);
  let response;
  try {
    const url = new URL(`/v1/check-badge/${encodeURIComponent(badge)}`, REGISTRY_API);
    url.searchParams.set('network', 'testnet');
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw identityHttpError(503, 'The Concordium Testnet Agent Registry is temporarily unavailable.', 'ID_PROOF_REGISTRY_UNAVAILABLE');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw identityHttpError(503, 'The Concordium Testnet Agent Registry could not verify this agent.', 'ID_PROOF_REGISTRY_ERROR');
  }

  const onChain = result.on_chain || {};
  const checks = result.checks || {};
  const active = String(onChain.status || '').toLowerCase() === 'active'
    && checks.status_active === true;
  const valid = result.badge_valid === true
    && checks.on_chain_agent_found === true
    && checks.hash_matches_on_chain === true
    && String(result.network || '').toLowerCase() === 'testnet'
    && active;
  const owner = onChain.owner_account || onChain.owner || null;
  if (!valid) {
    throw identityHttpError(409, 'This Concordium agent badge is not active and valid on Testnet.', 'ID_PROOF_AGENT_BADGE_INVALID');
  }
  if (String(owner || '').trim() !== account) {
    throw identityHttpError(403, 'Connect the Concordium account that owns this registered agent.', 'ID_PROOF_AGENT_OWNER_MISMATCH');
  }
  return { badge, owner, tokenId: result.token_id === undefined ? null : String(result.token_id) };
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export async function issueHumanProofChallenge(accountInput, subjectInput, badgeInput) {
  const account = normalizeIdentityAccount(accountInput);
  const subjectRef = normalizeIdentitySubject(subjectInput);
  const { badge } = await verifyRegistryBadgeOwner(badgeInput, account);
  const challenge = randomBytes(32).toString('hex');
  const statement = buildHumanIdentityStatement();
  const message = [
    'NairaTag Concordium ID proof v1',
    `account=${account}`,
    `subject=${subjectRef}`,
    `agent_badge=${badge}`,
    `challenge=${challenge}`,
    'purpose=prove-an-18-or-older-human-operator-for-agent',
  ].join('\n');
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  await supabase('concordium_identity_challenges', {
    method: 'POST',
    body: [{
      challenge,
      concordium_account: account,
      subject_ref: subjectRef,
      agent_badge: badge,
      statement,
      message,
      expires_at: expiresAt,
    }],
    prefer: 'return=minimal',
  });
  return { challenge, account, subjectRef, statement, message, expiresAt };
}

export async function verifyHumanProof({ account: accountInput, challenge, badge: badgeInput, presentation, signature }) {
  const account = normalizeIdentityAccount(accountInput);
  const badge = normalizeIdentityBadge(badgeInput);
  const proofChallenge = String(challenge || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(proofChallenge) || !presentation || typeof presentation !== 'object'
    || Array.isArray(presentation) || JSON.stringify(presentation).length > 100_000) {
    throw identityHttpError(400, 'The Concordium proof request is invalid. Request a fresh challenge.');
  }
  if (!signature || typeof signature !== 'object' || Array.isArray(signature)) {
    throw identityHttpError(400, 'Sign the Concordium ID proof challenge in your wallet.');
  }

  const challengeRows = await supabase(
    `concordium_identity_challenges?select=challenge,concordium_account,subject_ref,agent_badge,statement,message,expires_at,consumed_at&challenge=eq.${encodeURIComponent(proofChallenge)}&concordium_account=eq.${encodeURIComponent(account)}&agent_badge=eq.${encodeURIComponent(badge)}&consumed_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}`,
  );
  const storedChallenge = Array.isArray(challengeRows) ? challengeRows[0] : null;
  if (!storedChallenge || storedChallenge.challenge !== proofChallenge
    || storedChallenge.concordium_account !== account || storedChallenge.agent_badge !== badge) {
    throw identityHttpError(409, 'This Concordium ID proof request expired or was already used. Start again.');
  }
  const challengeRecord = {
    challenge: storedChallenge.challenge,
    account: storedChallenge.concordium_account,
    subjectRef: storedChallenge.subject_ref,
    agentBadge: storedChallenge.agent_badge,
    statement: storedChallenge.statement,
    message: storedChallenge.message,
    expiresAt: storedChallenge.expires_at,
  };

  await verifyRegistryBadgeOwner(badge, account);

  const client = grpcClient();
  const accountInfo = await client.getAccountInfo(AccountAddress.fromBase58(account)).catch(() => null);
  if (!accountInfo) throw identityHttpError(409, 'The connected Concordium account is not active on Testnet.');
  let accountSignatureValid = false;
  try { accountSignatureValid = await verifyMessageSignature(challengeRecord.message, signature, accountInfo); }
  catch { accountSignatureValid = false; }
  if (!accountSignatureValid) {
    throw identityHttpError(403, 'The Concordium account signature does not match this proof request.');
  }

  let verifierResponse;
  try {
    verifierResponse = await fetch(VERIFIER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(presentation),
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw identityHttpError(503, 'Concordium’s Testnet proof verifier is temporarily unavailable.', 'ID_PROOF_VERIFIER_UNAVAILABLE');
  }
  const verifierResult = await verifierResponse.json().catch(() => null);
  if (!verifierResponse.ok || !verifierResult?.request
    || String(verifierResult.request.challenge || '').toLowerCase() !== proofChallenge
    || stableJson(verifierResult.request.statement) !== stableJson(challengeRecord.statement)) {
    throw identityHttpError(422, 'Concordium could not verify the age proof for this NairaTag request.', 'ID_PROOF_INVALID');
  }

  // Consume only after all external verification succeeds. The database update
  // remains atomic, so concurrent submissions can finalize the challenge once.
  const consumedChallenge = await rpc('concordium_consume_human_proof_challenge', {
    p_challenge: proofChallenge,
    p_concordium_account: account,
    p_agent_badge: badge,
  });
  if (!consumedChallenge || consumedChallenge.challenge !== proofChallenge
    || consumedChallenge.account !== account || consumedChallenge.agentBadge !== badge) {
    throw identityHttpError(409, 'This Concordium ID proof request expired or was already used. Start again.');
  }

  const proofHash = createHash('sha256').update(stableJson(presentation)).digest('hex');
  const verifiedAt = new Date().toISOString();
  const records = await supabase('concordium_human_verifications?on_conflict=concordium_account,subject_ref', {
    method: 'POST',
    body: [{
      concordium_account: account,
      subject_ref: challengeRecord.subjectRef,
      agent_badge: badge,
      proof_hash: proofHash,
      statement: challengeRecord.statement,
      verifier: 'concordium_testnet_web3id_verifier',
      verifier_block: verifierResult.blockHash || verifierResult.block || null,
      verified_at: verifiedAt,
    }],
    prefer: 'resolution=merge-duplicates,return=representation',
  });
  const record = Array.isArray(records) ? records[0] : null;
  if (!record) throw identityHttpError(503, 'The verified human-account link could not be saved.');

  return {
    valid: true,
    verified: true,
    network: 'Concordium Testnet',
    account,
    subjectRef: challengeRecord.subjectRef,
    agentBadge: badge,
    proofHash,
    statement: challengeRecord.statement,
    verifiedAt: record.verified_at || verifiedAt,
    verifierBlock: record.verifier_block || null,
  };
}

export async function getHumanProofStatus({ account: accountInput, subjectRef: subjectInput, badge: badgeInput }) {
  const account = normalizeIdentityAccount(accountInput);
  const subjectRef = normalizeIdentitySubject(subjectInput);
  const badge = normalizeIdentityBadge(badgeInput);
  await verifyRegistryBadgeOwner(badge, account);

  const query = new URLSearchParams({
    select: 'concordium_account,subject_ref,agent_badge,proof_hash,verifier,verifier_block,verified_at',
    concordium_account: `eq.${account}`,
    subject_ref: `eq.${subjectRef}`,
    agent_badge: `eq.${badge}`,
    limit: '1',
  });
  const rows = await supabase(`concordium_human_verifications?${query.toString()}`);
  const record = Array.isArray(rows) ? rows[0] : null;
  if (!record) return { verified: false, account, subjectRef, agentBadge: badge };
  return {
    verified: true,
    valid: true,
    network: 'Concordium Testnet',
    account: record.concordium_account,
    subjectRef: record.subject_ref,
    agentBadge: record.agent_badge,
    proofHash: record.proof_hash,
    verifier: record.verifier,
    verifierBlock: record.verifier_block || null,
    verifiedAt: record.verified_at,
  };
}

/** Returns whether a tag has an active registry badge and a current Concordium ID proof. */
export async function getTagIdentityVerificationStatus({ tag: tagInput, accountAddress: accountInput }) {
  const account = normalizeIdentityAccount(accountInput);
  const tag = normalizeIdentitySubject(tagInput);
  let registration;
  try {
    registration = await getRegisteredNativeAgentTag({ tag, accountAddress: account });
  } catch (error) {
    if (Number(error?.status) === 403 || Number(error?.status) === 404) {
      return {
        ok: true,
        tag,
        accountAddress: account,
        registered: false,
        verified: false,
        error: error.message || 'Register this NairaTag in the Concordium Agent Registry first.',
      };
    }
    throw error;
  }

  const registryBadge = await verifyRegistryBadgeOwner(registration.badge, account);
  const query = new URLSearchParams({
    select: 'concordium_account,subject_ref,agent_badge,proof_hash,verified_at',
    concordium_account: `eq.${account}`,
    subject_ref: `eq.${tag}`,
    agent_badge: `eq.${registration.badge}`,
    limit: '1',
  });
  const rows = await supabase(`concordium_human_verifications?${query.toString()}`);
  const proof = Array.isArray(rows) ? rows[0] : null;
  return {
    ok: true,
    tag,
    accountAddress: account,
    registered: true,
    badge: registration.badge,
    tokenId: registration.token_id,
    registryOwner: registryBadge.owner,
    verified: Boolean(proof),
    ...(proof ? { verifiedAt: proof.verified_at, proofHash: proof.proof_hash } : {}),
    ...(!proof ? { error: 'Verify the human owner with Concordium ID before swapping.' } : {}),
  };
}

export async function requireVerifiedTagIdentity({ tag, accountAddress }) {
  const status = await getTagIdentityVerificationStatus({ tag, accountAddress });
  if (!status.registered || !status.verified) {
    throw identityHttpError(403, status.error || 'Both NairaTags must be registered and verified with Concordium ID before swapping.',
      !status.registered ? 'TAG_NOT_REGISTERED' : 'TAG_NOT_ID_VERIFIED');
  }
  return status;
}
