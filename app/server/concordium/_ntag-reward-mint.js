import {
  AccountAddress,
  buildAccountSigner,
  parseWallet,
  TransactionHash,
  TransactionExpiry,
} from '@concordium/web-sdk';
import { Transaction } from '@concordium/web-sdk/transactions';
import * as PLT from '@concordium/web-sdk/plt';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { createHmac, randomUUID } from 'node:crypto';

const SUPABASE_URL = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const TESTNET_GENESIS_HASH = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';

export function mintHttpError(status, message, code = 'CONCORDIUM_NTAG_MINT_ERROR') {
  return Object.assign(new Error(message), { status, code });
}

async function supabase(path, { method = 'GET', body, prefer } = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw mintHttpError(503, 'The Concordium NTAG reward database is not configured.', 'NTAG_STORAGE_NOT_CONFIGURED');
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
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw mintHttpError(503, 'Concordium NTAG reward storage is temporarily unavailable.', 'NTAG_STORAGE_UNAVAILABLE');
  }
  const text = await response.text();
  let value;
  try { value = text ? JSON.parse(text) : null; } catch { value = null; }
  if (!response.ok) {
    const message = value?.message || value?.hint || '';
    throw mintHttpError(503, message.includes('function') || message.includes('schema cache')
      ? 'Apply the Concordium sponsored NTAG migration before minting rewards.'
      : 'Concordium NTAG reward storage rejected the request.', 'NTAG_STORAGE_ERROR');
  }
  return value;
}

async function rpc(name, args) {
  return supabase(`rpc/${name}`, { method: 'POST', body: args });
}

function newGrpcClient() {
  return new ConcordiumGRPCNodeClient(
    process.env.CONCORDIUM_TESTNET_GRPC_HOST || 'grpc.testnet.concordium.com',
    Number(process.env.CONCORDIUM_TESTNET_GRPC_PORT || 20000),
    credentials.createSsl(),
  );
}

function walletFromEnv(name) {
  const text = String(process.env[name] || '').trim();
  if (!text) throw mintHttpError(503, `The ${name} server secret is not configured.`, 'NTAG_MINT_SIGNER_NOT_CONFIGURED');
  let wallet;
  try { wallet = parseWallet(text); }
  catch { throw mintHttpError(503, `The ${name} Concordium wallet export is invalid.`, 'NTAG_MINT_SIGNER_INVALID'); }
  if (String(wallet.environment || '').toLowerCase() !== 'testnet') {
    throw mintHttpError(503, `The ${name} wallet export must be for Concordium Testnet.`, 'NTAG_MINT_WRONG_NETWORK');
  }
  return { account: AccountAddress.fromBase58(wallet.value.address), signer: buildAccountSigner(wallet) };
}

function serializeSignedTransaction(transaction) {
  return JSON.parse(JSON.stringify(Transaction.toJSON(transaction), (_key, value) => {
    if (typeof value === 'bigint') {
      return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
        ? Number(value)
        : value.toString();
    }
    return value;
  }));
}

function toHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

async function reserveSponsorSlot(senderAccount, req) {
  const ip = String(req.headers?.['x-real-ip'] || req.headers?.['x-forwarded-for'] || 'unknown')
    .split(',')[0].trim().slice(0, 128) || 'unknown';
  const requesterHash = createHmac('sha256', SUPABASE_KEY).update(ip).digest('hex');
  let response;
  try {
    response = await fetch(new URL('/rest/v1/rpc/concordium_reserve_sponsor_slot', SUPABASE_URL), {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_request_id: randomUUID(),
        p_subject_account: senderAccount,
        p_requester_hash: requesterHash,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw mintHttpError(503, 'Sponsor rate protection is temporarily unavailable.', 'SPONSOR_LIMIT_UNAVAILABLE');
  }
  if (!response.ok) {
    throw mintHttpError(503, 'Apply the Concordium sponsor limits migration before sponsoring reward mints.', 'SPONSOR_LIMIT_NOT_CONFIGURED');
  }
  if (await response.json().catch(() => false) !== true) {
    throw mintHttpError(429, 'The Concordium NTAG sponsor has reached its transaction limit. Try again later.', 'SPONSOR_LIMIT_REACHED');
  }
}

async function loadMintConfig(client, lease) {
  const envTokenId = String(process.env.CONCORDIUM_NTAG_TOKEN_ID || '').trim();
  if (!envTokenId || lease.tokenId !== envTokenId) {
    throw mintHttpError(503, 'The issued NTAG Testnet token ID is not configured consistently in the app and reward ledger.', 'NTAG_TOKEN_NOT_CONFIGURED');
  }
  if (!lease.governanceAccount) {
    throw mintHttpError(503, 'The NTAG Testnet governance account is not configured in the reward ledger.', 'NTAG_GOVERNANCE_NOT_CONFIGURED');
  }

  const governance = walletFromEnv('CONCORDIUM_NTAG_GOVERNANCE_WALLET_JSON');
  const sponsor = walletFromEnv('CONCORDIUM_SPONSOR_WALLET_JSON');
  const governanceText = AccountAddress.toBase58(governance.account);
  const sponsorText = AccountAddress.toBase58(sponsor.account);
  if (governanceText !== String(lease.governanceAccount).trim()) {
    throw mintHttpError(503, 'The NTAG signing wallet does not match the configured on-chain governance account.', 'NTAG_GOVERNANCE_MISMATCH');
  }
  if (governanceText === sponsorText) {
    throw mintHttpError(503, 'Use a separate Concordium Testnet account for NTAG governance and fee sponsorship.', 'NTAG_SPONSOR_MUST_BE_SEPARATE');
  }

  let tokenId;
  try { tokenId = PLT.TokenId.fromString(envTokenId); }
  catch { throw mintHttpError(503, 'The configured Concordium NTAG token ID is invalid.', 'NTAG_TOKEN_ID_INVALID'); }
  let token;
  try { token = await PLT.Token.fromId(client, tokenId); }
  catch { throw mintHttpError(503, 'The configured NTAG PLT could not be found on Concordium Testnet.', 'NTAG_TOKEN_NOT_FOUND'); }

  const state = token.moduleState || {};
  const onChainGovernance = state.governanceAccount
    ? PLT.CborAccountAddress.toBase58(state.governanceAccount)
    : '';
  if (onChainGovernance !== governanceText || state.mintable !== true || state.paused === true) {
    throw mintHttpError(503, 'The configured NTAG PLT is not mintable by the configured Testnet governance wallet.', 'NTAG_MINT_NOT_AVAILABLE');
  }
  if (Number(token.info.state.decimals) !== Number(lease.tokenDecimals) || Number(lease.tokenDecimals) !== 6) {
    throw mintHttpError(503, 'The issued NTAG decimals do not match the reward ledger configuration.', 'NTAG_DECIMALS_MISMATCH');
  }

  const sponsorInfo = await client.getAccountInfo(sponsor.account).catch(() => null);
  if (!sponsorInfo || sponsorInfo.accountAmount.microCcdAmount < 100_000n) {
    throw mintHttpError(503, 'The Concordium Testnet sponsor account needs CCD for reward mint fees.', 'NTAG_SPONSOR_UNFUNDED');
  }

  return { tokenId, token, governance, sponsor, decimals: Number(token.info.state.decimals) };
}

async function makeSponsoredMint(client, lease, req, prepareRpc = 'concordium_ntag_prepare_mint') {
  const config = await loadMintConfig(client, lease);
  const recipient = AccountAddress.fromBase58(String(lease.account || '').trim());
  const recipientText = AccountAddress.toBase58(recipient);
  const [governanceInfo, recipientInfo] = await Promise.all([
    client.getAccountInfo(config.governance.account).catch(() => null),
    client.getAccountInfo(recipient).catch(() => null),
  ]);
  if (!governanceInfo || !recipientInfo) {
    throw mintHttpError(409, 'The reward recipient is not an active Concordium Testnet account.', 'NTAG_REWARD_ACCOUNT_NOT_ACTIVE');
  }

  const amountAtomic = BigInt(String(lease.amountAtomic || '0'));
  if (amountAtomic <= 0n || amountAtomic > 100_000_000_000_000n) {
    throw mintHttpError(409, 'The saved NTAG reward amount is outside the approved allocation limit.', 'NTAG_REWARD_AMOUNT_INVALID');
  }
  const amount = PLT.TokenAmount.create(amountAtomic, config.decimals);
  const operations = [];
  if (config.token.moduleState.allowList === true) {
    const readAllowListState = (accountInfo) => {
      const tokenAccount = (accountInfo.accountTokens || []).find((entry) => entry.id?.value === config.tokenId.value);
      if (!tokenAccount?.state?.moduleState) return {};
      try { return PLT.Cbor.decode(tokenAccount.state.moduleState) || {}; }
      catch { return {}; }
    };
    const governanceAllowState = readAllowListState(governanceInfo);
    const recipientAllowState = readAllowListState(recipientInfo);
    if (governanceAllowState.allowList !== true) {
      operations.push({ [PLT.TokenOperationType.AddAllowList]: {
        target: PLT.CborAccountAddress.fromAccountAddress(config.governance.account),
      } });
    }
    if (recipientText !== AccountAddress.toBase58(config.governance.account) && recipientAllowState.allowList !== true) {
      operations.push({ [PLT.TokenOperationType.AddAllowList]: {
        target: PLT.CborAccountAddress.fromAccountAddress(recipient),
      } });
    }
  }
  operations.push({ [PLT.TokenOperationType.Mint]: { amount } });
  if (recipientText !== AccountAddress.toBase58(config.governance.account)) {
    operations.push({ [PLT.TokenOperationType.Transfer]: {
      amount,
      recipient: PLT.CborAccountAddress.fromAccountAddress(recipient),
    } });
  }
  const payload = PLT.createTokenUpdatePayload(config.tokenId, operations);

  await reserveSponsorSlot(lease.account, req);
  const { nonce } = await client.getNextAccountNonce(config.governance.account);
  const sponsorable = Transaction.tokenUpdate(payload)
    .addMetadata({
      sender: config.governance.account,
      nonce,
      expiry: TransactionExpiry.futureMinutes(10),
    })
    .addSponsor(config.sponsor.account)
    .build();
  const sponsored = await Transaction.sponsor(sponsorable, config.sponsor.signer);
  const finalized = await Transaction.signAndFinalize(sponsored, config.governance.signer);
  const transactionHash = toHex(Transaction.getAccountTransactionHash(finalized));
  const signedTransaction = serializeSignedTransaction(finalized);

  const prepared = await rpc(prepareRpc, {
    p_reward_id: lease.rewardId,
    p_lease_token: lease.leaseToken,
    p_transaction_hash: transactionHash,
    p_signed_transaction: signedTransaction,
  });
  if (prepared !== true) throw mintHttpError(503, 'The signed NTAG mint could not be saved safely before broadcast.', 'NTAG_MINT_NOT_PERSISTED');

  return { finalized, transactionHash, signedTransaction, recipient: recipientText };
}

async function awaitFinality(client, transactionHash) {
  const hash = TransactionHash.fromHexString(transactionHash);
  let timeout;
  try {
    return await Promise.race([
      client.waitForTransactionFinalization(hash),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('FINALITY_PENDING')), 18000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function processNtagMintWithRpcs(rewardId, req, rpcs) {
  const leaseToken = randomUUID();
  const leaseArgs = rpcs.agentClaim
    ? { p_reward_id: rewardId, p_lease_token: leaseToken }
    : { p_lease_token: leaseToken, p_preferred_reward_id: rewardId };
  const lease = await rpc(rpcs.lease, leaseArgs);
  if (lease?.status === 'busy') return { status: 'queued', rewardId };
  if (lease?.status === 'empty') return { status: 'not-found', rewardId };
  if (lease?.status !== 'leased' || !lease.rewardId) {
    throw mintHttpError(503, 'No eligible NTAG reward is ready for sponsored minting.', 'NTAG_REWARD_NOT_READY');
  }

  const activeRewardId = String(lease.rewardId);
  let transactionHash = String(lease.transactionHash || '').toLowerCase();
  let finalized;
  let recipient = String(lease.account || '');
  try {
    if (lease.signedTransaction) {
      const signable = Transaction.signableFromJSON(lease.signedTransaction);
      finalized = Transaction.finalize(signable);
      const recomputedHash = toHex(Transaction.getAccountTransactionHash(finalized));
      if (!/^[0-9a-f]{64}$/.test(transactionHash) || recomputedHash !== transactionHash) {
        throw mintHttpError(503, 'The stored sponsored mint does not match its recorded transaction hash.', 'NTAG_MINT_RECORD_MISMATCH');
      }
    } else {
      if (lease.outboxStatus !== 'queued' || lease.rewardStatus !== 'eligible') {
        throw mintHttpError(409, 'This reward has no safely persisted mint transaction.', 'NTAG_MINT_STATE_INVALID');
      }
      const client = newGrpcClient();
      const built = await makeSponsoredMint(client, lease, req, rpcs.prepare);
      finalized = built.finalized;
      transactionHash = built.transactionHash;
      recipient = built.recipient;
    }

    const client = newGrpcClient();
    try {
      const submittedHash = await client.sendTransaction(finalized);
      const returnedHash = TransactionHash.toHexString(submittedHash).toLowerCase();
      if (returnedHash && returnedHash !== transactionHash) {
        throw mintHttpError(502, 'Concordium returned an unexpected NTAG mint transaction hash.', 'NTAG_MINT_HASH_MISMATCH');
      }
    } catch (sendError) {
      // A repeated broadcast of the persisted signed transaction is safe. If
      // the node has already accepted it, finality lookup below finds this same
      // hash; a fresh nonce or second mint is never generated on this path.
      if (sendError?.code === 'NTAG_MINT_HASH_MISMATCH') throw sendError;
    }

    let outcome;
    try { outcome = await awaitFinality(client, transactionHash); }
    catch {
      const expiryTime = TransactionExpiry.toDate(finalized.header.expiry).getTime();
      if (Number.isFinite(expiryTime) && expiryTime <= Date.now()) {
        const requeued = await rpc(rpcs.retry, {
          p_reward_id: activeRewardId,
          p_lease_token: leaseToken,
          p_transaction_hash: transactionHash,
        });
        if (requeued === true) return { status: 'queued', rewardId: activeRewardId };
      }
      await rpc(rpcs.finish, {
        p_reward_id: activeRewardId,
        p_lease_token: leaseToken,
        p_result: 'pending',
        p_transaction_hash: transactionHash,
        p_error_code: 'FINALITY_PENDING',
      });
      return { status: 'pending', rewardId: activeRewardId, transactionHash, recipient };
    }

    const summary = outcome?.summary;
    const isFailed = summary?.transactionType === 'Failed'
      || String(summary?.transactionType || '').toLowerCase() === 'failed';
    if (isFailed) {
      await rpc(rpcs.finish, {
        p_reward_id: activeRewardId,
        p_lease_token: leaseToken,
        p_result: 'failed',
        p_transaction_hash: transactionHash,
        p_error_code: 'CHAIN_REJECTED',
      });
      return { status: 'failed', rewardId: activeRewardId, transactionHash, recipient };
    }

    if (!summary || String(summary.transactionType || '').toLowerCase() !== 'tokenupdate') {
      await rpc(rpcs.finish, {
        p_reward_id: activeRewardId,
        p_lease_token: leaseToken,
        p_result: 'pending',
        p_transaction_hash: transactionHash,
        p_error_code: 'UNEXPECTED_FINALITY_SUMMARY',
      });
      return { status: 'pending', rewardId: activeRewardId, transactionHash, recipient };
    }

    await rpc(rpcs.finish, {
      p_reward_id: activeRewardId,
      p_lease_token: leaseToken,
      p_result: 'minted',
      p_transaction_hash: transactionHash,
      p_error_code: null,
    });
    return { status: 'minted', rewardId: activeRewardId, transactionHash, recipient };
  } catch (error) {
    if (!transactionHash) {
      await rpc(rpcs.release, {
        p_reward_id: activeRewardId,
        p_lease_token: leaseToken,
        p_error_code: error?.code || 'MINT_PREPARATION_FAILED',
      }).catch(() => {});
    } else {
      await rpc(rpcs.finish, {
        p_reward_id: activeRewardId,
        p_lease_token: leaseToken,
        p_result: 'pending',
        p_transaction_hash: transactionHash,
        p_error_code: 'RETRY_AFTER_ERROR',
      }).catch(() => {});
    }
    throw error;
  }
}

export function processConcordiumNtagMint(rewardId, req) {
  return processNtagMintWithRpcs(rewardId, req, {
    lease: 'concordium_ntag_lease_next_mint',
    prepare: 'concordium_ntag_prepare_mint',
    finish: 'concordium_ntag_finish_mint',
    retry: 'concordium_ntag_retry_expired_mint',
    release: 'concordium_ntag_release_mint',
    agentClaim: false,
  });
}

export function processConcordiumAgentTagClaimNtagMint(rewardId, req) {
  return processNtagMintWithRpcs(rewardId, req, {
    lease: 'concordium_agent_tag_lease_reward',
    prepare: 'concordium_agent_tag_prepare_mint',
    finish: 'concordium_agent_tag_finish_mint',
    retry: 'concordium_agent_tag_retry_expired_mint',
    release: 'concordium_agent_tag_release_mint',
    agentClaim: true,
  });
}

export const CONCORDIUM_NTAG_NETWORK = Object.freeze({ genesisHash: TESTNET_GENESIS_HASH, network: 'testnet' });
