import { AccountAddress } from '@concordium/web-sdk';
import * as PLT from '@concordium/web-sdk/plt';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { getAgentTagRegistryRecord } from './_agent-tag-registry.js';
import { getTagIdentityVerificationStatus, normalizeIdentityAccount, normalizeIdentitySubject } from './_identity-proof.js';

const OPENAI_API_URL = process.env.OPENAI_BASE_URL
  ? `${process.env.OPENAI_BASE_URL.replace(/\/+$/, '')}/chat/completions`
  : 'https://api.openai.com/v1/chat/completions';
const MAX_MESSAGES = 24;
const MAX_TOOL_ROUNDS = 3;

const SYSTEM_PROMPT = `You are NairaTag's Concordium Testnet assistant. Be clear, useful, and honest.
Use only the supplied tools for balances, tag verification, recent receipts, claims, swaps, and tasks.
Never say an action succeeded unless a tool or finalized transaction receipt confirms it.
Claim and swap tools only create review widgets. Never claim to submit, sign, or approve a transaction for the user.
Every transaction must be reviewed and signed by its owner in Concordium Wallet. Transactions run on Testnet.
For swaps, both tags must be registered in Concordium's Agent Registry and have verified Concordium ID owners.
Do not request seed phrases, private keys, identity documents, wallet exports, or recovery words.
If a needed tool is unavailable, state that plainly and offer the appropriate in-app action.`;

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_concordium_balance',
      description: 'Read the connected Concordium Testnet account CCD and NTAG balances.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_tag_verification',
      description: 'Check whether a tag has an active Concordium Agent Registry badge and verified human owner.',
      parameters: {
        type: 'object',
        properties: { tag: { type: 'string' } },
        required: ['tag'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'show_recent_receipts',
      description: 'Show recent Concordium Testnet transactions recorded during this app session.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_tag_claim',
      description: 'Create a widget that opens the tag claim review flow. This does not claim or submit anything.',
      parameters: {
        type: 'object',
        properties: {
          tag: { type: 'string' },
          identityType: { type: 'string', enum: ['human', 'agent'] },
        },
        required: ['tag', 'identityType'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_tag_swap',
      description: 'Create an in-chat tag-to-tag swap widget. The user must verify both tags and approve in Concordium Wallet.',
      parameters: {
        type: 'object',
        properties: {
          recipientTag: { type: 'string' },
          amount: { type: 'string' },
          asset: { type: 'string', enum: ['CCD', 'NTAG'] },
        },
        required: ['recipientTag', 'amount', 'asset'],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_task_center',
      description: 'Create a widget that opens the Concordium task center. Task actions require their own wallet signature.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      strict: true,
    },
  },
];

function chatError(status, message, code = 'CONCORDIUM_CHAT_ERROR') {
  return Object.assign(new Error(message), { status, code });
}

function grpcClient() {
  return new ConcordiumGRPCNodeClient(
    process.env.CONCORDIUM_TESTNET_GRPC_HOST || 'grpc.testnet.concordium.com',
    Number(process.env.CONCORDIUM_TESTNET_GRPC_PORT || 20000),
    credentials.createSsl(),
  );
}

function normalizeAmount(value) {
  const amount = String(value || '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,12})?$/.test(amount) || Number(amount) <= 0) {
    throw chatError(400, 'Enter a positive amount for the swap widget.', 'CHAT_INVALID_AMOUNT');
  }
  return amount;
}

function formatAtomic(value, decimals) {
  const atomic = BigInt(value || 0);
  const scale = 10n ** BigInt(decimals);
  const whole = atomic / scale;
  const fraction = (atomic % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function sanitizeReceipts(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 5).flatMap((receipt) => {
    const txHash = String(receipt?.transactionHash || receipt?.txHash || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(txHash)) return [];
    return [{
      transactionHash: txHash,
      explorerUrl: `https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=${encodeURIComponent(txHash)}`,
      tag: String(receipt.tag || '').slice(0, 40),
      amount: String(receipt.amount || '').slice(0, 50),
      asset: String(receipt.asset || '').slice(0, 12),
      sponsored: receipt.sponsored === true,
      status: String(receipt.status || 'submitted').slice(0, 24),
    }];
  });
}

async function getBalance(accountInput) {
  const account = normalizeIdentityAccount(accountInput);
  const client = grpcClient();
  let accountInfo;
  try {
    accountInfo = await client.getAccountInfo(AccountAddress.fromBase58(account));
  } catch (error) {
    if (Number(error?.code) === 5) {
      throw chatError(404, 'The connected account is not active on Concordium Testnet.', 'CHAT_ACCOUNT_NOT_FOUND');
    }
    throw chatError(503, 'Concordium Testnet could not return this account balance. Try again shortly.', 'CHAT_BALANCE_UNAVAILABLE');
  }

  const ntagId = String(process.env.CONCORDIUM_NTAG_TOKEN_ID || '').trim();
  let ntag = null;
  if (ntagId) {
    const tokenId = PLT.TokenId.fromString(ntagId);
    const token = await PLT.Token.fromId(client, tokenId);
    const holding = (accountInfo.accountTokens || []).find((entry) => entry.id?.value === tokenId.value);
    ntag = formatAtomic(holding?.state?.balance?.value || 0n, Number(token.info.state.decimals));
  }

  return {
    type: 'balance',
    network: 'Concordium Testnet',
    account,
    ccd: formatAtomic(accountInfo.accountAmount.microCcdAmount, 6),
    ntag,
    ntagTokenId: ntagId || null,
  };
}

async function checkTagVerification(tagInput, context) {
  const tag = normalizeIdentitySubject(tagInput);
  const record = await getAgentTagRegistryRecord(tag);
  const account = record?.account_address
    ? normalizeIdentityAccount(record.account_address)
    : tag === context.tag ? context.account : null;
  if (!account) {
    return {
      type: 'verification',
      tag,
      registered: false,
      verified: false,
      message: 'No active Concordium Agent Registry record was found for this tag.',
    };
  }
  return {
    type: 'verification',
    ...await getTagIdentityVerificationStatus({ tag, accountAddress: account }),
  };
}

async function executeTool(name, args, context) {
  if (name === 'get_concordium_balance') {
    if (!context.account) throw chatError(400, 'Connect your Concordium Testnet wallet to read balances.', 'CHAT_WALLET_REQUIRED');
    const widget = await getBalance(context.account);
    return { message: 'Here is the live balance read from Concordium Testnet.', widget };
  }

  if (name === 'check_tag_verification') {
    const widget = await checkTagVerification(args.tag, context);
    return {
      message: widget.verified
        ? `₦${widget.tag.toUpperCase()} is registered and Concordium ID verified.`
        : `₦${widget.tag.toUpperCase()} is not yet eligible for gated actions.`,
      widget,
    };
  }

  if (name === 'show_recent_receipts') {
    const receipts = sanitizeReceipts(context.recentReceipts);
    return {
      message: receipts.length
        ? `Found ${receipts.length} recent in-session Concordium transaction receipt(s).`
        : 'There are no Concordium transaction receipts in this app session yet.',
      widget: { type: 'receipts', receipts },
    };
  }

  if (name === 'prepare_tag_claim') {
    const tag = normalizeIdentitySubject(args.tag);
    const widget = { type: 'claim', tag, identityType: args.identityType };
    return { message: `I prepared a claim review card for ₦${tag.toUpperCase()}. Check availability and review it before signing.`, widget };
  }

  if (name === 'prepare_tag_swap') {
    if (!context.tag) throw chatError(400, 'Claim or select your sender tag before preparing a swap.', 'CHAT_TAG_REQUIRED');
    const recipientTag = normalizeIdentitySubject(args.recipientTag);
    const widget = {
      type: 'swap',
      senderTag: context.tag,
      recipientTag,
      amount: normalizeAmount(args.amount),
      asset: args.asset,
    };
    return {
      message: `I prepared a ${widget.amount} ${widget.asset} swap review. Both tags must pass Concordium ID and Registry checks; you will review and sign in Concordium Wallet.`,
      widget,
    };
  }

  if (name === 'open_task_center') {
    return {
      message: 'Open the Concordium task center to review available work. Starting or submitting a task requires a separate Concordium Wallet signature.',
      widget: { type: 'tasks' },
    };
  }

  throw chatError(400, 'This chat action is not available.', 'CHAT_TOOL_NOT_ALLOWED');
}

function parseToolArguments(raw) {
  try {
    const value = JSON.parse(raw || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid');
    return value;
  } catch {
    throw chatError(400, 'The chat service returned invalid tool arguments.', 'CHAT_TOOL_ARGUMENTS_INVALID');
  }
}

async function callOpenAI(messages) {
  const response = await fetch(OPENAI_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: process.env.CONCORDIUM_OPENAI_MODEL || 'gpt-4.1-mini',
      messages,
      tools: TOOL_DEFINITIONS,
      tool_choice: 'auto',
      parallel_tool_calls: false,
      max_completion_tokens: 900,
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(25000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.choices?.[0]?.message) {
    throw chatError(502, 'OpenAI could not complete this Concordium chat turn. Try again shortly.', 'OPENAI_CHAT_FAILED');
  }
  return payload.choices[0].message;
}

export async function runConcordiumChat({ messages: inputMessages, account: accountInput, tag: tagInput, recentReceipts }) {
  if (!process.env.OPENAI_API_KEY) {
    throw chatError(503, 'Concordium Chat is not configured yet. Add the server-only OPENAI_API_KEY in Vercel.', 'OPENAI_NOT_CONFIGURED');
  }
  if (!Array.isArray(inputMessages) || inputMessages.length < 1 || inputMessages.length > MAX_MESSAGES) {
    throw chatError(400, 'Send between 1 and 24 recent chat messages.', 'CHAT_MESSAGES_INVALID');
  }

  const account = accountInput ? normalizeIdentityAccount(accountInput) : null;
  const tag = tagInput ? normalizeIdentitySubject(tagInput) : null;
  const messages = inputMessages.map((message) => {
    if (!message || !['user', 'assistant'].includes(message.role)
      || typeof message.content !== 'string' || !message.content.trim()
      || message.content.length > 2000) {
      throw chatError(400, 'Chat messages must contain valid user or assistant text.', 'CHAT_MESSAGE_INVALID');
    }
    return { role: message.role, content: message.content.trim() };
  });
  const context = { account, tag, recentReceipts: sanitizeReceipts(recentReceipts) };
  const openAiMessages = [
    { role: 'system', content: `${SYSTEM_PROMPT}\nWallet: ${account ? 'connected' : 'not connected'}\nCurrent NairaTag: ${tag ? `₦${tag.toUpperCase()}` : 'not selected'}` },
    ...messages,
  ];
  const widgets = [];
  const toolEvents = [];
  let reply = '';

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    const assistant = await callOpenAI(openAiMessages);
    if (!Array.isArray(assistant.tool_calls) || assistant.tool_calls.length === 0) {
      reply = String(assistant.content || '').trim();
      break;
    }
    openAiMessages.push(assistant);
    for (const call of assistant.tool_calls) {
      const name = String(call.function?.name || '');
      let output;
      try {
        const result = await executeTool(name, parseToolArguments(call.function?.arguments), context);
        if (result.widget) widgets.push(result.widget);
        toolEvents.push({ key: name, name: name.replaceAll('_', ' '), status: 'completed' });
        output = result.message;
      } catch (error) {
        toolEvents.push({ key: name, name: name.replaceAll('_', ' '), status: 'failed' });
        output = error.message || 'This action could not be completed.';
      }
      openAiMessages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify({ result: output }),
      });
    }
  }

  if (!reply && !widgets.length) {
    throw chatError(502, 'OpenAI returned an empty Concordium Chat response. Try again shortly.', 'OPENAI_EMPTY_RESPONSE');
  }
  if (!reply) reply = 'I prepared the requested Concordium action card. Review it below; transactions still require your Concordium Wallet approval.';
  return { reply, widgets, toolEvents, network: 'testnet' };
}
