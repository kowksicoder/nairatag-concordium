import { AccountAddress, AccountTransactionType, ConcordiumGRPCWebClient } from '@concordium/web-sdk';
import * as PLT from '@concordium/web-sdk/plt';
import { CONCORDIUM_TESTNET, concordiumTransactionExplorerUrl } from './concordiumAgentRegistry.js';
import { assertVerifiedConcordiumTagPair } from './concordiumIdentityGate.js';

const TESTNET_GRPC_HOST = import.meta.env.VITE_CONCORDIUM_TESTNET_GRPC_HOST || (typeof window !== 'undefined' ? window.location.origin : 'https://grpc.testnet.concordium.com');
const TESTNET_GRPC_PORT = Number(import.meta.env.VITE_CONCORDIUM_TESTNET_GRPC_PORT || (typeof window !== 'undefined' ? (window.location.port ? Number(window.location.port) : (window.location.protocol === 'https:' ? 443 : 80)) : 20000));
// Verified against Concordium Testnet; keep Vite env override for another
// Concordium deployment without making browser storage a token source.
const CONFIGURED_TOKEN_ID = String(import.meta.env.VITE_CONCORDIUM_NTAG_TOKEN_ID || 'hh-NTAG').trim();

let grpcClient;

function client() {
  if (!grpcClient) grpcClient = new ConcordiumGRPCWebClient(TESTNET_GRPC_HOST, TESTNET_GRPC_PORT);
  return grpcClient;
}

function displayAmount(amount) {
  if (!amount) return '0';
  return PLT.TokenAmount.toDecimal(amount).toString();
}

function parseAmount(value, decimals) {
  const text = String(value || '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) throw new Error('Enter a positive NTAG amount.');
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > decimals) throw new Error(`NTAG supports up to ${decimals} decimal places.`);
  const atomic = BigInt(whole) * (10n ** BigInt(decimals)) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');
  if (atomic <= 0n) throw new Error('Enter a positive NTAG amount.');
  return PLT.TokenAmount.create(atomic, decimals);
}

function getTokenId() {
  if (!CONFIGURED_TOKEN_ID) return null;
  return PLT.TokenId.fromString(CONFIGURED_TOKEN_ID);
}

/** Reads finalized Testnet token/account state. No browser storage or mock balances. */
export async function getConcordiumNtagState(accountAddress) {
  const tokenId = getTokenId();
  if (!tokenId) return { status: 'not-issued', network: 'testnet', tokenId: null, accountAddress: accountAddress || null };
  if (!accountAddress) return { status: 'connect-wallet', network: 'testnet', tokenId: tokenId.value, accountAddress: null };

  try {
    const rpc = client();
    const [token, account] = await Promise.all([
      PLT.Token.fromId(rpc, tokenId),
      rpc.getAccountInfo(AccountAddress.fromBase58(accountAddress)),
    ]);
    const tokenAccount = (account.accountTokens || []).find((entry) => entry.id?.value === tokenId.value);
    return {
      status: 'ready',
      network: 'testnet',
      tokenId: tokenId.value,
      accountAddress,
      name: token.moduleState.name || 'NairaTag Rewards',
      decimals: token.info.state.decimals,
      totalSupply: displayAmount(token.info.state.totalSupply),
      balance: displayAmount(tokenAccount?.state?.balance),
      explorerUrl: `${CONCORDIUM_TESTNET.explorer}/account/${encodeURIComponent(accountAddress)}`,
      tokenExplorerUrl: `${CONCORDIUM_TESTNET.explorer}/tokens/${encodeURIComponent(tokenId.value)}`,
    };
  } catch (cause) {
    const error = new Error('Could not read finalized NTAG state from Concordium Testnet.');
    error.cause = cause;
    throw error;
  }
}

/** Creates and submits one user-authorized PLT transfer through Concordium Browser Wallet. */
export async function transferConcordiumNtag({ session, recipient, amount, ownerTag, recipientTag }) {
  const tokenId = getTokenId();
  if (!tokenId) throw new Error('NTAG has not been issued and configured on Concordium Testnet.');
  if (!session?.connection || !session.account) throw new Error('Connect your Concordium Testnet wallet first.');
  if (String(session.genesisHash || '').toLowerCase() !== CONCORDIUM_TESTNET.genesisHash) {
    throw new Error('Switch the Concordium Browser Wallet to Concordium Testnet before transferring NTAG.');
  }

  await assertVerifiedConcordiumTagPair(ownerTag, session.account, recipientTag, recipient);

  const recipientAddress = PLT.CborAccountAddress.fromBase58(String(recipient || '').trim());
  const rpc = client();
  const token = await PLT.Token.fromId(rpc, tokenId);
  const amountValue = parseAmount(amount, token.info.state.decimals);
  const senderAddress = AccountAddress.fromBase58(session.account);
  const [senderInfo, recipientInfo] = await Promise.all([
    rpc.getAccountInfo(senderAddress),
    rpc.getAccountInfo(recipientAddress.address),
  ]);
  const senderTokenInfo = (senderInfo.accountTokens || []).find((entry) => entry.id?.value === tokenId.value);
  const senderBalance = senderTokenInfo?.state?.balance || PLT.TokenAmount.zero(token.info.state.decimals);
  if (senderBalance.value < amountValue.value) throw new Error('Your finalized NTAG balance is too low for this transfer.');
  if (!recipientInfo) throw new Error('The recipient Concordium account could not be found on Testnet.');
  const payload = PLT.createTokenUpdatePayload(tokenId, [{
    [PLT.TokenOperationType.Transfer]: {
      amount: amountValue,
      recipient: recipientAddress,
    },
  }]);

  // This opens the connected wallet for explicit review/signing. The app never
  // auto-submits and never receives the user's private key.
  const transactionHash = await session.connection.signAndSendTransaction(
    session.account,
    AccountTransactionType.TokenUpdate,
    payload,
  );
  return { transactionHash, explorerUrl: concordiumTransactionExplorerUrl(transactionHash) };
}
