import { handleNtagRewardClaim } from './_ntagRewardFlow.js';

const SERVER_INFO = {
  name: 'nairatag-concordium-mcp',
  version: '1.0.0',
};

const TOOLS = [
  {
    name: 'get_agent_earnings',
    description: 'Get finalized hh-NTAG PLT reward earnings for a Concordium agent tag or registry badge.',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'Concordium agent tag (without prefix)' },
        badge: { type: 'string', description: 'Base58 Concordium registry badge' },
      },
    },
  },
  {
    name: 'prepare_ntag_reward',
    description: 'Prepare an owner-reviewed hh-NTAG reward claim lease for Concordium wallet/CLI signing (never auto-submits).',
    inputSchema: {
      type: 'object',
      required: ['rewardId'],
      properties: {
        rewardId: { type: 'string', description: 'Reward UUID' },
      },
    },
  },
];

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function runTool(name, args) {
  if (name === 'get_agent_earnings') {
    const query = new URLSearchParams();
    if (args?.tag) query.set('tag', String(args.tag));
    if (args?.badge) query.set('badge', String(args.badge));
    const baseUrl = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://127.0.0.1:5173';
    const resp = await fetch(`${baseUrl}/api/concordium/agent-ntag-earnings?${query.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    const data = await resp.json().catch(() => ({ ok: false, error: 'Invalid response' }));
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }

  if (name === 'prepare_ntag_reward') {
    let captured = { statusCode: 200, body: null };
    const resStub = {
      setHeader() {},
      status(code) { captured.statusCode = code; return this; },
      json(body) { captured.body = body; return this; },
      end() { return this; },
    };
    await handleNtagRewardClaim(
      { method: 'POST', headers: {}, body: { action: 'prepare', rewardId: args?.rewardId } },
      resStub,
    );
    return { content: [{ type: 'text', text: JSON.stringify(captured.body, null, 2) }] };
  }

  throw new Error(`Unknown tool: ${name}`);
}

/**
 * MCP JSON-RPC 2.0 endpoint for NairaTag Concordium tools.
 */
export async function handleMcpRequest(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    return res.status(405).json(jsonRpcError(null, -32600, 'Method not allowed; use POST for MCP JSON-RPC.'));
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { id, method, params } = body;

  if (method === 'initialize') {
    return res.status(200).json(jsonRpcResult(id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    }));
  }

  if (method === 'tools/list') {
    return res.status(200).json(jsonRpcResult(id, { tools: TOOLS }));
  }

  if (method === 'tools/call') {
    try {
      const result = await runTool(params?.name, params?.arguments || {});
      return res.status(200).json(jsonRpcResult(id, result));
    } catch (error) {
      return res.status(200).json(jsonRpcError(id, -32602, error?.message || 'Tool execution failed.'));
    }
  }

  return res.status(200).json(jsonRpcError(id, -32601, `Method not found: ${method || ''}`));
}
