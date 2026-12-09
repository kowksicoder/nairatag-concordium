import assert from 'node:assert/strict';
import test from 'node:test';
import { runConcordiumChat } from '../server/concordium/_chat.js';

test('Concordium chat fails closed when the server OpenAI key is missing', async () => {
  const originalKey = process.env.OPENAI_API_KEY;
  const originalFetch = globalThis.fetch;
  delete process.env.OPENAI_API_KEY;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('unexpected network request'); };

  try {
    await assert.rejects(
      runConcordiumChat({ messages: [{ role: 'user', content: 'hello' }] }),
      (error) => error.code === 'OPENAI_NOT_CONFIGURED' && error.status === 503,
    );
    assert.equal(fetchCalls, 0);
  } finally {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
    globalThis.fetch = originalFetch;
  }
});

test('claim tool creates a review widget and never submits a transaction', async () => {
  const originalKey = process.env.OPENAI_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = 'test-only-not-a-secret';
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body) });
    const message = requests.length === 1
      ? {
          role: 'assistant',
          tool_calls: [{
            id: 'tool-call-1',
            type: 'function',
            function: {
              name: 'prepare_tag_claim',
              arguments: JSON.stringify({ tag: 'gemini', identityType: 'human' }),
            },
          }],
        }
      : { role: 'assistant', content: 'Review the claim card before signing.' };
    return { ok: true, json: async () => ({ choices: [{ message }] }) };
  };

  try {
    const result = await runConcordiumChat({
      messages: [{ role: 'user', content: 'Help me claim Gemini as a human tag.' }],
    });

    assert.equal(requests.length, 2);
    assert.ok(requests.every((request) => request.url === 'https://api.openai.com/v1/chat/completions'));
    assert.equal(result.widgets.length, 1);
    assert.deepEqual(result.widgets[0], { type: 'claim', tag: 'gemini', identityType: 'human' });
    assert.deepEqual(result.toolEvents, [{ key: 'prepare_tag_claim', name: 'prepare tag claim', status: 'completed' }]);
    assert.equal(result.network, 'testnet');
    assert.match(requests[0].body.messages[0].content, /must be reviewed and signed/);
  } finally {
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
    globalThis.fetch = originalFetch;
  }
});
