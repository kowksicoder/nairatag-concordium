import {
  AccountAddress,
  CcdAmount,
  ConcordiumGRPCWebClient,
  TransactionHash,
} from '@concordium/web-sdk';
import { Transaction } from '@concordium/web-sdk/transactions';
import * as PLT from '@concordium/web-sdk/plt';
import { CONCORDIUM_TESTNET, concordiumTransactionExplorerUrl } from './concordiumAgentRegistry.js';
import { getConfiguredConcordiumResolverVersion, normalizeConcordiumTag, resolveConcordiumTag } from './concordiumTagResolver.js';

const TESTNET_GRPC_HOST = typeof window !== 'undefined' ? window.location.origin : 'https://grpc.testnet.concordium.com';
const TESTNET_GRPC_PORT = typeof window !== 'undefined' ? (window.location.port ? Number(window.location.port) : (window.location.protocol === 'https:' ? 443 : 80)) : 20000;
const USDT_PLT_TOKEN_ID = String(import.meta.env.VITE_CONCORDIUM_USDT_PLT_TOKEN_ID || '').trim();
const NTAG_PLT_TOKEN_ID = String(import.meta.env.VITE_CONCORDIUM_NTAG_TOKEN_ID || 'hh-NTAG').trim();

export const CONCORDIUM_SEND_ASSETS = Object.freeze([
  { id: 'CCD', label: 'CCD', decimals: 6, enabled: true },
  {
    id: 'USDT',
    label: 'USDT',
    decimals: null,
    enabled: Boolean(USDT_PLT_TOKEN_ID),
    tokenId: USDT_PLT_TOKEN_ID || null,
  },
  { id: 'NTAG', label: 'NTAG', decimals: 6, enabled: Boolean(NTAG_PLT_TOKEN_ID), tokenId: NTAG_PLT_TOKEN_ID || null },
]);

function amountText(value) {
  const amount = String(value ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(amount) || Number(amount) <= 0) {
    throw new Error('Enter an amount greater than zero with up to 6 decimal places.');
  }
  return amount;
}

async function readApiResult(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || body.message || `Sponsor service failed (${response.status}).`);
  return body;
}

/** Read-only server check for a tag's live CIS-8004 badge and Concordium ID proof. */
export async function checkConcordiumTagEligibility(tag, account, { signal } = {}) {
  const cleanTag = normalizeConcordiumTag(tag);
  const query = new URLSearchParams({ operation: 'tag_eligibility', tag: cleanTag });
  if (account) query.set('account', String(account).trim());
  const response = await fetch(`/api/concordium/sponsored-transaction?${query}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  });
  const result = await readApiResult(response);
  if (result.ok !== true || result.tag !== cleanTag || result.network !== 'testnet') {
    throw new Error('The Concordium tag verification response is incomplete.');
  }
  return result;
}

function matchesTransferPayload(payload, { asset, amount, recipient }) {
  if (asset === 'CCD') {
    try {
      const expectedMicroCcd = CcdAmount.fromCcd(amount).microCcdAmount.toString();
      return payload?.type === 'transfer'
        && payload.toAddress === recipient
        && String(payload.amount) === expectedMicroCcd;
    } catch {
      return false;
    }
  }

  const configuredTokenId = CONCORDIUM_SEND_ASSETS.find((entry) => entry.id === asset)?.tokenId;
  if (!configuredTokenId || payload?.type !== 'tokenUpdate'
    || String(payload.tokenId || '') !== configuredTokenId) return false;

  try {
    const operations = PLT.Cbor.decode(PLT.Cbor.fromHexString(String(payload.operations || '')));
    if (!Array.isArray(operations) || operations.length !== 1) return false;
    const transfer = operations[0]?.transfer;
    const encodedAmount = transfer?.amount;
    const decimals = Number(encodedAmount?.decimals);
    if (transfer?.recipient?.address !== recipient || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
      return false;
    }
    const expectedAmount = PLT.TokenAmount.fromDecimal(amount, decimals);
    return String(encodedAmount.value) === expectedAmount.value.toString();
  } catch {
    return false;
  }
}

/** Resolve a tag on-chain, request a sponsor signature, and let the wallet approve once. */
export async function sendConcordiumTagPayment({ session, senderTag, tag, amount, asset = 'CCD', onA2ARequest, onWalletApprovalRequired }) {
  if (!session?.connection || !session.account) {
    throw new Error('Connect your Concordium Testnet wallet first.');
  }
  if (String(session.genesisHash || '').toLowerCase() !== CONCORDIUM_TESTNET.genesisHash) {
    throw new Error('Switch the Concordium Wallet to Concordium Testnet, then reconnect.');
  }

  const cleanSenderTag = normalizeConcordiumTag(senderTag);
  const cleanTag = normalizeConcordiumTag(tag);
  const cleanAmount = amountText(amount);
  const selectedAsset = CONCORDIUM_SEND_ASSETS.find((candidate) => candidate.id === asset);
  if (!selectedAsset) throw new Error('Select a supported Concordium asset.');
  if (!selectedAsset.enabled) {
    throw new Error('USDT is not enabled on this Concordium Testnet deployment. Configure the verified USDT PLT ID first.');
  }

  const sender = AccountAddress.toBase58(AccountAddress.fromBase58(session.account));
  const resolverVersion = getConfiguredConcordiumResolverVersion();
  const resolvedSender = await resolveConcordiumTag(cleanSenderTag, { resolverVersion });
  if (!resolvedSender?.accountAddress || AccountAddress.toBase58(AccountAddress.fromBase58(resolvedSender.accountAddress)) !== sender) {
    throw new Error(`Your tag ₦${cleanSenderTag.toUpperCase()} is not linked to this Concordium wallet.`);
  }
  const resolved = await resolveConcordiumTag(cleanTag, { resolverVersion });
  if (!resolved?.accountAddress) throw new Error(`₦${cleanTag.toUpperCase()} is not linked to a Concordium Testnet account.`);
  if (resolvedSender.contractAddress !== resolved.contractAddress) {
    throw new Error('Your tag and the recipient tag resolved through different Concordium contracts. Refresh and check the resolver configuration.');
  }
  const recipient = AccountAddress.toBase58(AccountAddress.fromBase58(resolved.accountAddress));
  if (sender === recipient) throw new Error('You cannot send to the same Concordium account.');

  onA2ARequest?.();
  const requestId = globalThis.crypto?.randomUUID?.() || `nairatag-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const a2aResponse = await fetch(`/api/concordium-agent-card/${encodeURIComponent(cleanTag)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: requestId,
      method: 'message/send',
      params: {
        message: {
          messageId: requestId,
          role: 'user',
          parts: [{
            kind: 'data',
            data: {
              type: 'nairatag.swap.offer.v1',
              senderTag: cleanSenderTag,
              recipientTag: cleanTag,
              senderAccount: sender,
              asset,
              amount: cleanAmount,
            },
          }],
        },
      },
    }),
  });
  const a2a = await a2aResponse.json().catch(() => ({}));
  const a2aTask = a2a?.result?.task;
  const a2aData = a2aTask?.artifacts?.flatMap((artifact) => artifact.parts || [])
    .find((part) => part?.kind === 'data' && part.data?.type === 'nairatag.swap.preflight.v1')?.data;
  if (!a2aResponse.ok || a2a?.jsonrpc !== '2.0' || a2a?.id !== requestId
    || a2aTask?.status?.state !== 'completed'
    || a2aData?.status !== 'verified_wallet_signature_required'
    || a2aData.senderTag !== cleanSenderTag || a2aData.recipientTag !== cleanTag
    || a2aData.senderAccount !== sender || a2aData.recipientAccount !== recipient
    || a2aData.asset !== asset || a2aData.amount !== cleanAmount) {
    throw new Error(a2a?.error?.message || 'The recipient agent did not verify this A2A payment offer.');
  }

  const response = await fetch('/api/concordium/sponsored-transaction', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ sender, senderTag: cleanSenderTag, tag: cleanTag, asset, amount: cleanAmount, resolverVersion }),
  });
  const result = await readApiResult(response);
  if (
    result.operation !== 'transfer' ||
    result.network !== 'testnet' ||
    result.resolverVersion !== resolverVersion ||
    result.resolverContract !== resolved.contractAddress ||
    String(result.genesisHash || '').toLowerCase() !== CONCORDIUM_TESTNET.genesisHash.toLowerCase() ||
    result.sender !== sender ||
    result.senderTag !== cleanSenderTag ||
    result.recipient !== recipient ||
    result.tag !== cleanTag ||
    result.asset !== asset ||
    result.amount !== cleanAmount ||
    !result.sponsoredTransaction
  ) {
    throw new Error('The sponsor service returned a transaction that does not match this payment.');
  }

  const sponsoredTransaction = Transaction.signableFromJSON(result.sponsoredTransaction);
  if (sponsoredTransaction.version !== 1 || !sponsoredTransaction.signatures?.sponsor) {
    throw new Error('The sponsor service did not return a valid sponsored transaction.');
  }

  const signed = Transaction.toJSON(sponsoredTransaction);
  const expiry = Number(signed.header?.expiry);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(expiry) || expiry <= now || expiry > now + 6 * 60
    || !matchesTransferPayload(signed.payload, { asset, amount: cleanAmount, recipient })) {
    throw new Error('The sponsored transaction is expired or its on-chain transfer does not match your payment.');
  }

  const signedSender = AccountAddress.toBase58(sponsoredTransaction.header.sender);
  let signedSponsor;
  try {
    signedSponsor = AccountAddress.toBase58(AccountAddress.fromBase58(result.sponsor));
  } catch {
    throw new Error('The sponsor service returned an invalid Concordium sponsor account.');
  }
  if (signedSender !== sender
    || AccountAddress.toBase58(sponsoredTransaction.header.sponsor?.account) !== signedSponsor
    || signedSponsor === sender) {
    throw new Error('The sponsored transaction sender or sponsor does not match this request.');
  }

  const grpc = new ConcordiumGRPCWebClient(TESTNET_GRPC_HOST, TESTNET_GRPC_PORT);
  const sponsorInfo = await grpc.getAccountInfo(AccountAddress.fromBase58(signedSponsor));
  if (!await Transaction.verifySignature(sponsoredTransaction, sponsoredTransaction.signatures.sponsor, sponsorInfo)) {
    throw new Error('The Concordium sponsor signature could not be verified.');
  }

  onWalletApprovalRequired?.();
  // The Concordium wallet displays the transfer and asks the user to authorize it.
  const transactionHash = await session.connection.signAndSendSponsoredTransaction(
    AccountAddress.fromBase58(sender),
    sponsoredTransaction,
  );
  const cleanHash = TransactionHash.toHexString(TransactionHash.fromHexString(transactionHash));

  return {
    transactionHash: cleanHash,
    explorerUrl: concordiumTransactionExplorerUrl(cleanHash),
    network: 'Concordium Testnet',
    sender,
    recipient,
    tag: `₦${cleanTag.toUpperCase()}`,
    amount: cleanAmount,
    asset,
    sponsor: result.sponsor,
    sponsored: true,
    a2aTaskId: a2aTask.id,
    a2aContextId: a2aTask.contextId,
  };
}
