/**
 * Domain.gs – Fachlogik für Ablesungen (rein, in Node testbar).
 *
 * Eine Ablesung: { row, date: 'JJJJ-MM-TT', minutes: Zahl|null, t, value, meter, exclude }
 * t = gebrochene Tagesnummer (Datum + Uhrzeit; ohne Uhrzeit 12:00).
 */

/** Prüft die Eingabe aus der App auf Form und Typ. Der Zähler kommt aus den Einstellungen. */
function normalizeReadingInput_(input, meter) {
  if (!input || typeof input !== 'object') throw apiError_('BAD_REQUEST', 'Ablesung fehlt');
  if (!isIsoDate_(input.date)) throw apiError_('VALIDATION', 'Ungültiges Datum');
  const minutes = parseTime_(input.time);
  if (typeof minutes === 'number' && isNaN(minutes)) throw apiError_('VALIDATION', 'Ungültige Uhrzeit');
  const value = input.value;
  if (typeof value !== 'number' || !isFinite(value) || value < 0 || value >= 1e7) {
    throw apiError_('VALIDATION', 'Ungültiger Zählerstand');
  }
  return {
    date: input.date,
    minutes: minutes,
    t: readingT_(input.date, minutes),
    value: round_(value, 3), // Zähler zeigt 3 Nachkommastellen
    meter: norm_(meter),
    confirmed: input.confirmed === true,
  };
}

const MAX_PER_DAY = 24; // Ablesungen je Tag und Zähler über die API (Schutz vor Vollschreiben)
const MODEL_GAP_DAYS = 0.75; // Modell und Modell-Plausibilität: Zeiträume von mindestens 18 Stunden

/** Zeitpunkt einer Ablesung für Meldungen. */
function when_(x) {
  return deDate_(x.date) + (x.minutes === null || x.minutes === undefined ? '' : ', ' + formatTime_(x.minutes) + ' Uhr');
}

/**
 * Entscheidet, ob eine neue Ablesung gespeichert wird. Mehrere Stände pro Tag sind erlaubt, wenn sie eine Uhrzeit haben.
 * Gleicher Tag + gleiche Uhrzeit + gleicher Wert = Duplikat (wiederholtes Senden ist damit immer sicher),
 * gleiche Uhrzeit mit anderem Wert = Konflikt.
 * ctx: { today, nowMinutes?, minDate, maxPerDay, expect?(before, r) → {mean, sd} }
 * Rückgabe { status: 'new' | 'duplicate' } oder wirft.
 */
function checkNewReading_(r, readings, ctx) {
  const same = readings.filter(x => x.meter === r.meter).sort((a, b) => a.t - b.t);
  const sameDay = same.filter(x => x.date === r.date);
  const equal = x => Math.abs(x.value - r.value) < 0.0005;
  // Ohne Uhrzeit genügt gleicher Tag + Wert; mit Uhrzeit muss auch die Minute stimmen
  if (sameDay.some(x => equal(x) && (r.minutes === null || x.minutes === r.minutes))) return { status: 'duplicate' };
  if (sameDay.length && r.minutes === null) {
    throw apiError_(
      'CONFLICT',
      'Für den ' + deDate_(r.date) + ' gibt es schon einen Stand (' + deNum_(sameDay[sameDay.length - 1].value, 3) + ' m³). Für einen weiteren bitte die Uhrzeit angeben.',
      { date: r.date, existing: sameDay[sameDay.length - 1].value }
    );
  }
  const sameTime = sameDay.find(x => Math.abs(x.t - r.t) < 1e-6);
  if (sameTime) {
    throw apiError_(
      'CONFLICT',
      'Für den ' + deDate_(r.date) + (sameTime.minutes === null ? ' (ohne Uhrzeit, gilt als 12:00)' : ', ' + formatTime_(sameTime.minutes) + ' Uhr') +
        ' gibt es schon den Stand ' + deNum_(sameTime.value, 3) + ' m³. Korrektur bitte im Sheet.',
      { date: r.date, existing: sameTime.value }
    );
  }

  const lower = ctx.minDate && ctx.minDate > MIN_DATE ? ctx.minDate : MIN_DATE;
  if (r.date < lower) throw apiError_('VALIDATION', 'Datum liegt vor dem ' + deDate_(lower));
  if (r.date > ctx.today) throw apiError_('VALIDATION', 'Datum liegt in der Zukunft');
  // 10 Minuten Spielraum für abweichende Uhren
  if (r.date === ctx.today && r.minutes !== null && ctx.nowMinutes !== undefined && r.minutes > ctx.nowMinutes + 10) {
    throw apiError_('VALIDATION', 'Uhrzeit liegt in der Zukunft');
  }
  if (sameDay.length >= MAX_PER_DAY) throw apiError_('VALIDATION', 'Höchstens ' + MAX_PER_DAY + ' Ablesungen pro Tag');

  const before = same.filter(x => x.t < r.t).pop() || null;
  const after = same.find(x => x.t > r.t) || null;
  if (before && r.value < before.value) {
    throw apiError_('VALIDATION', 'Stand ist kleiner als am ' + when_(before) + ' (' + deNum_(before.value, 3) + ' m³)');
  }
  if (after && r.value > after.value) {
    const noon = after.date === r.date && after.minutes === null ? ' – dieser Eintrag hat keine Uhrzeit und gilt für 12:00; bitte im Sheet ergänzen' : '';
    throw apiError_('VALIDATION', 'Stand ist größer als am ' + when_(after) + ' (' + deNum_(after.value, 3) + ' m³)' + noon);
  }

  if (!r.confirmed && ctx.maxPerDay > 0) {
    // Mindestens ein ganzer Tag: Beim Aufheizen läuft in wenigen Stunden ein Großteil des Tagesverbrauchs durch
    const rate = (dv, dt) => dv / Math.max(dt, 1);
    const checks = [];
    if (before) checks.push({ ref: before, perDay: rate(r.value - before.value, r.t - before.t) });
    if (after) checks.push({ ref: after, perDay: rate(after.value - r.value, after.t - r.t) });
    for (const c of checks) {
      if (c.perDay > ctx.maxPerDay) {
        throw apiError_(
          'PLAUSIBILITY',
          'Das wären ' + deNum_(c.perDay, 1) + ' m³ pro Tag seit dem ' + when_(c.ref) + ' – ungewöhnlich viel. Stimmt der Wert?',
          { perDay: round_(c.perDay, 2), maxPerDay: ctx.maxPerDay, refDate: c.ref.date }
        );
      }
    }
    // Mit Modell: Abweichung vom erwarteten Verbrauch (mind. 2 m³ oder 3 σ) seit dem letzten Stand, der mindestens
    // 18 Stunden zurückliegt – das Modell kennt nur Tagesmittel und kann einzelne Stunden nicht beurteilen
    const ref = same.filter(x => r.t - x.t >= MODEL_GAP_DAYS).pop() || null;
    const e = ref && ctx.expect ? ctx.expect(ref, r) : null;
    const dv = ref ? r.value - ref.value : 0;
    if (e && Math.abs(dv - e.mean) > Math.max(3 * e.sd, 2)) {
      throw apiError_(
        'PLAUSIBILITY',
        'Seit dem ' + when_(ref) + ' wären etwa ' + deNum_(e.mean, 1) + ' m³ zu erwarten, eingegeben sind ' + deNum_(dv, 1) +
          ' m³. Stimmt der Wert?',
        { expected: round_(e.mean, 2), entered: round_(dv, 3), refDate: ref.date }
      );
    }
  }
  return { status: 'new' };
}

/** Sortiert je Zähler nach Zeitpunkt; zwei Stände zum selben Zeitpunkt: die erste Zeile zählt, mit Hinweis. */
function cleanReadings_(readings) {
  const hints = [];
  const sorted = readings.slice().sort((a, b) => (a.meter < b.meter ? -1 : a.meter > b.meter ? 1 : a.t - b.t || a.row - b.row));
  const out = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.meter === r.meter && Math.abs(prev.t - r.t) < 1e-6) {
      hints.push({
        level: 'warn',
        text: 'Ablesungen Zeile ' + prev.row + ' und ' + r.row + ': zwei Stände am ' + deDate_(r.date) +
          (prev.minutes === null || r.minutes === null ? ' ohne unterschiedliche Uhrzeit (leer gilt als 12:00)' : ' um ' + formatTime_(r.minutes) + ' Uhr') +
          ' – nur Zeile ' + prev.row + ' zählt. Bitte die Uhrzeit eintragen.',
      });
      continue;
    }
    out.push(r);
  }
  return { readings: dropOutliers_(out, hints), hints: hints };
}

/**
 * Entfernt einzelne Stände, die nicht zu ihren Nachbarn passen (Zahlendreher im Sheet) – sonst entstünde aus
 * 2300 → 2130 → 2315 ein Scheinverbrauch von 185 statt 15 m³. Fällt der Stand und bleibt unten, ist das kein
 * Ausreißer, sondern ein neu gestarteter Zähler: Den trennt readingPairs_.
 */
function dropOutliers_(readings, hints) {
  const out = [];
  const drop = r =>
    hints.push({ level: 'warn', text: 'Ablesungen Zeile ' + r.row + ': Stand ' + deNum_(r.value, 3) + ' am ' + deDate_(r.date) + ' passt nicht zu den Ständen davor und danach – wird ignoriert. Bitte prüfen.' });
  readings.forEach((r, i) => {
    const prev = out[out.length - 1];
    const next = readings[i + 1];
    if (prev && next && prev.meter === r.meter && next.meter === r.meter && r.value < prev.value) {
      const before = out[out.length - 2];
      if (next.value >= prev.value) return drop(r); // r war zu niedrig
      if (before && before.meter === r.meter && r.value >= before.value) drop(out.pop()); // prev war zu hoch
    }
    out.push(r);
  });
  return out;
}

/**
 * Zeiträume fürs Modell: der letzte Stand jedes Tages, mindestens 18 Stunden nach dem vorigen verwendeten. Das Modell
 * kennt nur Tagesmittel der Temperatur – der Tagesgang (morgens viel, nachts wenig) sähe sonst wie Zufall aus und
 * machte die Prognose unsicherer. Kein Verbrauch geht verloren: Ausgelassene Stände stecken im nächsten Zeitraum.
 * Bei höchstens einer Ablesung pro Tag (≥ 18 h Abstand) sind es genau die Ablesezeiträume.
 */
function modelPairs_(pairs) {
  const out = [];
  for (let i = 0; i < pairs.length; ) {
    // Zusammenhängende Kette (Zählerwechsel und rückläufige Stände trennen)
    let end = i + 1;
    while (end < pairs.length && pairs[end].a === pairs[end - 1].b) end++;
    const nodes = [pairs[i].a].concat(pairs.slice(i, end).map(p => p.b));
    let anchor = -1;
    for (let k = 0; k < nodes.length; k++) {
      if (k + 1 < nodes.length && nodes[k + 1].date === nodes[k].date) continue; // nicht der letzte des Tages
      if (anchor < 0) {
        anchor = k;
        continue;
      }
      if (nodes[k].t - nodes[anchor].t < MODEL_GAP_DAYS) continue;
      const excluded = nodes.slice(anchor + 1, k + 1).some(x => x.exclude === true);
      out.push({ a: nodes[anchor], b: excluded ? Object.assign({}, nodes[k], { exclude: true }) : nodes[k], dv: round_(nodes[k].value - nodes[anchor].value, 3) });
      anchor = k;
    }
    i = end;
  }
  return out;
}

/**
 * Aufeinanderfolgende Ablesungen desselben Zählers als Paare {a, b, dv}. Rückläufige Stände werden gemeldet
 * und übersprungen. Einzige Stelle, die festlegt, was ein gültiger Ablesezeitraum ist.
 */
function readingPairs_(readings) {
  const pairs = [];
  const hints = [];
  for (let i = 1; i < readings.length; i++) {
    const a = readings[i - 1];
    const b = readings[i];
    if (a.meter !== b.meter) continue;
    const dv = round_(b.value - a.value, 3);
    if (dv < 0) {
      hints.push({ level: 'warn', text: 'Ablesungen Zeile ' + b.row + ': Stand am ' + when_(b) + ' ist kleiner als am ' + when_(a) + ' – Zeitraum wird ignoriert.' });
      continue;
    }
    pairs.push({ a: a, b: b, dv: dv });
  }
  return { pairs: pairs, hints: hints };
}

/** Zähler, zu dem neue Ablesungen gehören: laut Einstellung, sonst der zuletzt abgelesene. */
function currentMeter_(settings, readings) {
  return norm_(settings.Zähler_aktuell) || (lastReading_(readings) || { meter: '' }).meter;
}

/** Neueste Ablesung (des Zählers, falls angegeben) oder null. */
function lastReading_(readings, meter) {
  return readings.reduce((last, r) => ((meter === undefined || r.meter === meter) && (!last || r.t > last.t) ? r : last), null);
}

/** Letzte Zeile mit from ≤ iso (Liste nach from sortiert) oder null. */
function validAt_(rows, iso) {
  let hit = null;
  for (const r of rows) if (r.from <= iso) hit = r;
  return hit;
}

/** kWh je m³ an einem Tag: Brennwert × Zustandszahl aus „Umrechnung“, sonst Platzhalter. */
function factorAt_(conversions, iso, placeholder) {
  const c = validAt_(conversions, iso);
  return c ? { factor: c.z * c.hs, source: c.status || 'Tabelle' } : { factor: placeholder.z * placeholder.hs, source: 'Platzhalter' };
}

/** Zeiträume zwischen Ablesungen für die Anzeige (neueste zuerst). */
function buildIntervals_(pairs, conversions, placeholder) {
  return pairs
    .map(p => {
      const days = p.b.t - p.a.t;
      const conv = factorAt_(conversions, p.b.date, placeholder);
      return {
        from: p.a.date,
        to: p.b.date,
        fromTime: p.a.minutes === null ? null : formatTime_(p.a.minutes),
        toTime: p.b.minutes === null ? null : formatTime_(p.b.minutes),
        meter: p.b.meter,
        days: round_(days, 3),
        m3: p.dv,
        m3PerDay: round_(p.dv / days, 4),
        kWh: round_(p.dv * conv.factor, 1),
        kWhPerDay: round_((p.dv * conv.factor) / days, 2),
        conversion: conv.source,
        excluded: p.b.exclude === true,
      };
    })
    .reverse();
}
