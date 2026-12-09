import claimConfirm from '../../server/concordium/v3-claim-confirm.js';
import claimPermit from '../../server/concordium/v3-claim-permit.js';
import { handleNtagRewardClaim } from '../../server/concordium/_ntagRewardFlow.js';
import { handleMcpRequest } from '../../server/concordium/_mcpServer.js';

function getOperation(req) {
  const operation = req.query?.operation;
  if (Array.isArray(operation)) return operation[0] || '';
  if (operation) return String(operation);
  return new URL(req.url || '/', 'http://localhost').searchParams.get('operation') || '';
}

export default async function handler(req, res) {
  const operation = getOperation(req);
  if (operation === 'claim-permit') return claimPermit(req, res);
  if (operation === 'claim-confirm') return claimConfirm(req, res);
  if (operation === 'ntag-reward-claim' || operation === 'agent-tag-claim-reward') {
    return handleNtagRewardClaim(req, res);
  }
  if (operation === 'mcp') return handleMcpRequest(req, res);
  return res.status(404).json({ ok: false, error: 'Unsupported V3 claim operation.' });
}
