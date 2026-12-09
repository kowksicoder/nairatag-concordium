import assert from 'node:assert/strict';
import test from 'node:test';
import { handleNtagRewardClaim } from '../server/concordium/_ntagRewardFlow.js';
const agentClaimRewardHandler = handleNtagRewardClaim;
const ntagRewardHandler = handleNtagRewardClaim;
import { sendConcordiumCcdPayment } from '../src/services/concordiumAgentRegistry.js';
import { assertVerifiedConcordiumTagPair } from '../src/services/concordiumIdentityGate.js';

function responseStub() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; },
  };
}

test('NTAG reward endpoints do not submit transactions without owner review', async () => {
  for (const handler of [agentClaimRewardHandler, ntagRewardHandler]) {
    const response = responseStub();
    await handler({ method: 'POST', headers: {}, body: { rewardId: '00000000-0000-4000-8000-000000000001' } }, response);
    assert.equal(response.statusCode, 409);
    assert.equal(response.body.code, 'OWNER_REVIEW_REQUIRED');
  }
});

test('NTAG reward owner-review flow prepares, records signed tx, and finishes without auto-submitting', async () => {
  const originalFetch = globalThis.fetch;
  const originalUrl = process.env.SUPABASE_URL;
  const originalKey = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY = 'test-secret';

  const rpcCalls = [];
  globalThis.fetch = async (url, init) => {
    const fn = String(url).split('/rpc/')[1];
    rpcCalls.push({ fn, body: JSON.parse(init.body) });
    if (fn === 'concordium_agent_tag_lease_reward') {
      return {
        ok: true,
        json: async () => ({
          status: 'leased',
          rewardId: '00000000-0000-4000-8000-000000000001',
          leaseToken: '11111111-1111-4000-8000-111111111111',
          tokenId: 'hh-NTAG',
          account: '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk',
          governanceAccount: '3g...gov',
          tokenDecimals: 6,
          amountAtomic: '1000000',
          outboxStatus: 'queued',
        }),
      };
    }
    return { ok: true, json: async () => true };
  };

  try {
    const prepRes = responseStub();
    await ntagRewardHandler({
      method: 'POST',
      headers: {},
      body: { action: 'prepare', rewardId: '00000000-0000-4000-8000-000000000001' },
    }, prepRes);
    assert.equal(prepRes.statusCode, 200);
    assert.equal(prepRes.body.status, 'owner_review_ready');
    assert.equal(prepRes.body.tokenId, 'hh-NTAG');

    const signRes = responseStub();
    await agentClaimRewardHandler({
      method: 'POST',
      headers: {},
      body: {
        action: 'record_signed',
        rewardId: '00000000-0000-4000-8000-000000000001',
        leaseToken: '11111111-1111-4000-8000-111111111111',
        transactionHash: 'a'.repeat(64),
        signedTransaction: { signatures: {} },
      },
    }, signRes);
    assert.equal(signRes.statusCode, 200);
    assert.equal(signRes.body.status, 'signed_recorded');

    const finishRes = responseStub();
    await ntagRewardHandler({
      method: 'POST',
      headers: {},
      body: {
        action: 'finish',
        rewardId: '00000000-0000-4000-8000-000000000001',
        leaseToken: '11111111-1111-4000-8000-111111111111',
        result: 'minted',
        transactionHash: 'a'.repeat(64),
      },
    }, finishRes);
    assert.equal(finishRes.statusCode, 200);
    assert.equal(finishRes.body.status, 'finished');
    assert.equal(rpcCalls.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalUrl;
    if (originalKey === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = originalKey;
  }
});

test('CCD payment does not reach the wallet when the sender tag lacks Concordium ID verification', async () => {
  const originalFetch = globalThis.fetch;
  const transactions = [];
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      ok: true,
      accountAddress: '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk',
      registered: true,
      verified: false,
      error: 'Verify the owner with Concordium ID first.',
    }),
  });

  try {
    await assert.rejects(
      sendConcordiumCcdPayment({
        signAndSendTransaction(...args) { transactions.push(args); },
      }, '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk',
      '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk', 1, {
        ownerTag: 'sender',
        recipientTag: 'recipient',
      }),
      /Concordium ID first/,
    );
    assert.equal(transactions.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('NTAG transfer eligibility rejects an unverified participant before wallet submission', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      ok: true,
      accountAddress: '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk',
      registered: true,
      verified: false,
      error: 'Verify the owner with Concordium ID first.',
    }),
  });

  try {
    await assert.rejects(
      assertVerifiedConcordiumTagPair(
        'sender',
        '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk',
        'recipient',
        '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk',
      ),
      /Concordium ID first/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
