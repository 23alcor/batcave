import assert from 'node:assert/strict';
import test from 'node:test';
import { dailyHabitStreak } from '../src/worker.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const habits = [{ id: 'read' }, { id: 'walk' }];
const checks = days => days.flatMap(day => habits.map(h => ({ habit_id: h.id, day })));

test('only days with every daily habit completed count toward the streak', () => {
  const history = checks(['2026-11-11', '2026-11-12', '2026-11-13']);
  history.push({ habit_id: 'read', day: '2026-11-14' });
  assert.equal(dailyHabitStreak(habits, history, '2026-11-14'), 3);
  history.push({ habit_id: 'walk', day: '2026-11-14' });
  assert.equal(dailyHabitStreak(habits, history, '2026-11-14'), 4);
  assert.equal(dailyHabitStreak([], history, '2026-11-14'), 0);
});

test('an incomplete day resets the streak to zero on the next day', () => {
  const history = [...checks(['2026-11-11', '2026-11-12', '2026-11-13']), { habit_id: 'read', day: '2026-11-14' }];
  assert.equal(dailyHabitStreak(habits, history, '2026-11-15'), 0);
  // A different habit checked today cannot hide yesterday's missed habit.
  history.push({ habit_id: 'walk', day: '2026-11-15' });
  assert.equal(dailyHabitStreak(habits, history, '2026-11-15'), 0);
  history.push({ habit_id: 'read', day: '2026-11-15' });
  assert.equal(dailyHabitStreak(habits, history, '2026-11-15'), 1);
});

test('calendar days span leap days, year boundaries, daylight saving and long histories', () => {
  for (const days of [
    ['2024-02-28', '2024-02-29', '2024-03-01'],
    ['2025-12-30', '2025-12-31', '2026-01-01'],
    ['2026-10-31', '2026-11-01', '2026-11-02'],
  ]) assert.equal(dailyHabitStreak(habits, checks(days), days[2]), 3);
  const days = Array.from({ length: 120 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
  assert.equal(dailyHabitStreak(habits, checks(days).reverse(), days.at(-1)), 120);
});

test('unchecking today keeps yesterday alive; duplicates and future checks do not extend it', () => {
  const history = checks(['2026-11-12', '2026-11-13', '2026-11-14']);
  history.pop();
  history.push(...checks(['2026-11-13', '2026-11-16']));
  assert.equal(dailyHabitStreak(habits, history, '2026-11-14'), 2);
  assert.equal(dailyHabitStreak(habits, [], '2026-11-14'), 0);
});

test('all widget sizes display the shared all-habits streak', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const source = app.slice(app.indexOf('function habitStreakHtml('), app.indexOf('// A weekly habit'));
  const render = runInNewContext(source + '\nhabitStreakHtml');
  assert.match(render(0), />0<span[^>]+> days</);
  assert.match(render(1), />1<span[^>]+> day</);
  assert.match(render(7), />7<span[^>]+> days</);
  assert.match(render(7), /All daily habits/);
  assert.match(app, /habitStreakHtml\(d.habitStreak\)/);
  assert.match(app, /habitsHtml\(d.habits, 'Daily', d.weekly, d.habitStreak\)/);
  assert.match(app.slice(app.indexOf('async function viewDaily('), app.indexOf('async function viewGarage(')), /habitStreakHtml\(d.habitStreak\)/);
});
