import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { transcriptsApi, transcriptsIngest } from '../src/transcripts.js';

// A small D1 stand-in on real SQLite, with the transcripts migrations applied.
function database() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);');
  for (const name of ['0005_transcripts', '0019_transcript_captures']) db.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
  // node:sqlite won't bind positional values to D1-style ?1 ?2 placeholders, so expand them in order.
  const expand = (sql, values) => {
    const ordered = [];
    const text = sql.replace(/\?(\d+)/g, (_, n) => { ordered.push(values[Number(n) - 1] ?? null); return '?'; });
    return [text, /\?\d/.test(sql) ? ordered : values];
  };
  return {
    raw: db,
    prepare(sql) {
      let values = [];
      const run = (method) => { const [text, v] = expand(sql, values); return db.prepare(text)[method](...v); };
      const statement = {
        bind(...v) { values = v; return statement; },
        async run() { return { meta: { changes: Number(run('run').changes) } }; },
        async first() { return run('get') ?? null; },
        async all() { return { results: run('all') }; },
      };
      return statement;
    },
  };
}

function harness() {
  const env = { DB: database(), OPENAI_API_KEY: 'test', OPENAI_BASE_URL: 'https://openai.invalid/v1' };
  const pending = [];
  const ctx = { waitUntil(p) { pending.push(p); } };
  let summaries = 0;
  globalThis.fetch = async (url, init) => {
    summaries++;
    const input = JSON.parse(init.body).input[0].content;
    const note = { title: 'Captured session', kind: 'work', category: 'coding', target: '', summary: `Saw ${input.length} characters.`,
      changed: [], decisions: [], next: [], covered: [], key_ideas: [], unclear: [], review: [], links: [], concepts: [] };
    return new Response(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(note) }] }] }), { status: 200 });
  };
  async function call(method, path, body, api = false) {
    const url = new URL('https://test.invalid' + path);
    const req = new Request(url, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
    const response = await (api ? transcriptsApi : transcriptsIngest)(req, env, url, ctx);
    await Promise.all(pending.splice(0));
    return { status: response.status, data: await response.json() };
  }
  const send = (body) => call('POST', '/api/ingest/transcripts', body);
  const row = (id) => env.DB.raw.prepare('SELECT * FROM transcripts WHERE id = ?').get(id);
  const count = () => env.DB.raw.prepare('SELECT COUNT(*) AS n FROM transcripts').get().n;
  return { env, call, send, row, count, summaries: () => summaries };
}

const capture = 'ralphme-test-capture-01';
const turn1 = 'User: fix the login bug\n\nAssistant: Looking at auth.js now.';
const turn2 = turn1 + '\n\nUser: also add a test\n\nAssistant: Added test-auth.mjs; all tests pass.';
const turn3 = turn2 + '\n\nUser: ship it\n\nAssistant: Deployed version 42.';

test('resends of one conversation update a single transcript', async () => {
  const h = harness();
  const a = await h.send({ transcript: turn1, source: 'claude-code', capture_id: capture });
  assert.equal(a.status, 202);
  assert.equal(a.data.revision, 1);
  const same = await h.send({ transcript: turn1, source: 'claude-code', capture_id: capture });
  assert.equal(same.data.unchanged, true);
  assert.equal(same.data.id, a.data.id);
  const b = await h.send({ transcript: turn2, source: 'claude-code', capture_id: capture });
  assert.equal(b.data.id, a.data.id);
  assert.equal(b.data.revision, 2);
  assert.equal(h.count(), 1);
  assert.equal(h.row(a.data.id).transcript, turn2);
  assert.equal(h.summaries(), 0, 'nothing is summarized while the conversation is still going');
});

test('a late, older copy never overwrites newer text', async () => {
  const h = harness();
  const a = await h.send({ transcript: turn2, capture_id: capture });
  const late = await h.send({ transcript: turn1, capture_id: capture });
  assert.equal(late.data.unchanged, true);
  assert.equal(h.row(a.data.id).transcript, turn2);
  assert.equal(h.row(a.data.id).revision, 1);
});

test('a capture waits out its quiet period; final summarizes right away', async () => {
  const h = harness();
  const { data } = await h.send({ transcript: turn1, capture_id: capture });
  const early = await h.call('POST', `/api/ingest/transcripts/${data.id}/summarize`, {});
  assert.equal(early.status, 409, 'the bridge cannot summarize during the quiet period');
  await h.send({ transcript: turn2, capture_id: capture, final: true });
  assert.equal(h.summaries(), 1);
  assert.equal(h.row(data.id).status, 'ready');
  assert.equal(h.row(data.id).quiet_until, null);
});

test('a final send with no new text still summarizes', async () => {
  const h = harness();
  const { data } = await h.send({ transcript: turn1, capture_id: capture });
  const end = await h.send({ transcript: turn1, capture_id: capture, final: true });
  assert.equal(end.data.unchanged, true);
  assert.equal(h.summaries(), 1);
  assert.equal(h.row(data.id).status, 'ready');
});

test('the quiet period ends on its own', async () => {
  const h = harness();
  const { data } = await h.send({ transcript: turn1, capture_id: capture });
  h.env.DB.raw.prepare("UPDATE transcripts SET quiet_until = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(data.id);
  const r = await h.call('POST', `/api/ingest/transcripts/${data.id}/summarize`, {});
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'ready');
});

test('an update after filing reopens it, keeps where it was filed and bumps the revision', async () => {
  const h = harness();
  const { data } = await h.send({ transcript: turn1, capture_id: capture, final: true });
  const filed = await h.call('POST', `/api/ingest/transcripts/${data.id}/filed`, { path: 'Sessions/2026-11/Session.md' });
  assert.equal(filed.status, 200);
  await h.send({ transcript: turn3, capture_id: capture, final: true });
  const r = h.row(data.id);
  assert.equal(r.status, 'ready');
  assert.equal(r.revision, 2);
  assert.equal(r.filed_path, 'Sessions/2026-11/Session.md');
  const one = await h.call('GET', `/api/ingest/transcripts/${data.id}`);
  assert.equal(one.data.revision, 2);
  assert.equal(one.data.capture_id, capture);
  assert.match(one.data.summary.summary, new RegExp(`Saw \\d+ characters`));
});

test('a dismissed capture stays dismissed when more of the conversation arrives', async () => {
  const h = harness();
  const { data } = await h.send({ transcript: turn1, capture_id: capture });
  await h.call('PATCH', `/api/transcripts/${data.id}`, { status: 'dismissed' }, true);
  const more = await h.send({ transcript: turn2, capture_id: capture, final: true });
  assert.equal(more.data.status, 'dismissed');
  assert.equal(h.row(data.id).status, 'dismissed');
  assert.equal(h.row(data.id).transcript, turn2);
  assert.equal(h.summaries(), 0);
});

test('two first sends at the same time still make one transcript', async () => {
  const h = harness();
  const [a, b] = await Promise.all([h.send({ transcript: turn1, capture_id: capture }), h.send({ transcript: turn1, capture_id: capture })]);
  assert.equal(a.data.id, b.data.id);
  assert.equal(h.count(), 1);
});

test('the app can summarize a capture before its quiet period ends', async () => {
  const h = harness();
  const { data } = await h.send({ transcript: turn1, capture_id: capture });
  const r = await h.call('POST', `/api/transcripts/${data.id}/summarize`, {}, true);
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'ready');
});

test('transcripts without a capture_id work as before', async () => {
  const h = harness();
  const a = await h.send({ transcript: turn1 });
  const b = await h.send({ transcript: turn1 });
  assert.notEqual(a.data.id, b.data.id);
  assert.equal(h.count(), 2);
  assert.equal(h.summaries(), 2, 'summarized right away');
  const bad = await h.send({ transcript: turn1, capture_id: 'no spaces allowed here' });
  assert.equal(h.row(bad.data.id).capture_id, null, 'an invalid capture_id is ignored');
});
