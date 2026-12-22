// M7: Funde aus dem Code-Review – jeder Test stellt einen früheren Fehler nach.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackend, putReadings } from '../fakes/gas.mjs';
import { dwdHttp, seasonalTemp } from '../fakes/dwd.mjs';

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} ≉ ${b} (±${eps})`);

/** Wohnung mit bekanntem Verbrauch 0,35 m³ je Heizgradtag (θ = 12,5 °C), abgelesen alle 3 Tage in [from, to]. */
function flat({ from = '2025-10-26', to = '2026-12-21', now = '2026-12-22T17:30:00Z', tariff = true } = {}) {
  const b = loadBackend({ now, http: dwdHttp({ recentTo: '2026-12-21' }) });
  b.ctx.setup();
  const rows = [];
  let v = 2000;
  let n = 0;
  for (const d of b.ctx.isoRange_(from, to)) {
    if (n++ % 3 === 0) rows.push({ date: d, value: Math.round(v * 1000) / 1000 });
    v += 0.35 * Math.max(0, 12.5 - seasonalTemp(d));
  }
  putReadings(b.sheet('Ablesungen'), rows);
  if (tariff) b.sheet('Tarife').appendRow([b.ctx.berlinMidnight_('2020-01-01'), 14, 15, 'T']);
  const period = (name, s, e) => b.sheet('Perioden').appendRow([name, b.ctx.berlinMidnight_(s), b.ctx.berlinMidnight_(e)]);
  const overview = () => {
    const r = b.post({ v: 1, key: b.store.KEY, action: 'overview' });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    return r.data.overview;
  };
  return { b, rows, period, overview };
}

test('Normalvergleich zählt nur abgelesene Tage: wer normal heizt, liegt auch im angebrochenen Monat bei normal', () => {
  const { overview } = flat({ to: '2026-12-07' });
  const dec = overview().months.find(m => m.month === '2026-12');
  assert.ok(dec.coverage < 0.4, `angebrochen: ${dec.coverage}`);
  near(dec.kWh / dec.kWhNormal, 1, 0.12, 'Verbrauch / normal'); // früher ≈ 0,2
});

test('Alle Monate seit der ersten Ablesung kommen an (Vorjahres-Heizjahr bleibt vollständig)', () => {
  const months = flat().overview().months.map(m => m.month);
  assert.equal(months[0], '2025-10');
  assert.equal(months.length, 15);
});

test('Zahlendreher im Sheet: einzelner Stand zu niedrig oder zu hoch wird ignoriert und gemeldet', () => {
  for (const wrong of [2130, 23070]) {
    const b = loadBackend({ now: '2026-11-08T19:30:00Z' });
    b.ctx.setup();
    putReadings(b.sheet('Ablesungen'), [{ date: '2026-11-01', value: 2300 }, { date: '2026-11-02', value: wrong }, { date: '2026-11-03', value: 2315 }, { date: '2026-11-04', value: 2320 }]);
    const o = b.post({ v: 1, key: b.store.KEY, action: 'overview' }).data.overview;
    assert.equal(o.intervals.reduce((s, i) => s + i.m3, 0), 20, `Stand ${wrong}`);
    assert.match(o.hints.map(h => h.text).join('\n'), /Zeile 3: Stand .* am 02\.11\.2026 passt nicht zu den Ständen davor und danach/);
  }
});

test('Neu gestarteter Zähler ohne Nummer gilt nicht als Zahlendreher', () => {
  const b = loadBackend({ now: '2026-11-08T19:30:00Z' });
  b.ctx.setup();
  putReadings(b.sheet('Ablesungen'), [{ date: '2026-11-01', value: 2300 }, { date: '2026-11-02', value: 2305 }, { date: '2026-11-03', value: 1 }, { date: '2026-11-04', value: 6 }]);
  const o = b.post({ v: 1, key: b.store.KEY, action: 'overview' }).data.overview;
  assert.equal(o.readingsCount, 4);
  assert.equal(o.intervals.reduce((s, i) => s + i.m3, 0), 10);
});

test('Periode ohne Tarif: als solche gekennzeichnet, keine Prognose mit Kosten 0', () => {
  const { period, overview } = flat({ tariff: false });
  period('A', '2026-11-01', '2027-10-31');
  const [p] = overview().periods;
  assert.equal(p.tariffMissing, true);
  assert.equal(p.forecast, null);
});

test('Heizsaison: gemessen + „kommt noch“ hängt nicht davon ab, wann zuletzt abgelesen wurde', () => {
  const total = to => {
    const s = flat({ to }).overview().insights.season;
    return s.doneKWh + s.remainingKWh;
  };
  const fresh = total('2026-12-21');
  near(total('2026-12-01') / fresh, 1, 0.03, 'Saison gesamt'); // früher fehlten die drei Wochen seit der letzten Ablesung
});

test('„Noch offen“-Balken und Normalwerte der Monate stammen aus demselben Modell', () => {
  const o = flat().overview();
  const nov = o.insights.season.months.find(m => m.month === '2026-11');
  near(nov.kWhNormal, o.months.find(m => m.month === '2026-11').kWhNormal, 1, 'November normal');
});

test('Voller Tab (1000 Zeilen): Speichern geht weiter', () => {
  const b = loadBackend({ now: '2026-11-08T19:30:00Z' });
  b.ctx.setup();
  const start = b.ctx.dayNumber_('2023-06-01');
  putReadings(b.sheet('Ablesungen'), Array.from({ length: 999 }, (_, i) => ({ date: b.ctx.isoFromDayNumber_(start + i), value: 1000 + i })));
  const r = b.post({ v: 1, key: b.store.KEY, action: 'addReading', reading: { date: '2026-11-08', time: '20:00', value: 2600 } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.data.overview.readingsCount, 1000);
  assert.equal(r.data.overview.intervals.length, 100, 'nur die neuesten Zeiträume gehen an die App');
  assert.equal(r.data.overview.intervals[0].to, '2026-11-08');
});

test('Speichern rechnet die Prognose nur einmal', () => {
  const { b, period } = flat();
  period('A', '2026-11-01', '2027-10-31');
  let n = 0;
  const orig = b.ctx.forecastPeriod_;
  b.ctx.forecastPeriod_ = (...a) => { n++; return orig(...a); };
  const send = value => b.post({ v: 1, key: b.store.KEY, action: 'addReading', reading: { date: '2026-12-22', time: '18:00', value, confirmed: true } });
  const last = b.sheet('Ablesungen').rows().at(-1)[2];
  assert.equal(send(last + 8).data.saved, 'new');
  assert.equal(n, 2, 'Langfristig + Saison');
  assert.equal(send(last + 8).data.overview.periods.length, 1, 'auch ein Duplikat bringt die volle Übersicht mit');
});

test('Systemtab: kürzere Tabelle hinterlässt keine alten Zeilen', () => {
  const { b } = flat();
  b.ctx.writeTable_(b.ss, 'Monate', [['2026-01', 1], ['2026-02', 2], ['2026-03', 3]]);
  b.ctx.writeTable_(b.ss, 'Monate', [['2026-04', 4]]);
  assert.deepEqual(JSON.parse(JSON.stringify(b.sheet('Monate').rows().map(r => r.slice(0, 2)).filter(r => r[0] !== ''))), [['2026-04', 4]]);
});

test('Zählerwechsel: neuer Zähler beginnt bei 0, ohne Einstellung zählt der zuletzt abgelesene', () => {
  const b = loadBackend({ now: '2026-11-08T19:30:00Z' });
  b.ctx.setup();
  const send = (date, value) => b.post({ v: 1, key: b.store.KEY, action: 'addReading', reading: { date, time: '20:00', value } });
  putReadings(b.sheet('Ablesungen'), [{ date: '2026-11-01', value: 2300, meter: 'A1' }, { date: '2026-11-04', value: 2310, meter: 'A1' }]);
  assert.equal(send('2026-11-05', 2312).data.saved, 'new');
  assert.equal(b.sheet('Ablesungen').rows().at(-1)[3], 'A1', 'gleiche Nummer wie zuletzt, keine Mischung mit „leer“');
  const set = b.sheet('Einstellungen');
  const row = set.rows().findIndex(r => r[0] === 'Zähler_aktuell') + 2;
  set.getRange(row, 2).setValue('0012');
  const o = b.post({ v: 1, key: b.store.KEY, action: 'overview' }).data.overview;
  assert.equal(o.last, null, 'neuer Zähler: die App darf bei 0 anfangen');
  const r = send('2026-11-06', 0.5);
  assert.equal(r.data.saved, 'new', JSON.stringify(r.error));
  assert.equal(r.data.overview.last.value, 0.5);
  assert.equal(b.sheet('Ablesungen').rows().at(-1)[3], '0012');
});

test('Sheet-Eintrag heute ohne Uhrzeit: Meldung sagt, was zu tun ist', () => {
  const b = loadBackend({ now: '2026-11-08T08:30:00Z' });
  b.ctx.setup();
  putReadings(b.sheet('Ablesungen'), [{ date: '2026-11-08', value: 2310 }]);
  const r = b.post({ v: 1, key: b.store.KEY, action: 'addReading', reading: { date: '2026-11-08', time: '09:15', value: 2309 } });
  assert.equal(r.ok, true, 'kleinerer Wert davor passt');
  const s = b.post({ v: 1, key: b.store.KEY, action: 'addReading', reading: { date: '2026-11-08', time: '09:20', value: 2311 } });
  assert.match(s.error.message, /keine Uhrzeit und gilt für 12:00; bitte im Sheet ergänzen/);
});

test('Einstellung außerhalb des erlaubten Bereichs: Vorgabe gilt, mit Hinweis; 0 % Unsicherheit ist erlaubt', () => {
  const b = loadBackend({ now: '2026-11-08T19:30:00Z' });
  b.ctx.setup();
  const set = b.sheet('Einstellungen');
  const put = (key, v) => set.getRange(set.rows().findIndex(r => r[0] === key) + 2, 2).setValue(v);
  put('Platzhalter_Brennwert_kWh_m3', 113);
  put('Unsicherheit_Umrechnung_Prozent', 0);
  const s = b.ctx.readSettings_(b.ss);
  assert.equal(s.values.Platzhalter_Brennwert_kWh_m3, 11.3);
  assert.equal(s.values.Unsicherheit_Umrechnung_Prozent, 0);
  assert.match(s.hints.map(h => h.text).join(), /Platzhalter_Brennwert_kWh_m3“ ist ungültig \(erlaubt 8–13\)/);
});

test('Wetter: leeres Feld ist keine 0 °C, Stationswechsel mischt nicht, fehlende Historie blockiert die aktuellen Werte nicht', () => {
  const http = dwdHttp();
  const b = loadBackend({ now: '2026-11-08T19:30:00Z', http });
  b.ctx.setup();
  assert.equal(b.ctx.parseDwdKl_('STATIONS_ID;MESS_DATUM;TMK;eor\n5906;20261101;     ;eor\n5906;20261102; 7.5;eor').length, 1);
  assert.equal(b.ctx.readWeather_(b.ss).map['2024-01-15'] !== undefined, true);
  // Andere Station: nur die laufende Datei ist abrufbar
  const recent = Object.keys(http).find(u => u.includes('recent'));
  http[recent.replace('05906', '01234')] = http[recent];
  const set = b.sheet('Einstellungen');
  set.getRange(set.rows().findIndex(r => r[0] === 'DWD_Station') + 2, 2).setValue('01234');
  const report = b.ctx.runDaily_(b.ss);
  assert.match(report.text, /Wetter-Fehler: Keine DWD-Historie für Station 01234/);
  assert.equal(report.fatal, null, 'keine Fehler-Mail, solange aktuelle Werte da sind');
  const w = b.sheet('Wetter').rows().filter(r => r[0] !== '');
  assert.ok(w.length > 300 && w.every(r => r[2] === 'DWD 01234'), `${w.length} Zeilen`);
});
