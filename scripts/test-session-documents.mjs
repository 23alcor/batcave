import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { transcriptsApi, transcriptsIngest } from '../src/transcripts.js';

const fixture = ext => readFileSync(new URL(`./fixtures/sessions/session.${ext}`, import.meta.url));
function pdf(text = 'Reviewed the project upload flow.') {
  const stream = `BT /F1 12 Tf 50 700 Td (${text}) Tj ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let result = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(result.length); result += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = result.length;
  result += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}`;
  return Buffer.from(result + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
}
function upload(name, bytes, text = '') {
  const body = new FormData();
  body.set('transcript', text);
  body.set('title', 'Document session');
  body.set('target', 'Batcave');
  if (name) body.set('file', new Blob([bytes]), name);
  return body;
}
async function send(body, { ingest = false, type } = {}) {
  const rows = [];
  const env = { DB: { prepare() { return { bind(...values) { return { async run() { rows.push(values); } }; } }; } } };
  const url = new URL('https://test.invalid/api/' + (ingest ? 'ingest/' : '') + 'transcripts');
  const req = new Request(url, { method: 'POST', body, ...(type ? { headers: { 'content-type': type } } : {}) });
  const response = await (ingest ? transcriptsIngest : transcriptsApi)(req, env, url);
  return { response, rows, data: await response.json() };
}

test('Word and PDF uploads use existing session storage and preserve metadata and pasted text', async () => {
  for (const ext of ['doc', 'docx', 'pdf']) {
    for (const ingest of [false, true]) {
      const { response, rows } = await send(upload(`session.${ext}`, ext === 'pdf' ? pdf() : fixture(ext), 'Extra context'), { ingest });
      assert.equal(response.status, 202, ext);
      assert.equal(rows.length, 1);
      assert.equal(rows[0][3], 'Document session');
      assert.equal(rows[0][4], 'Batcave');
      assert.match(rows[0][8], /^Extra context\n\n/);
      assert.match(rows[0][8], /project upload flow/);
      assert.equal(rows[0][9], rows[0][8].length);
    }
  }
});

test('pasted, JSON and plain-text transcripts still work', async () => {
  for (const [body, type] of [[upload(null, null, 'Pasted transcript')], [JSON.stringify({ transcript: 'JSON transcript' }), 'application/json'], ['Plain transcript', 'text/plain']]) {
    const { response, rows } = await send(body, { type });
    assert.equal(response.status, 202);
    assert.match(rows[0][8], /transcript/);
  }
});

test('bad documents and size violations never write a session', async () => {
  const expanded = Buffer.from(fixture('docx'));
  expanded.writeUInt32LE(21_000_000, expanded.indexOf(Buffer.from('504b0102', 'hex')) + 24);
  const multiple = upload('one.doc', fixture('doc'));
  multiple.append('file', new Blob([fixture('doc')]), 'two.doc');
  const cases = [
    [upload('notes.exe', 'no'), 400], [upload('broken.doc', 'no'), 400],
    [upload('broken.docx', 'no'), 400], [upload('broken.pdf', 'no'), 400],
    [upload('empty.pdf', pdf('')), 400], [upload('empty.doc', ''), 400],
    [upload('large.pdf', new Uint8Array(10_000_001)), 413],
    [upload('expanded.docx', expanded), 400], [multiple, 400],
    [upload(null, null, ''), 400],
    [upload('session.doc', fixture('doc'), 'x'.repeat(1_500_000)), 413],
    [new Uint8Array(12_000_000), 413, 'multipart/form-data; boundary=test'],
    ['invalid multipart', 400, 'multipart/form-data; boundary=test'],
  ];
  for (const [body, status, type] of cases) {
    const { response, rows, data } = await send(body, { type });
    assert.equal(response.status, status, data.error);
    assert.equal(rows.length, 0);
  }
});
