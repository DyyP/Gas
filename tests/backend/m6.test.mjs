// M6: mehrere Ablesungen pro Tag – Speichern, Bereinigen, Modell nutzt den letzten Stand des Tages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackend, putReadings } from '../fakes/gas.mjs';
import { dwdHttp, seasonalTemp } from '../fakes/dwd.mjs';

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} ≉ ${b} (±${eps})`);
const plain = x => JSON.parse(JSON.stringify(x));

function ready(now = '2026-11-08T19:30:00Z') { // 20:30 in Berlin
  const b = loadBackend({ now });
  b.ctx.setup();
  const send = r => b.post({ v: 1, key: b.store.KEY, action: 'addReading', reading: { time: null, ...r } });
  return { b, send };
}

test('Mehrere Stände pro Tag: gespeichert, sortiert, Zeiträume mit Uhrzeit; erneutes Senden bleibt folgenlos', () => {
  const { b, send } = ready();
  assert.equal(send({ date: '2026-11-08', time: '07:00', value: 2310 }).data.saved, 'new');
  assert.equal(send({ date: '2026-11-08', time: '19:00', value: 2312 }).data.saved, 'new');
  const mid = send({ date: '2026-11-08', time: '13:00', value: 2311.5 }); // Nachtrag zwischen beiden
  assert.equal(mid.data.saved, 'new');
  assert.equal(send({ date: '2026-11-08', time: '13:00', value: 2311.5 }).data.saved, 'duplicate');
  assert.deepEqual(b.sheet('Ablesungen').rows().map(r => r[1]), ['07:00', '13:00', '19:00']);
  const o = mid.data.overview;
  assert.equal(o.readingsCount, 3);
  assert.deepEqual(plain(o.intervals.map(i => [i.from, i.fromTime, i.to, i.toTime, i.m3])), [
    ['2026-11-08', '13:00', '2026-11-08', '19:00', 0.5],
    ['2026-11-08', '07:00', '2026-11-08', '13:00', 1.5],
  ]);
  assert.equal(o.last.time, '19:00');
  // Gleicher Stand später am Tag (nicht geheizt) ist eine echte Ablesung, kein Duplikat
  assert.equal(send({ date: '2026-11-08', time: '20:15', value: 2312 }).data.saved, 'new');
});

test('Ohne Uhrzeit: erster Stand des Tages ok, weiterer verlangt eine Uhrzeit, gleicher Wert = Duplikat', () => {
  const { send } = ready();
  assert.equal(send({ date: '2026-11-05', value: 2300 }).data.saved, 'new');
  assert.equal(send({ date: '2026-11-05', value: 2300 }).data.saved, 'duplicate');
  const c = send({ date: '2026-11-05', value: 2301 });
  assert.equal(c.error.code, 'CONFLICT');
  assert.match(c.error.message, /Uhrzeit angeben/);
  const noon = send({ date: '2026-11-05', time: '12:00', value: 2301 });
  assert.match(noon.error.message, /ohne Uhrzeit, gilt als 12:00/);
  assert.equal(send({ date: '2026-11-05', time: '18:00', value: 2301 }).ok, true);
  assert.match(send({ date: '2026-11-05', time: '15:00', value: 2305 }).error.message, /größer als am 05\.11\.2026, 18:00 Uhr/);
});

test('Uhrzeit in der Zukunft abgelehnt (10 Minuten Spielraum), höchstens 24 Stände pro Tag', () => {
  const { send } = ready();
  assert.match(send({ date: '2026-11-08', time: '21:00', value: 2310 }).error.message, /Uhrzeit liegt in der Zukunft/);
  assert.equal(send({ date: '2026-11-08', time: '20:38', value: 2310 }).ok, true);
  for (let i = 0; i < 24; i++) {
    const t = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`;
    assert.equal(send({ date: '2026-11-07', time: t, value: 2300 + i / 100 }).ok, true, t);
  }
  assert.match(send({ date: '2026-11-07', time: '23:00', value: 2301 }).error.message, /Höchstens 24/);
});

test('Aufheizen am Morgen löst keine Rückfrage aus, ein Tippfehler schon', () => {
  const { send } = ready();
  send({ date: '2026-11-08', time: '06:00', value: 2310 });
  assert.equal(send({ date: '2026-11-08', time: '08:00', value: 2314 }).ok, true, '4 m³ in 2 h: hochgerechnet 48 m³/Tag, aber normal');
  assert.equal(send({ date: '2026-11-08', time: '10:00', value: 2341 }).error.code, 'PLAUSIBILITY');
});

test('Von Hand im Sheet: mehrere Zeilen mit Uhrzeit zählen, zwei ohne Uhrzeit → Hinweis', () => {
  const { b } = ready();
  putReadings(b.sheet('Ablesungen'), [
    { date: '2026-11-01', value: 2300 },
    { date: '2026-11-02', value: 2301, time: '08:00' },
    { date: '2026-11-02', value: 2302, time: '20:00' },
    { date: '2026-11-04', value: 2304 },
    { date: '2026-11-04', value: 2305 },
  ]);
  const o = b.post({ v: 1, key: b.store.KEY, action: 'overview' }).data.overview;
  assert.equal(o.readingsCount, 4);
  assert.match(o.hints.map(h => h.text).join('\n'), /Zeile 5 und 6: zwei Stände am 04\.11\.2026 ohne unterschiedliche Uhrzeit/);
});

test('modelPairs_: letzter Stand des Tages, mindestens 18 h Abstand, nichts geht verloren', () => {
  const { b } = ready();
  const { readingT_, parseTime_, readingPairs_, modelPairs_ } = b.ctx;
  const mk = list => readingPairs_(list.map(([date, time, value, over], i) => ({
    row: i + 2, date, minutes: parseTime_(time), t: readingT_(date, parseTime_(time)), value, meter: '', exclude: false, ...over,
  }))).pairs;
  const show = ps => plain(ps.map(p => [p.a.value, p.b.value, p.dv, p.b.exclude]));
  const day = mk([['2026-11-01', '20:00', 10], ['2026-11-02', '07:00', 11], ['2026-11-02', '19:00', 13], ['2026-11-03', '22:00', 16],
    ['2026-11-04', '07:00', 17], ['2026-11-05', '08:00', 20]]);
  // 04.11. 07:00 liegt nur 9 h nach dem letzten verwendeten Stand → steckt im nächsten Zeitraum
  assert.deepEqual(show(modelPairs_(day)), [[10, 13, 3, false], [13, 16, 3, false], [16, 20, 4, false]]);
  // Höchstens ein Stand pro Tag: genau die Ablesezeiträume
  const single = mk([['2026-11-01', null, 10], ['2026-11-08', null, 20], ['2026-11-09', '19:00', 22]]);
  assert.deepEqual(show(modelPairs_(single)), show(single));
  // „ausschließen“ an einem Zwischenstand gilt für den ganzen Zeitraum
  const ex = mk([['2026-11-01', '20:00', 10], ['2026-11-02', '07:00', 30, { exclude: true }], ['2026-11-02', '20:00', 31]]);
  assert.deepEqual(show(modelPairs_(ex)), [[10, 31, 21, true]]);
  // Rückläufiger Stand und Zählerwechsel trennen die Kette
  const broken = mk([['2026-11-01', null, 10], ['2026-11-02', null, 12], ['2026-11-03', null, 5], ['2026-11-04', null, 7]]);
  assert.deepEqual(show(modelPairs_(broken)), [[10, 12, 2, false], [5, 7, 2, false]]);
  assert.deepEqual(plain(modelPairs_([])), []);
});

/** a = 0,35, θ = 12,5 °C, Gas fließt nur 6–22 Uhr; ab 01.11.2026 Ablesungen zu den Stunden `hours`. */
function season(hours) {
  const b = loadBackend({ http: dwdHttp({ recentTo: '2026-12-21' }), now: '2026-12-22T21:00:00Z' });
  b.ctx.setup();
  const rows = [];
  let v = 1000;
  let n = 0;
  for (const d of b.ctx.isoRange_('2025-10-26', '2026-12-22')) {
    const use = 0.35 * Math.max(0, 12.5 - seasonalTemp(d));
    for (const h of d >= '2026-11-01' ? hours : n % 7 === 0 ? [19] : []) {
      rows.push({ date: d, time: `${String(h).padStart(2, '0')}:00`, value: Math.round((v + use * Math.min(1, Math.max(0, (h - 6) / 16))) * 1000) / 1000 });
    }
    v += use;
    n++;
  }
  putReadings(b.sheet('Ablesungen'), rows);
  const D = iso => b.ctx.berlinMidnight_(iso);
  b.sheet('Tarife').appendRow([D('2025-01-01'), 14, 15, 'Test']);
  b.sheet('Abschläge').appendRow([D('2026-11-01'), 60, 1]);
  b.sheet('Perioden').appendRow(['Neu', D('2026-11-01'), D('2027-10-31')]);
  return b.post({ v: 1, key: b.store.KEY, action: 'overview' }).data.overview;
}

test('Dreimal täglich ablesen macht Modell und Prognose nicht unsicherer als einmal täglich', () => {
  const one = season([19]);
  const three = season([7, 13, 19]);
  assert.ok(three.readingsCount > one.readingsCount + 90 && three.intervals.length === 100, 'alle zählen, die App bekommt die neuesten 100');
  assert.equal(three.model.n, one.model.n, 'Modell nutzt den letzten Stand des Tages');
  assert.equal(three.model.a, one.model.a);
  assert.equal(three.model.cv, one.model.cv);
  const f = o => o.periods[0].forecast;
  near(f(three).balance.p50, f(one).balance.p50, 1, 'Prognose gleich');
  near(f(three).balance.p90 - f(three).balance.p10, f(one).balance.p90 - f(one).balance.p10, 1, 'Bereich gleich');
  // Tageswerte: jeder Tag zählt genau einmal, die Summe bleibt der abgelesene Verbrauch
  const sum = o => o.insights.days.m3.reduce((s, x) => s + (x || 0), 0);
  assert.ok(three.insights.days.covered.every(c => c <= 1.001));
  near(sum(three), sum(one), 0.05, 'gleicher Gesamtverbrauch');
});
