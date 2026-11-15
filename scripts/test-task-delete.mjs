import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf("$('#tk-pop').addEventListener('click',"), app.indexOf("$('#tk-form').addEventListener('keydown',"));
function setup({ confirmed = true, fromList = true, fail = false } = {}) {
  let click;
  const calls = [], button = { dataset: { tkp: 'delete' }, disabled: false };
  const context = {
    tkEditing: { t: { id: 'task-1', title: 'Study' }, fromList },
    $: () => ({ addEventListener: (_, listener) => { click = listener; } }),
    confirm: message => { assert.match(message, /Study.*cannot be undone/); return confirmed; },
    api: async (url, options) => {
      calls.push([url, options.method]);
      assert.equal(button.disabled, true);
      if (fail) throw new Error('Offline');
    },
    closeTaskEditor: () => { calls.push('close'); context.tkEditing = null; },
    toast: message => calls.push(message),
    refreshDash: async () => { calls.push('dashboard'); },
    render: async () => { calls.push('render'); },
    reloadWeek: async () => { calls.push('week'); },
  };
  runInNewContext(source, context);
  return { calls, button, context, click: () => click({ target: { closest: () => button } }) };
}

test('confirmed deletion uses the existing endpoint and refreshes list or calendar', async () => {
  for (const fromList of [true, false]) {
    const s = setup({ fromList });
    await s.click();
    assert.deepEqual(s.calls, [['/api/tasks/task-1', 'DELETE'], 'close', 'Task deleted', ...(fromList ? ['dashboard', 'render'] : ['week', 'dashboard'])]);
    assert.equal(s.button.disabled, false);
  }
});

test('cancellation makes no changes; failure keeps the editor open for retry', async () => {
  const cancelled = setup({ confirmed: false });
  await cancelled.click();
  assert.deepEqual(cancelled.calls, []);
  const failed = setup({ fail: true });
  await failed.click();
  assert.deepEqual(failed.calls, [['/api/tasks/task-1', 'DELETE'], 'Offline']);
  assert.ok(failed.context.tkEditing);
  assert.equal(failed.button.disabled, false);
});
