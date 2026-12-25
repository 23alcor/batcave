import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf("$('#tk-pop').addEventListener('click',"), app.indexOf("$('#tk-form').addEventListener('keydown',"));
function setup({ fromList = true, fail = false } = {}) {
  let click;
  const calls = [], button = { dataset: { tkp: 'delete' }, disabled: false };
  const context = {
    tkEditing: { t: { id: 'task-1', title: 'Study' }, fromList },
    $: () => ({ addEventListener: (_, listener) => { click = listener; } }),
    remember: message => calls.push(message),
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

test('recoverable deletion uses the existing endpoint and refreshes list or calendar', async () => {
  for (const fromList of [true, false]) {
    const s = setup({ fromList });
    await s.click();
    assert.deepEqual(s.calls, [['/api/tasks/task-1', 'DELETE'], 'close', 'Moved to Deleted', ...(fromList ? ['dashboard', 'render'] : ['week', 'dashboard'])]);
    assert.equal(s.button.disabled, false);
  }
});

test('failure keeps the editor open for retry', async () => {
  const failed = setup({ fail: true });
  await failed.click();
  assert.deepEqual(failed.calls, [['/api/tasks/task-1', 'DELETE'], 'Offline']);
  assert.ok(failed.context.tkEditing);
  assert.equal(failed.button.disabled, false);
});

// Exercise the real task routes against SQLite so deletion cannot silently become destructive again.
async function taskDatabase(t) {
  const { DatabaseSync } = await import('node:sqlite');
  const { default: worker } = await import('../src/worker.js');
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../migrations/0004_habit_cadence.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../migrations/0013_shared_wishlist.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../migrations/0020_task_duration.sql', import.meta.url), 'utf8'));
  t.after(() => sql.close());
  function prepare(query, params = []) {
    const args = [];
    const statement = sql.prepare(query.replace(/\?(\d+)/g, (_, n) => { args.push(params[+n - 1]); return '?'; }));
    return {
      bind: (...values) => prepare(query, values),
      all: async () => ({ results: statement.all(...args) }),
      first: async () => statement.get(...args) || null,
      run: async () => ({ meta: { changes: Number(statement.run(...args).changes) } }),
    };
  }
  const env = { DB: { prepare, batch: async statements => Promise.all(statements.map(statement => statement.run())) }, DEV_BYPASS: '1' };
  const call = (path, method = 'GET', body) => worker.fetch(new Request('https://test.invalid/api/tasks' + path, {
    method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
  }), env, {});
  const projects = (path = '', method = 'GET', body) => worker.fetch(new Request('https://test.invalid/api/projects' + path, {
    method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
  }), env, {});
  const habits = (path = '', method = 'GET', body) => worker.fetch(new Request('https://test.invalid/api/habits' + path, {
    method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
  }), env, {});
  const labels = (method, body) => worker.fetch(new Request('https://test.invalid/api/habit-labels', {
    method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }), env, {});
  return { sql, call, projects, habits, labels };
}

test('habit labels can be added and removed without losing assigned habits or history', async t => {
  const { sql, habits, labels } = await taskDatabase(t);
  sql.exec("INSERT INTO habits (id,name) VALUES ('h','Guitar'); INSERT INTO habit_checks (habit_id,day) VALUES ('h','2026-12-13')");
  assert.equal((await labels('POST', { name: 'Music' })).status, 200);
  assert.equal((await labels('POST', { name: 'music' })).status, 400);
  assert.equal((await habits('/h', 'PATCH', { category: 'Music' })).status, 200);
  let state = await (await habits()).json();
  assert.equal(state.habits[0].category, 'Music');
  assert.ok(state.labels.find(x => x.name === 'Music' && x.color));
  assert.equal((await labels('DELETE', { name: 'Music' })).status, 200);
  state = await (await habits()).json();
  assert.equal(state.habits[0].category, 'Unassigned');
  assert.equal(state.labels.some(x => x.name === 'Music'), false);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM habit_checks WHERE habit_id='h'").get().n, 1);
  assert.equal((await labels('POST', { name: 'Music' })).status, 200);
  assert.equal((await (await habits()).json()).habits[0].category, 'Unassigned');
});

test('habit category moves persist without changing checks and reject invalid categories', async t => {
  const { sql, habits } = await taskDatabase(t);
  sql.exec("INSERT INTO habits (id,name) VALUES ('h','Guitar'); INSERT INTO habit_checks (habit_id,day) VALUES ('h','2026-12-13')");
  assert.equal((await habits('/h', 'PATCH', { category: 'Skills' })).status, 200);
  assert.equal((await (await habits()).json()).habits[0].category, 'Skills');
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM habit_checks WHERE habit_id='h'").get().n, 1);
  assert.equal((await habits('/h', 'PATCH', { category: 'Invalid' })).status, 400);
  assert.equal((await habits('/missing', 'PATCH', { category: 'Career' })).status, 404);
});

test('project archives remain discoverable and retain their tasks after restoration', async t => {
  const { sql, projects } = await taskDatabase(t);
  sql.exec("INSERT INTO projects (id,name) VALUES ('p','School'); INSERT INTO tasks (id,title,project_id) VALUES ('task','Study','p')");
  assert.equal((await projects('/p', 'PATCH', { archived: true })).status, 200);
  let list = await (await projects('?include_archived=true')).json();
  assert.equal(list.projects.some(p => p.id === 'p'), false);
  assert.equal(list.archived.some(p => p.id === 'p'), true);
  assert.equal((await (await projects('/p')).json()).tasks[0].id, 'task');
  assert.equal((await projects('/p', 'PATCH', { archived: false })).status, 200);
  list = await (await projects('?include_archived=true')).json();
  assert.equal(list.projects.some(p => p.id === 'p'), true);
  assert.equal(list.archived.some(p => p.id === 'p'), false);
});

test('renaming a project preserves a custom short name and its tasks', async t => {
  const { sql, projects } = await taskDatabase(t);
  sql.exec("INSERT INTO projects (id,name,short_name) VALUES ('p','Machine Learning','ML'); INSERT INTO tasks (id,title,project_id) VALUES ('task','Study','p')");
  assert.equal((await projects('/p', 'PATCH', { name: 'Applied ML' })).status, 200);
  const result = await (await projects('/p')).json();
  assert.equal(result.project.name, 'Applied ML');
  assert.equal(result.project.short_name, 'ML');
  assert.equal(result.tasks[0].id, 'task');
});

test('DELETE keeps all task data, including completion, and restored tasks return to open lists', async t => {
  const { sql, call } = await taskDatabase(t);
  sql.exec("INSERT INTO projects (id,name) VALUES ('p','School'); INSERT INTO tasks (id,title,project_id,status,done_at,notes,due_at,url) VALUES ('task','Study','p','done','2026-11-14T18:00:00Z','Keep notes','2026-11-15','https://example.com')");
  const before = sql.prepare("SELECT * FROM tasks WHERE id='task'").get();
  assert.equal((await call('/task', 'DELETE')).status, 200);
  assert.equal((await call('/task', 'DELETE')).status, 200);
  const after = sql.prepare("SELECT * FROM tasks WHERE id='task'").get();
  for (const key of Object.keys(before).filter(k => !['status', 'updated_at'].includes(k))) assert.equal(after[key], before[key], key);
  assert.equal(after.status, 'deleted');
  assert.equal((await (await call('?view=done')).json()).tasks.length, 0);
  const deleted = (await (await call('?view=deleted')).json()).tasks;
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].project, 'School');
  assert.equal((await call('/task', 'PATCH', { status: 'open' })).status, 200);
  assert.equal((await (await call('?view=deleted')).json()).tasks.length, 0);
  assert.equal((await (await call('?view=open')).json()).tasks[0].id, 'task');
  assert.equal((await call('/missing', 'DELETE')).status, 404);
  assert.equal((await call('/task', 'PATCH', { status: 'invalid' })).status, 400);
});

test('completed list includes every project and inbox item, with no 50-task cutoff', async t => {
  const { sql, call } = await taskDatabase(t);
  sql.exec("INSERT INTO projects (id,name,archived) VALUES ('a','Active',0),('b','Archived',1)");
  const insert = sql.prepare('INSERT INTO tasks (id,title,kind,project_id,status,done_at) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 65; i++) insert.run('t' + i, 'Task ' + i, i % 2 ? 'task' : 'inbox', ['a', 'b', null][i % 3], 'done', '2026-11-14T18:00:00Z');
  sql.exec("INSERT INTO tasks (id,title,status) VALUES ('open','Still open','open'),('deleted','Removed','deleted')");
  const rows = (await (await call('?view=done')).json()).tasks;
  assert.equal(rows.length, 65);
  assert.ok(rows.some(t => t.kind === 'inbox'));
  assert.ok(rows.some(t => t.project === 'Archived'));
  assert.ok(rows.some(t => t.project === 'Other'));
  const projectRows = (await (await call('?view=done&project=a')).json()).tasks;
  assert.ok(projectRows.every(t => t.project_id === 'a'));
  assert.equal((await (await call('?view=open&include=done')).json()).done.length, 65);
});

test('Inbox history renders escaped titles, project context and recoverable actions', () => {
  const source = app.slice(app.indexOf('function taskHistoryHtml('), app.indexOf('async function viewInbox('));
  const render = runInNewContext(source + '\ntaskHistoryHtml', { esc: s => String(s).replaceAll('<', '&lt;').replaceAll('>', '&gt;') });
  const tasks = [{ id: '1', title: '<Study>', project: 'School' }];
  assert.match(render(tasks), /Completed · 1/);
  assert.match(render(tasks), /&lt;Study&gt;/);
  assert.match(render(tasks), /School/);
  assert.match(render(tasks), />Reopen</);
  assert.match(render(tasks, true), />Restore</);
  assert.doesNotMatch(render(tasks, true), />Delete</);
  assert.match(render([], true), /No deleted tasks/);
});
