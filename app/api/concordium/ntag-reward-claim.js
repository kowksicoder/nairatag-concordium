import { handleNtagRewardClaim } from '../../server/concordium/_ntagRewardFlow.js';

export default async function handler(req, res) {
  return handleNtagRewardClaim(req, res);
}
