import assert from 'node:assert/strict';
import test from 'node:test';
import { checkTagAvailability } from '../src/services/nairatagResolver.js';

test('availability checks use the canonical www host and preserve claimed status', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl;
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({
      ok: false,
      available: false,
      isTaken: true,
      reason: 'This tag is already claimed.',
    }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const result = await checkTagAvailability('concordiumcheck762914');
    assert.equal(new URL(requestedUrl).hostname, 'www.nairatag.ng');
    assert.equal(result.available, false);
    assert.equal(result.isTaken, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('availability network failures are not reported as taken', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };

  try {
    const result = await checkTagAvailability('concordiumcheck762914');
    assert.equal(result.available, false);
    assert.equal(result.isTaken, undefined);
    assert.equal(result.unavailable, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
