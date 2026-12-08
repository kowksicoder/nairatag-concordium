import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MCP_URL = 'https://agent-registry-mcp.concordium.com/mcp';
const NETWORK = 'testnet';
const OWNER = '4WBJM9RyoYQiwtjB1YxdqJAF1SMVyUao7KjA6fMbQKAUKarpkk';
const TOKEN_ID = '1470';
const TOKEN_ADDRESS = 'JyP9XUNvw8NAUcf2Twrh5';
const CARD_URL = 'https://concordium.nairatag.ng/agents/1470.json';
const CARD_PATH = resolve(ROOT, 'app/public/agents/1470.json');
const OUTPUT_DIR = resolve(ROOT, 'artifacts/1470');

async function tool(name, arguments_) {
  const response = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `nairatag-${name}-${Date.now()}`,
      method: 'tools/call',
      params: { name, arguments: arguments_ },
    }),
  });
  if (!response.ok) throw new Error(`${name} returned HTTP ${response.status}`);
  const envelope = await response.json();
  const result = envelope.result;
  const message = result?.content?.find((item) => item.type === 'text')?.text;
  if (!result || result.isError || !message) throw new Error(message || `${name} failed`);
  return JSON.parse(message);
}

const existing = await tool('agent_of', { network: NETWORK, token_id: TOKEN_ID });
if (existing.network !== NETWORK || existing.token_id !== TOKEN_ID
  || existing.token_address !== TOKEN_ADDRESS || existing.owner_account !== OWNER
  || existing.status !== 'Active') {
  throw new Error('On-chain agent #1470 does not match the expected active Testnet owner/token.');
}
if (existing.agent_uri) {
  throw new Error(`Agent #1470 already has an Agent Card URL: ${existing.agent_uri}. Refusing to replace it.`);
}

await mkdir(dirname(CARD_PATH), { recursive: true });
await mkdir(OUTPUT_DIR, { recursive: true });
const cardResult = await tool('build_agent_card', {
  network: NETWORK,
  name: 'NairaTag',
  description: 'NairaTag is an African-first digital identity and agent discovery platform. This is the native Concordium Testnet identity for the NairaTag mother agent. It anchors NairaTag’s public capabilities to its Concordium account so people, wallets, developers, and agents can discover the service. The identity record does not grant additional permissions or authorize agent actions.',
  agent_uri: CARD_URL,
  owner_account: OWNER,
  token_id: TOKEN_ID,
  version: '1.0.0',
  provider: { organization: 'NairaTag', url: 'https://concordium.nairatag.ng' },
  skills: [
    {
      id: 'nairatag-identity',
      name: 'NairaTag identity',
      description: 'Provides a human-readable identity and profile layer for NairaTag agents.',
      tags: ['identity', 'agent profile', 'Concordium'],
    },
    {
      id: 'agent-discovery',
      name: 'Agent discovery',
      description: 'Helps people and software discover NairaTag agents and public capabilities.',
      tags: ['discovery', 'directory', 'agents'],
    },
  ],
  services: { website: 'https://concordium.nairatag.ng' },
  external_reference: null,
});

if (cardResult.network !== NETWORK || cardResult.token_address !== TOKEN_ADDRESS
  || cardResult.owner_account !== OWNER || cardResult.agent_uri !== CARD_URL) {
  throw new Error('Registry returned a card for an unexpected network, token, owner, or URL.');
}

const cardBytes = Buffer.from(cardResult.agent_card_json, 'utf8');
const cardHash = createHash('sha256').update(cardBytes).digest('hex');
if (cardHash !== cardResult.metadata_hash_hex.toLowerCase()) {
  throw new Error('Generated Agent Card bytes do not match the Registry SHA-256.');
}
await writeFile(CARD_PATH, cardBytes, { flag: 'wx' });

const transaction = await tool('build_set_agent_uri', {
  network: NETWORK,
  token_id: TOKEN_ID,
  agent_uri: CARD_URL,
  metadata_hash_hex: cardHash,
  sender: OWNER,
});
if (transaction.network !== NETWORK || transaction.sender !== OWNER
  || transaction.contract_address?.index !== 12802
  || transaction.contract_address?.subindex !== 0
  || transaction.receive_name !== 'CIS-8004.setAgentURI'
  || transaction.suggested_energy !== 30000) {
  throw new Error('Registry returned an unexpected update transaction target or limit.');
}

const hex = transaction.parameter_hex;
if (!/^(?:[0-9a-f]{2})+$/i.test(hex || '')) throw new Error('Invalid parameter hex from the Registry.');
await writeFile(resolve(OUTPUT_DIR, 'setAgentURI-parameter.bin'), Buffer.from(hex, 'hex'));
await writeFile(resolve(OUTPUT_DIR, 'setAgentURI.json'), `${JSON.stringify(transaction, null, 2)}\n`);

const digest = createHash('sha256').update(await readFile(CARD_PATH)).digest('hex');
if (digest !== cardHash) throw new Error('Final saved card verification failed.');

console.log(JSON.stringify({
  network: NETWORK,
  tokenId: TOKEN_ID,
  tokenAddress: TOKEN_ADDRESS,
  owner: OWNER,
  cardUrl: CARD_URL,
  cardSha256: cardHash,
  cardPath: 'app/public/agents/1470.json',
  contract: '12802.0',
  entrypoint: transaction.receive_name,
  energyLimit: transaction.suggested_energy,
  parameterPath: 'artifacts/1470/setAgentURI-parameter.bin',
  parameterBytes: Buffer.byteLength(hex, 'hex'),
  transactionSubmitted: false,
}, null, 2));
