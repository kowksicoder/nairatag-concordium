import challengeHandler from '../../server/concordium-id-proof/challenge.js';
import statusHandler from '../../server/concordium-id-proof/status.js';
import verifyHandler from '../../server/concordium-id-proof/verify.js';

const handlers = {
  challenge: challengeHandler,
  status: statusHandler,
  verify: verifyHandler,
};

export default async function handler(req, res) {
  const action = String(req.query?.action || '');
  const selected = handlers[action];
  if (!selected) return res.status(400).json({ ok: false, error: 'A valid Concordium ID proof action is required.' });
  return selected(req, res);
}
