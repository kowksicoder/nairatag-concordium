export async function assertVerifiedConcordiumTag(tag, account, expectedAccount) {
  const cleanTag = String(tag || '').trim().replace(/^[₦$@#]/, '');
  if (!cleanTag || !account) {
    throw new Error('Both Concordium accounts must use registered tags verified with Concordium ID.');
  }

  const query = new URLSearchParams({
    operation: 'tag_eligibility',
    tag: cleanTag,
    account: String(account).trim(),
  });
  const response = await fetch(`/api/concordium/sponsored-transaction?${query}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  const status = await response.json().catch(() => ({}));
  if (!response.ok || status.ok !== true) {
    throw new Error(status.error || `Could not verify Concordium tag ₦${cleanTag}.`);
  }
  if (status.accountAddress !== String(expectedAccount || '').trim()) {
    throw new Error(`Concordium tag ₦${cleanTag} is not linked to the expected account.`);
  }
  if (status.registered !== true || status.verified !== true) {
    throw new Error(status.error || `Register ₦${cleanTag} and verify its owner with Concordium ID first.`);
  }
}

export async function assertVerifiedConcordiumTagPair(senderTag, senderAccount, recipientTag, recipientAccount) {
  await assertVerifiedConcordiumTag(senderTag, senderAccount, senderAccount);
  await assertVerifiedConcordiumTag(recipientTag, recipientAccount, recipientAccount);
}
