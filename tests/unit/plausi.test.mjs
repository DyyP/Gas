import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkReading, latestKnown, knownDates } from '../../docs/js/plausi.js';

const ctx = (over = {}) => ({ today: '2026-11-08', minDate: '2025-11-01', maxPerDay: 20, latest: { date: '2026-10-31', time: null, value: 2309 }, ...over });

test('checkReading: harte Fehler', () => {
  assert.ok(checkReading({ date: '2026-11-09', value: 2310 }, ctx()).error);
  assert.ok(checkReading({ date: '2025-10-31', value: 2310 }, ctx()).error);
  assert.ok(checkReading({ date: '2026-02-30', value: 2310 }, ctx()).error);
  assert.ok(checkReading({ date: '2026-11-08', value: NaN }, ctx()).error);
  assert.match(checkReading({ date: '2026-11-08', value: 2300 }, ctx()).error, /kleiner als zuletzt/);
});

test('checkReading: Rückfrage bei unplausiblem Verbrauch, nicht bei normalem', () => {
  assert.deepEqual(checkReading({ date: '2026-11-08', time: '20:00', value: 2312 }, ctx()), {});
  const w = checkReading({ date: '2026-11-08', time: '12:00', value: 23095 }, ctx());
  assert.match(w.warn, /m³ pro Tag/);
  assert.ok(w.perDay > 20);
  assert.deepEqual(checkReading({ date: '2026-11-08', value: 23095 }, ctx({ maxPerDay: 0 })), {});
});

test('checkReading: Nachtrag vor dem letzten Stand prüft der Server', () => {
  assert.deepEqual(checkReading({ date: '2026-10-01', value: 1 }, ctx()), {});
});

test('checkReading: ohne bekannten Stand nur Formprüfung', () => {
  assert.deepEqual(checkReading({ date: '2026-11-08', value: 5 }, ctx({ latest: null })), {});
});

test('latestKnown: berücksichtigt wartende Einträge, ignoriert Abgelehntes und offene Rückfragen', () => {
  const last = { date: '2026-10-31', time: null, value: 2309 };
  const q = [
    { date: '2026-11-05', time: '08:00', value: 2311, state: 'pending' },
    { date: '2026-11-07', time: '08:00', value: 9999, state: 'rejected' },
    { date: '2026-11-07', time: '09:00', value: 9998, state: 'confirm' },
  ];
  assert.deepEqual(latestKnown(last, q), { date: '2026-11-05', time: '08:00', value: 2311 });
  assert.deepEqual(latestKnown(null, []), null);
});

test('checkReading: Uhrzeit in der Zukunft, weiterer Stand am Tag nur mit Uhrzeit, Aufheizen ohne Rückfrage', () => {
  const c = over => ctx({ now: '13:00', latest: { date: '2026-11-08', time: '07:00', value: 2310 }, known: new Set(['2026-11-05', '2026-11-08']), ...over });
  assert.match(checkReading({ date: '2026-11-08', time: '14:00', value: 2311 }, c()).error, /Uhrzeit liegt in der Zukunft/);
  assert.deepEqual(checkReading({ date: '2026-11-08', time: '09:00', value: 2314 }, c()), {}, '4 m³ in 2 h');
  assert.match(checkReading({ date: '2026-11-08', time: '09:00', value: 2309 }, c()).error, /08\.11\.2026, 07:00 Uhr/);
  assert.match(checkReading({ date: '2026-11-05', time: null, value: 2305 }, c()).error, /bitte die Uhrzeit angeben/);
  assert.deepEqual(checkReading({ date: '2026-11-05', time: '18:00', value: 2305 }, c()), {});
  assert.deepEqual(checkReading({ date: '2026-11-06', time: null, value: 2305 }, c()), {});
});

test('knownDates: Übersicht und Warteschlange, ohne Abgelehnte', () => {
  const o = { last: { date: '2026-11-08' }, intervals: [{ from: '2026-11-01', to: '2026-11-08' }] };
  const q = [{ date: '2026-11-07', state: 'pending' }, { date: '2026-11-06', state: 'rejected' }];
  assert.deepEqual([...knownDates(o, q)].sort(), ['2026-11-01', '2026-11-07', '2026-11-08']);
  assert.equal(knownDates(null, []).size, 0);
});
