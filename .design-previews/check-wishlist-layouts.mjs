// Run with the isolated fixture at http://127.0.0.1:8790; never use production data.
import assert from 'node:assert/strict';
import { Browser, sleep } from '/Users/hasatic/.codex/skills/design-taste-frontend/scripts/lib/cdp.mjs';
const browser = await Browser.launch();
try {
  const page = await browser.newPage({ width: 1440, height: 1000 });
  await page.goto('http://127.0.0.1:8790/#/wishlist', { settleMs: 100 });
  const styles = await page.eval(() => [...document.querySelector('#wish-style').options].map(o => o.value));
  assert.equal(styles.length, 10);
  assert.equal(await page.eval(() => document.querySelector('#wish-add-dialog').open), false);
  await page.eval(() => document.querySelector('[data-action="wish-add"]').click());
  assert.equal(await page.eval(() => document.activeElement.id), 'w-n');
  assert.equal(await page.eval(() => document.querySelector('[data-form="add-wish"]').checkValidity()), false);
  await page.eval(() => { document.querySelector('#w-n').value = 'Draft item'; document.querySelector('[data-action="wish-add-cancel"]').click(); });
  assert.equal(await page.eval(() => document.querySelector('#wish-add-dialog').open), false);
  await page.eval(() => document.querySelector('[data-action="wish-add"]').click());
  assert.equal(await page.eval(() => document.querySelector('#w-n').value), 'Draft item');
  await page.eval(() => document.querySelector('[data-action="wish-add-cancel"]').click());

  assert.equal(await page.eval(() => document.querySelectorAll('.wish-item').length), 3);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewport({ width, height: 1000 });
    for (const style of styles) {
      const result = await page.eval(style => {
        const select = document.querySelector('#wish-style'); select.value = style; select.dispatchEvent(new Event('change', { bubbles: true }));
        return { active: document.querySelector('#wish-list').dataset.style, saved: localStorage.getItem('batcave-wish-style'), overflow: document.documentElement.scrollWidth > innerWidth, cardsOverflow: [...document.querySelectorAll('.wish-item')].some(el => el.scrollWidth > el.clientWidth + 1), forms: document.querySelectorAll('[data-action="wish-edit"]').length };
      }, style);
      assert.equal(result.active, style); assert.equal(result.saved, style); assert.equal(result.overflow, false, `${style} at ${width}`); assert.equal(result.cardsOverflow, false, `${style} card at ${width}`); assert.equal(result.forms, 3);
    }
  }
  await page.eval(() => document.querySelector('[data-action="wish-edit"][data-id="camera"]').click());
  assert.equal(await page.eval(() => document.querySelector('#wish-edit-dialog').open), true);
  assert.equal(await page.eval(() => document.activeElement.name), 'name');
  const savedName = await page.eval(() => document.querySelector('[data-form="edit-wish"]').elements.name.value);
  await page.eval(() => { document.querySelector('[data-form="edit-wish"]').elements.name.value = 'Unsaved camera'; document.querySelector('[data-action="wish-edit-cancel"]').click(); });
  await page.eval(() => document.querySelector('[data-action="wish-edit"][data-id="camera"]').click());
  assert.equal(await page.eval(() => document.querySelector('[data-form="edit-wish"]').elements.name.value), savedName);
  await page.eval(() => { document.querySelector('[data-action="wish-edit-cancel"]').click(); const select = document.querySelector('#wish-style'); select.value = 'gallery'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.send('Page.reload'); await sleep(400);
  assert.equal(await page.eval(() => document.querySelector('#wish-style').value), 'gallery');
  const initialWrites = await page.eval(async () => (await (await fetch('/api/test-calls')).json()).filter(c => c.method === 'PATCH').length);
  for (const style of styles) {
    await page.eval(style => {
      const select = document.querySelector('#wish-style'); select.value = style; select.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('[data-action="wish-edit"][data-id="camera"]').click();
      const form = document.querySelector('[data-form="edit-wish"]');
      const status = form.elements.status; status.value = status.value === 'Searching' ? 'Waiting for discount' : 'Searching'; form.requestSubmit();
    }, style);
    await sleep(50);
  }
  const calls = await page.eval(async () => (await fetch('/api/test-calls')).json());
  assert.equal(calls.filter(c => c.method === 'PATCH').length - initialWrites, 10);
  await page.eval(() => {
    document.querySelector('[data-action="wish-edit"][data-id="camera"]').click();
    const form = document.querySelector('[data-form="edit-wish"][data-id="camera"]'); form.elements.name.value = 'Edited camera'; form.requestSubmit();
  }); await sleep(250);
  assert.equal(await page.eval(() => document.querySelector('#wish-title-camera').textContent), 'Edited camera');
  assert.equal(await page.eval(() => document.querySelector('.sharing-settings').open), false);
  for (const width of [1440, 390]) {
    await page.setViewport({ width, height: 1000 });
    for (const style of ['budget-classic', 'image-first', 'split-panel', 'gallery', 'status-led']) {
      await page.eval(style => { const el = document.querySelector('#wish-style'); el.value = style; el.dispatchEvent(new Event('change', { bubbles: true })); }, style);
      await page.screenshot({ path: `/tmp/wishlist-${style}-${width}.jpg`, fullPage: true });
    }
  }
  await page.eval(() => localStorage.setItem('batcave-wish-style', 'unknown-style'));
  await page.send('Page.reload'); await sleep(350);
  assert.equal(await page.eval(() => document.querySelector('#wish-style').value), 'image-first');
  await page.eval(async () => {
    const { items } = await (await fetch('/api/wishlist')).json();
    const image = items.find(i => i.id === 'camera').images[0];
    await fetch('/api/wishlist/camera', { method: 'PATCH', body: JSON.stringify({ images: Array(6).fill(image) }) });
  });
  await page.send('Page.reload'); await sleep(350);
  await page.setViewport({ width: 320, height: 1000 });
  for (const style of styles) {
    assert.equal(await page.eval(style => {
      const select = document.querySelector('#wish-style'); select.value = style; select.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('[data-action="wish-edit"][data-id="camera"]').click();
      const overflow = document.documentElement.scrollWidth > innerWidth;
      document.querySelector('[data-action="wish-edit-cancel"]').click();
      return overflow;
    }, style), false, style + ' with six images and open editing');
  }
  const blocked = await browser.newPage({ width: 390, height: 844 });
  await blocked.send('Page.addScriptToEvaluateOnNewDocument', { source: "Storage.prototype.getItem = Storage.prototype.setItem = () => { throw new Error('Storage blocked'); };" });
  await blocked.goto('http://127.0.0.1:8790/#/wishlist', { settleMs: 100 });
  assert.equal(await blocked.eval(() => document.querySelector('#wish-style').value), 'image-first');
  await blocked.eval(() => { const select = document.querySelector('#wish-style'); select.value = 'gallery'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  assert.equal(await blocked.eval(() => document.querySelector('#wish-list').dataset.style), 'gallery');
  assert.deepEqual(blocked.consoleErrors, []);
  await page.eval(() => { const el = document.querySelector('#wish-style'); el.value = 'status-led'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  assert.equal(await page.eval(() => { const card = document.querySelector('[aria-labelledby="wish-title-reader"]'); return card.querySelector('.wish-status').getBoundingClientRect().top < card.querySelector('.wish-title').getBoundingClientRect().top; }), true);
  assert.deepEqual(page.consoleErrors, []);
  console.log('Passed: all 10 styles at 1440/768/390/320px, persistence, invalid preference fallback, unsaved edits, status writes in every style, item editing and hidden sharing controls.');
} finally { await browser.close(); }
