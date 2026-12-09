import { applyCors, send } from '../../server/concordium/_claim-common.js';
import {
  applyConcordiumTaskAction,
  fetchConcordiumTaskCatalog,
  prepareConcordiumTaskAction,
} from '../../server/concordium/_tasks.js';

function parseTaskBody(body) {
  if (body && typeof body === 'object') {
    if (JSON.stringify(body).length > 12000) {
      throw Object.assign(new Error('Task request is too large.'), { status: 413 });
    }
    return body;
  }
  if (typeof body !== 'string' || body.length > 12000) {
    throw Object.assign(new Error('Invalid task request.'), { status: 400 });
  }
  try { return JSON.parse(body); }
  catch { throw Object.assign(new Error('Invalid task request.'), { status: 400 }); }
}

export default async function handler(req, res) {
  const originAllowed = applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!originAllowed) return send(res, 403, { ok: false, error: 'Origin not allowed.' });

  try {
    if (req.method === 'GET') {
      if (String(req.query?.operation || '') !== 'catalog') {
        return send(res, 400, { ok: false, error: 'Choose the catalog operation.' });
      }
      if (req.query?.account || req.query?.tag) {
        return send(res, 400, { ok: false, error: 'Task progress requires a Concordium Wallet signature.' });
      }
      const tasks = await fetchConcordiumTaskCatalog();
      return send(res, 200, { ok: true, tasks });
    }
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Method not allowed.' });
    if (!String(req.headers?.['content-type'] || '').toLowerCase().includes('application/json')) {
      return send(res, 415, { ok: false, error: 'Send a JSON request.' });
    }
    const body = parseTaskBody(req.body);
    if (body.operation === 'prepare') {
      const prepared = await prepareConcordiumTaskAction({
        action: body.action,
        taskId: body.taskId,
        account: body.account,
        tag: body.tag,
        submission: body.submission,
      });
      return send(res, 200, { ok: true, ...prepared });
    }
    if (body.operation === 'execute') {
      const progress = await applyConcordiumTaskAction({
        action: body.action,
        taskId: body.taskId,
        account: body.account,
        tag: body.tag,
        challenge: body.challenge,
        submission: body.submission,
        signature: body.signature,
      });
      return send(res, 200, { ok: true, progress });
    }
    return send(res, 400, { ok: false, error: 'Choose prepare or execute for a Concordium task action.' });
  } catch (error) {
    const status = Number(error?.status) || 503;
    if (status >= 500) console.error('[Concordium task action]', error?.code || error?.message || 'unknown error');
    return send(res, status, {
      ok: false,
      code: error?.code || 'CONCORDIUM_TASK_ERROR',
      error: status >= 500 && !error?.code ? 'Concordium task action could not be completed.' : error.message,
    });
  }
}
