import { Buffer } from 'node:buffer';

const MAX_UPLOAD = 10_000_000;
const MAX_TEXT = 1_500_000;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

// Check ZIP expansion before the Word parser allocates its XML strings.
async function checkDocx(buffer) {
  const { fromBuffer } = await import('yauzl');
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      let bytes = 0;
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', entry => {
        bytes += entry.uncompressedSize;
        if (bytes > 20_000_000 || zip.entryCount > 2000 || entry.isEncrypted()) {
          zip.close();
          reject(fail('This Word document is encrypted or expands beyond the document limit.'));
        } else zip.readEntry();
      });
      zip.readEntry();
    });
  });
}

async function documentText(file) {
  if (!/\.(docx?|pdf)$/i.test(file.name)) throw fail('Choose a Word (.doc, .docx) or PDF file.');
  if (!file.size) throw fail('The document is empty.');
  if (file.size > MAX_UPLOAD) throw fail('Documents must be 10 MB or smaller.', 413);
  const buffer = Buffer.from(await file.arrayBuffer());
  let text;
  try {
    if (/\.pdf$/i.test(file.name)) {
      if (!buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('Invalid PDF');
      const { getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(buffer), { isEvalSupported: false, maxImageSize: 1_000_000 });
      try {
        if (pdf.numPages > 200) throw fail('PDFs must have 200 pages or fewer.', 413);
        const pages = [];
        let bytes = 0;
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const content = await page.getTextContent();
          const part = content.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('');
          bytes += Buffer.byteLength(part) + 2;
          if (bytes > MAX_TEXT) throw fail('Extracted text exceeds the 1.5 MB transcript limit.', 413);
          pages.push(part);
          page.cleanup();
        }
        text = pages.join('\n\n');
      } finally { await pdf.loadingTask.destroy(); }
    } else {
      if (/\.docx$/i.test(file.name)) await checkDocx(buffer);
      else if (buffer.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1') throw new Error('Invalid Word document');
      const { default: WordExtractor } = await import('word-extractor');
      const doc = await new WordExtractor().extract(buffer);
      text = [doc.getBody(), doc.getFootnotes(), doc.getEndnotes(), doc.getTextboxes()].filter(Boolean).join('\n\n');
    }
  } catch (error) {
    if (error.status) throw error;
    throw fail('Could not read this document. Use an unencrypted Word document or PDF with selectable text.');
  }
  if (!text.trim()) throw fail('No text found. Scanned PDFs need OCR before uploading.');
  if (Buffer.byteLength(text) > MAX_TEXT) throw fail('Extracted text exceeds the 1.5 MB transcript limit.', 413);
  return text.trim();
}

export async function sessionDocument(req) {
  // Bound the whole multipart body, including requests without Content-Length.
  const chunks = [];
  let size = 0;
  const reader = req.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_UPLOAD + MAX_TEXT + 65_536) {
        await reader.cancel();
        throw fail('The upload is too large.', 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let data;
  try { data = await new Response(Buffer.concat(chunks), { headers: req.headers }).formData(); }
  catch { throw fail('Invalid document upload.'); }
  const files = data.getAll('file');
  if (files.length > 1) throw fail('Upload one document per session.');
  const file = files[0];
  const b = Object.fromEntries(data);
  if (file) {
    if (typeof file.arrayBuffer !== 'function') throw fail('Choose a document file.');
    const extracted = await documentText(file);
    b.transcript = [typeof b.transcript === 'string' ? b.transcript.trim() : '', extracted].filter(Boolean).join('\n\n');
  }
  return b;
}
