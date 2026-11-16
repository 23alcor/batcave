import assert from 'node:assert/strict';
import test from 'node:test';
import { loopQuery, openLoopsApi, OpenLoopsRelay } from '../src/open-loops.js';
const url = new URL('https://test.invalid/api/open-loops');

test('only owner GET queries can reach the manager; invalid filters fail before relay', async () => {
  let calls = 0;
  const env = { UID: 0, LOOP_RELAY: { idFromName: x => x, get: () => ({ query: async q => { calls++; return Response.json(q); } }) } };
  assert.equal((await openLoopsApi(new Request(url), { ...env, UID: 1 }, url)).status, 403);
  assert.equal((await openLoopsApi(new Request(url), { ...env, UID: 'demo' }, url)).status, 403);
  assert.equal((await openLoopsApi(new Request(url, { method: 'POST' }), env, url)).status, 405);
  assert.equal(calls, 0);
  assert.deepEqual(await (await openLoopsApi(new Request(url), env, url)).json(), { status: 'open', offset: 0 });
  assert.equal(calls, 1);
  for (const query of ['?status=deleted', '?offset=-1', '?offset=1.5', '?offset=NaN']) assert.equal(loopQuery(new URL(url + query)), null);
});
function fixture() {
  const sockets = [];
  const context = { getWebSockets: () => sockets, storage: { setAlarm: async () => {} } };
  const relay = new OpenLoopsRelay(context, { INGEST_TOKEN: 'test-only-token' });
  function socket() {
    let state = { authenticated: false, deadline: Date.now() + 10000 };
    const s = { sent: [], closed: false, deserializeAttachment: () => state, serializeAttachment: v => { state = v; }, send: m => { const data = JSON.parse(m); s.sent.push(data); if (data.type === 'query') s.onQuery?.(data); }, close: () => { s.closed = true; } };
    sockets.push(s); return s;
  }
  return { relay, socket };
}
test('manager authenticates before access; responses are correlated to the requesting socket', async () => {
  const { relay, socket } = fixture();
  const wrong = socket();
  await relay.webSocketMessage(wrong, JSON.stringify({ type: 'authenticate', token: 'wrong' }));
  assert.equal(wrong.closed, true);
  assert.equal((await relay.query({ status: 'open', offset: 0 })).status, 503);
  const manager = socket();
  await relay.webSocketMessage(manager, JSON.stringify({ type: 'authenticate', token: 'test-only-token' }));
  assert.equal(manager.sent[0].type, 'connected');
  const sent = new Promise(resolve => { manager.onQuery = resolve; });
  const read = relay.query({ status: 'open', offset: 0 });
  const query = await sent;
  assert.ok(query);
  await relay.webSocketMessage(manager, JSON.stringify({ type: 'result', id: query.id, data: { loops: [] } }));
  assert.deepEqual(await (await read).json(), { loops: [] });
  assert.equal(relay.pending.size, 0);
  const sentAgain = new Promise(resolve => { manager.onQuery = resolve; });
  const pending = relay.query({ status: 'all', offset: 0 });
  await sentAgain;
  relay.webSocketClose(manager);
  assert.equal((await pending).status, 503);
});
test('rotated keys invalidate existing manager sessions', async () => {
  const { relay, socket } = fixture(); const manager = socket();
  await relay.webSocketMessage(manager, JSON.stringify({ type: 'authenticate', token: 'test-only-token' }));
  relay.env.INGEST_TOKEN = 'replacement';
  assert.equal((await relay.query({ status: 'open', offset: 0 })).status, 503);
});
