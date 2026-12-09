export async function sendConcordiumChatTurn({ messages, account, tag, recentReceipts = [] }) {
  const response = await fetch('/api/concordium/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ messages, account, tag, recentReceipts }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) {
    throw new Error(result.error || `Concordium Chat failed (${response.status}).`);
  }
  if (result.network !== 'testnet' || typeof result.reply !== 'string' || !Array.isArray(result.widgets)
    || !Array.isArray(result.toolEvents)) {
    throw new Error('Concordium Chat returned an invalid response.');
  }
  return result;
}
