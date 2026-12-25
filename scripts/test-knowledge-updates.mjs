import assert from 'node:assert/strict';
import test from 'node:test';
import { knowledgeUpdatesApi } from '../src/knowledge-updates.js';
import { notificationChanges, renderKnowledgeUpdates } from '../public/knowledge-updates.js';

const request = new Request('https://test.invalid/api/knowledge-updates');
const env = { UID: 0, NTFY_READ_PASSWORD: 'test-only' };
test('feed rejects guests, writes and missing configuration before fetching', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected fetch'); });
  for (const UID of [1, 'demo']) assert.equal((await knowledgeUpdatesApi(request, { ...env, UID })).status, 403);
  assert.equal((await knowledgeUpdatesApi(new Request(request, { method: 'POST' }), env)).status, 405);
  assert.equal((await knowledgeUpdatesApi(request, {})).status, 503);
});
test('feed authenticates without redirects, filters events, sorts and caps notifications', async t => {
  const rows = Array.from({ length: 105 }, (_, i) => ({ event: 'message', topic: 'bat-vault', id: String(i), time: i, message: 'Updated: test.md' }));
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'https://ntfy.alcoberlabs.xyz/bat-vault/json?poll=1&since=24h');
    assert.equal(opts.headers.authorization, 'Basic ' + btoa('vault-reader:test-only'));
    assert.equal(opts.redirect, 'manual');
    return new Response([...rows, { event: 'keepalive' }, { ...rows[0], topic: 'other' }].map(JSON.stringify).join('\n') + '\n');
  });
  const response = await knowledgeUpdatesApi(request, env);
  const data = await response.json();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(data.messages.length, 100);
  assert.equal(data.messages[0].time, 104);
  assert.equal(data.messages.at(-1).time, 5);
});
test('upstream errors and malformed responses do not expose credentials or server details', async t => {
  for (const result of [new Response('secret details', { status: 401 }), new Response('invalid json'), Response.redirect('https://other.invalid/')]) {
    t.mock.method(globalThis, 'fetch', async () => result);
    const response = await knowledgeUpdatesApi(request, env);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /secret|test-only/);
  }
});
const esc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
test('page handles owner access, escaped content, Obsidian links, empty and error states', async () => {
  const list = { innerHTML: '' }, view = { innerHTML: '', querySelector: () => list };
  const options = { esc, tz: 'America/New_York', role: 'owner' };
  await renderKnowledgeUpdates(view, { ...options, role: 'guest', api: () => assert.fail('Guest fetched feed') });
  assert.match(view.innerHTML, /only to the owner/);
  await renderKnowledgeUpdates(view, { ...options, api: async () => ({ messages: [{ title: '<script>', time: 1, message: '<img src=x>\nobsidian://open?vault=Bat%20Vault&file=test.md\njavascript:alert(1)' }], queried_at: new Date().toISOString() }) });
  assert.match(list.innerHTML, /&lt;script>/);
  assert.match(list.innerHTML, /<table class="knowledge-table">/);
  assert.match(list.innerHTML, /<th scope="col">Received/);
  assert.match(list.innerHTML, /<details><summary>View message/);
  assert.match(list.innerHTML, /Open in Obsidian/);
  assert.doesNotMatch(list.innerHTML, /href="javascript:|<img/);
  await renderKnowledgeUpdates(view, { ...options, api: async () => ({ messages: [], queried_at: new Date().toISOString() }) });
  assert.match(list.innerHTML, /No recent updates/);
  await renderKnowledgeUpdates(view, { ...options, api: async () => { throw new Error('Offline'); } });
  assert.match(list.innerHTML, /Offline/);
  assert.match(list.innerHTML, /Try again/);
});

test('batched notifications become descriptive file changes with safe links and deletion handling', () => {
  const changes = notificationChanges({time: 1, title: 'Bat Vault: 1 added, 1 updated, 1 removed', message: 'Added: Sessions/New session.md\nobsidian://open?vault=Bat%20Vault&file=Sessions%2FNew%20session.md\n\nUpdated: memory/Decisions.md\njavascript:alert(1)\n\nRemoved: Old.md\nobsidian://open?file=Old.md'});
  assert.equal(changes.length, 3);
  assert.deepEqual(changes.map(c => [c.action, c.path]), [['Added', 'Sessions/New session.md'], ['Updated', 'memory/Decisions.md'], ['Removed', 'Old.md']]);
  assert.match(changes[0].link, /^obsidian:/);
  assert.equal(changes[1].link, undefined);
  assert.equal(changes[2].link, null);
});
test('a batch shows a readable update and keeps full paths in the details', async () => {
  const list = { innerHTML: '' }, view = { innerHTML: '', querySelector: () => list };
  await renderKnowledgeUpdates(view, {esc, role: 'owner', tz: 'America/New_York', api: async () => ({messages: [{time:1,title:'Bat Vault: 1 added, 1 removed',message:'Added: memory/Decisions.md\nobsidian://open?file=memory%2FDecisions.md\n\nRemoved: Old.md'}],queried_at:new Date().toISOString()})});
  assert.match(list.innerHTML, /1 recent update/);
  assert.match(list.innerHTML, /<td>Added Decisions and removed Old\.<\/td>/);
  assert.match(list.innerHTML, />Decisions<\/a>/);
  assert.match(list.innerHTML, /class="knowledge-path">memory/);
  assert.match(list.innerHTML, /Removed · Old<\/li>/);
  assert.match(list.innerHTML, /<details><summary>View changes/);
  assert.doesNotMatch(list.innerHTML, /Bat Vault:/);
});
