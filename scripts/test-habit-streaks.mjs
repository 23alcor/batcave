import assert from 'node:assert/strict';
import test from 'node:test';
import { habitStreaks } from '../src/worker.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const habits = [{ id: 'read', name: 'Read', done: 0 }, { id: 'walk', name: 'Walk', done: 0 }];
const checks = (days, habit_id = 'read') => days.map(day => ({ habit_id, day }));

test('streaks use full history, preserve yesterday, and restart after missed days', () => {
  const history = checks(['2026-11-09', '2026-11-08', '2026-11-10', '2026-11-12', '2026-11-13', '2026-11-13', '2026-11-15']);
  const [read, walk] = habitStreaks(habits, history, '2026-11-14');
  assert.deepEqual(read, { ...habits[0], streak: 2, bestStreak: 3 });
  assert.deepEqual(walk, { ...habits[1], streak: 0, bestStreak: 0 });
  assert.equal(habitStreaks(habits, [...history, ...checks(['2026-11-14'])], '2026-11-14')[0].streak, 3);
  assert.equal(habitStreaks(habits, history, '2026-11-16')[0].streak, 1);
  assert.deepEqual(habitStreaks([], history, '2026-11-14'), []);
});

test('calendar days span leap days, year boundaries and daylight saving', () => {
  for (const days of [
    ['2024-02-28', '2024-02-29', '2024-03-01'],
    ['2025-12-30', '2025-12-31', '2026-01-01'],
    ['2026-10-31', '2026-11-01', '2026-11-02'],
  ]) {
    assert.equal(habitStreaks(habits, checks(days), days[2])[0].streak, 3);
  }
  const days = Array.from({ length: 120 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
  assert.equal(habitStreaks(habits, checks(days), days.at(-1))[0].streak, 120);
});

test('unchecking today preserves yesterday; unchecking yesterday breaks the run', () => {
  const history = checks(['2026-11-12', '2026-11-13', '2026-11-14']);
  assert.equal(habitStreaks(habits, history.slice(0, -1), '2026-11-14')[0].streak, 2);
  assert.equal(habitStreaks(habits, history.slice(0, 1), '2026-11-14')[0].streak, 0);
});

test('existing habit widget includes a current streak with singular, zero and empty states', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const source = app.slice(app.indexOf('function habitStreakHtml('), app.indexOf('// A weekly habit'));
  const render = runInNewContext(source + '\nhabitStreakHtml');
  assert.match(render([]), />0<span[^>]+> days</);
  assert.match(render([{ streak: 0 }]), />0<span[^>]+> days</);
  assert.match(render([{ streak: 1 }]), />1<span[^>]+> day</);
  assert.match(render([{ streak: 2 }, { streak: 7 }]), />7<span[^>]+> days</);
  assert.match(app, /aria-label="Habits done today"[^\n]+habitStreakHtml\(d.habits\)/);
  assert.match(app.slice(app.indexOf('function habitsHtml('), app.indexOf('function habitStreakHtml(')), /habitStreakHtml\(habits\)/);
  assert.doesNotMatch(app, /streaks: \{ name:/);
});
