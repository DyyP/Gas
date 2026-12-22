// Gaszähler – App-Steuerung.
import { API_URL } from '../config.js';
import { APP_VERSION } from './version.js';
import { createStorage } from './storage.js';
import { createApi, NetworkError } from './api.js';
import { createQueue } from './queue.js';
import { checkReading, latestKnown, knownDates } from './plausi.js';
import { parseReading, localIsoDate, localTime, readingT, formatDate } from './format.js';
import { renderMeter, renderWeeks, renderIntervals, renderHints, renderQueue, renderPeriods, renderMonths, renderModel } from './render.js';
import { renderAnalyse } from './diagramme.js'; // nicht „analyse.js“ – den Namen sperren Werbeblocker (EasyPrivacy)

const $ = id => document.getElementById(id);
const dom = Object.fromEntries(
  [
    'netBadge', 'updateBanner', 'reloadBtn', 'setupNotice', 'keyForm', 'keyInput', 'keyMsg', 'readingForm', 'date', 'time', 'timeHint', 'value',
    'saveBtn', 'msg', 'queueCard', 'queueTitle', 'flushBtn', 'queueList', 'lastText', 'lastSub', 'dataAge', 'intervalRows',
    'intervalEmpty', 'hintsCard', 'hintsList', 'keyState', 'serverState', 'testBtn', 'changeKeyBtn', 'testMsg', 'appVersion',
    'confirmDialog', 'confirmText', 'confirmOk', 'confirmCancel', 'periodList', 'periodEmpty', 'monthRows', 'monthEmpty',
    'weatherState', 'ratingText', 'modelFacts', 'meterLabel', 'odo', 'meterTiles', 'analyseEmpty', 'aMonths', 'aDayCost', 'weeksCard', 'weeksBars', 'weeksSum', 'weeksUnit',
    'aCalendar', 'aSeason',
  ].map(id => [id, $(id)])
);

const storage = createStorage();
const api = createApi({ url: API_URL });
const getKey = () => storage.get('key', '');
const queue = createQueue({ storage, api, getKey, onChange: () => renderAll() });
let overview = storage.get('overview', null);
let view = 'erfassen';
let offline = false;
let lastSync = 0;

const today = () => localIsoDate();
const MIN_SCHEMA = 5; // Server-Schema, das diese App-Version mindestens braucht
const CURRENT_SCHEMA = 7; // darunter läuft die App, aber mit altem Rechenstand → Hinweis auf das Update
const AUTH_TEXT = 'Der Schlüssel ist falsch oder wurde geändert.';

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'ungültige URL in config.js';
  }
}

function setMsg(node, text, kind = '') {
  node.textContent = text;
  node.className = `msg ${kind}`.trim();
}

function setOverview(o) {
  overview = o;
  storage.set('overview', o);
}

function setOffline(value) {
  offline = value;
  dom.netBadge.hidden = !(value || navigator.onLine === false);
}

/** Datum und Uhrzeit: stehen auf „heute, jetzt“, solange du sie nicht selbst änderst (auch über Mitternacht hinweg). */
function updateWhen() {
  const t = today();
  dom.date.max = t;
  const min = overview && overview.settings && overview.settings.minDate;
  if (min && min > '2000-01-01') dom.date.min = min;
  // Nie während der Eingabe; ein selbst gewähltes Datum in der Zukunft bleibt stehen und wird beim Speichern gemeldet
  if (document.activeElement !== dom.date && (!dom.date.value || dom.date.dataset.auto !== '0')) {
    dom.date.value = t;
    dom.date.dataset.auto = '1';
  }
  // Uhrzeit: heute läuft „jetzt“ mit, bis du sie änderst; bei Nachträgen leer (freiwillig). Nie während der Eingabe ändern.
  const isToday = dom.date.value === t;
  if (dom.time.dataset.auto !== '0' && document.activeElement !== dom.time) dom.time.value = isToday ? localTime() : '';
  const known = !isToday && knownDates(overview, queue.entries()).has(dom.date.value);
  dom.timeHint.hidden = isToday;
  dom.timeHint.textContent = known
    ? 'An diesem Tag gibt es schon einen Stand – für einen weiteren bitte die Uhrzeit angeben.'
    : 'Uhrzeit freiwillig – ohne Angabe gilt 12:00 Uhr.';
}

/** Neuester noch nicht gesendeter Stand, mit Kennzeichen, ob er neuer als der Server-Stand ist. */
function newestPending(entries) {
  const best = latestKnown(null, entries);
  if (!best) return null;
  const last = overview && overview.last;
  return { ...best, newer: !last || readingT(best.date, best.time) > readingT(last.date, last.time) };
}

const OLD_TEXT = 'Das Skript im Sheet ist noch auf einem älteren Stand. Bitte das Update aus dem README durchführen (Code ersetzen, setup ausführen, neue Version bereitstellen).';

/** Zeichnet die sichtbare Ansicht (die anderen beim Wechsel). */
function renderAll() {
  // Server-Skript älter als die App (Update im Sheet vergessen oder keine neue Version bereitgestellt)?
  const schema = overview ? overview.schema || 0 : CURRENT_SCHEMA;
  const o = schema < MIN_SCHEMA ? null : overview; // zu alt für Prognose, Analyse und Rückblick
  updateWhen();
  RENDER[view](o, schema);
}

const RENDER = {
  erfassen(o) {
    const entries = queue.entries();
    renderQueue(dom, entries, {
      isSending: queue.isSending,
      confirm: id => {
        queue.confirm(id);
        send();
      },
      edit,
      dismiss: queue.take,
    });
    renderMeter(dom, overview, newestPending(entries), today());
    renderWeeks(dom, o, storage.get('weeksUnit', 'm3'), () => {
      storage.set('weeksUnit', storage.get('weeksUnit', 'm3') === 'kWh' ? 'm3' : 'kWh');
      renderAll();
    });
  },
  prognose(o, schema) {
    const hints = overview ? overview.hints.slice() : [];
    if (schema < CURRENT_SCHEMA) hints.unshift({ level: 'warn', text: OLD_TEXT });
    renderHints(dom.hintsCard, dom.hintsList, hints);
    const level = (o && o.insights && o.insights.level) || null;
    renderModel(dom.ratingText, dom.modelFacts, o && o.model, o && o.rating, level);
    renderPeriods(dom.periodList, dom.periodEmpty, (o && o.periods) || [], {
      mode: storage.get('forecastMode', 'long'),
      level,
      onMode: m => {
        storage.set('forecastMode', m);
        renderAll();
      },
    });
    dom.periodEmpty.textContent = schema < MIN_SCHEMA ? OLD_TEXT : 'Noch keine Periode – im Sheet im Tab „Perioden“ anlegen.';
  },
  analyse(o, schema) {
    renderAnalyse(dom, o);
    dom.analyseEmpty.textContent = schema < MIN_SCHEMA ? OLD_TEXT : 'Für die Analyse braucht es Wetterdaten und mindestens drei Ablesezeiträume.';
    renderMonths(dom.monthRows, dom.monthEmpty, (o && o.months) || []);
    renderIntervals(dom.intervalRows, dom.intervalEmpty, (o && o.intervals) || []);
  },
  einstellungen() {
    const w = overview && overview.weather;
    dom.weatherState.textContent = w && w.last ? `DWD-Station ${w.station}, Werte bis ${formatDate(w.last)} – Quelle: Deutscher Wetterdienst` : 'noch keine Daten';
    const key = getKey();
    dom.keyState.textContent = key ? `gespeichert (…${key.slice(-4)})` : 'fehlt';
    dom.serverState.textContent = API_URL ? `${hostOf(API_URL)}${offline ? ' – nicht erreichbar' : ''}` : 'noch nicht eingetragen';
  },
};

function showKeyForm(message) {
  dom.keyForm.hidden = false;
  setMsg(dom.keyMsg, message || '', 'error');
  if (location.hash && location.hash !== '#erfassen') location.hash = '#erfassen';
}

/** Nach jeder Anfrage: Verbindungsanzeige, Schlüssel-Abfrage, neu zeichnen. */
function settle(err) {
  if (err && err.code === 'AUTH') showKeyForm(AUTH_TEXT);
  setOffline(err instanceof NetworkError);
  renderAll();
}

let writes = 0; // zählt Schreibantworten: Eine vorher gestartete Übersicht kennt die neue Ablesung nicht

/** Wartende Ablesungen senden – auch während die Übersicht noch lädt. Der Server schickt die neue gleich mit. */
async function send() {
  const res = await queue.flush();
  if (res.overview) {
    writes++;
    setOverview(res.overview);
  }
  settle(res.error);
  return res;
}

let loading = null; // { key, promise } der laufenden Anfrage

/** Übersicht laden; gleichzeitige Aufrufe mit demselben Schlüssel teilen sich eine Anfrage. Ergebnis: Fehler oder null. */
function load(key = getKey()) {
  if (loading && loading.key === key) return loading.promise;
  const before = writes;
  const mine = { key };
  mine.promise = api.overview(key).then(
    data => {
      if (loading === mine && writes === before) setOverview(data.overview);
      return null;
    },
    err => err
  ).then(err => {
    if (loading === mine) {
      loading = null;
      settle(err);
    }
    return err;
  });
  loading = mine;
  return mine.promise;
}

/** Beim Öffnen, Zurückkehren und bei neuer Verbindung: Wartendes senden, sonst frische Daten holen. */
async function sync() {
  if (!API_URL || !getKey()) return renderAll();
  lastSync = Date.now();
  if (queue.pendingCount()) {
    const res = await send();
    if (res.overview || res.error) return res.error;
  }
  return load();
}

function askConfirm(text) {
  return new Promise(resolve => {
    dom.confirmText.textContent = text;
    const done = answer => {
      dom.confirmOk.onclick = dom.confirmCancel.onclick = dom.confirmDialog.oncancel = null;
      if (dom.confirmDialog.open) dom.confirmDialog.close();
      resolve(answer);
    };
    dom.confirmOk.onclick = () => done(true);
    dom.confirmCancel.onclick = () => done(false);
    dom.confirmDialog.oncancel = e => {
      e.preventDefault();
      done(false);
    };
    dom.confirmDialog.showModal();
  });
}

/** Holt einen Eintrag aus der Warteschlange zurück ins Formular. */
function edit(id) {
  const e = queue.take(id);
  if (!e) return;
  dom.date.value = e.date;
  dom.time.value = e.time || '';
  dom.value.value = String(e.value).replace('.', ',');
  dom.date.dataset.auto = '0';
  dom.time.dataset.auto = e.time ? '0' : '1';
  updateWhen();
  dom.value.focus();
}

/** Meldung nach dem Senden für genau diese Ablesung. */
async function reportOutcome(id, res) {
  const sent = res.sent.find(s => s.id === id);
  if (sent) return setMsg(dom.msg, sent.saved === 'duplicate' ? 'War schon gespeichert ✓' : 'Gespeichert ✓', 'ok');
  const entry = queue.entries().find(e => e.id === id);
  if (!entry) return setMsg(dom.msg, '');
  // Zurück ins Formular – außer du tippst dort schon den nächsten Wert (dann bleibt der Eintrag in der Liste)
  const back = () => !dom.value.value && edit(id);
  if (entry.state === 'rejected') {
    back();
    return setMsg(dom.msg, `Nicht gespeichert: ${entry.error}`, 'error');
  }
  if (entry.state === 'confirm') {
    if (await askConfirm(entry.error)) {
      queue.confirm(id);
      setMsg(dom.msg, 'Wird gesendet …');
      return reportOutcome(id, await send());
    }
    back();
    return setMsg(dom.msg, 'Nicht gespeichert – bitte den Wert prüfen.', 'warn');
  }
  if (res.stoppedBy === 'nokey') return setMsg(dom.msg, 'Lokal gespeichert – zum Senden fehlt noch der Schlüssel.', 'warn');
  if (!res.error || res.error instanceof NetworkError) return setMsg(dom.msg, 'Offline gespeichert – wird automatisch nachgesendet.', 'warn');
  return setMsg(dom.msg, `Auf dem Gerät gespeichert, aber noch nicht im Sheet: ${res.error.message}`, 'warn');
}

dom.readingForm.addEventListener('submit', async e => {
  e.preventDefault();
  const date = dom.date.value;
  const value = parseReading(dom.value.value);
  if (dom.time.validity.badInput) return setMsg(dom.msg, 'Bitte eine gültige Uhrzeit eingeben.', 'error');
  const manualTime = dom.time.dataset.auto === '0' ? dom.time.value : '';
  const reading = { id: crypto.randomUUID(), date, time: manualTime || (date === today() ? localTime() : null), value };
  const settings = (overview && overview.settings) || {};
  const check = checkReading(reading, {
    today: today(),
    now: localTime(),
    known: knownDates(overview, queue.entries()),
    minDate: settings.minDate,
    maxPerDay: typeof settings.maxPerDay === 'number' ? settings.maxPerDay : 20,
    latest: latestKnown(overview && overview.last, queue.entries()),
  });
  if (check.error) return setMsg(dom.msg, check.error, 'error');
  if (check.warn) {
    if (!(await askConfirm(check.warn))) return dom.value.focus();
    reading.confirmed = true;
  }
  if (!queue.add(reading)) { // zuerst lokal – geht nicht verloren
    return setMsg(dom.msg, 'Nicht gespeichert: Der Browser-Speicher ist voll oder gesperrt. Bitte den Wert notieren.', 'error');
  }
  dom.date.dataset.auto = dom.time.dataset.auto = '1';
  dom.value.value = '';
  updateWhen();
  dom.saveBtn.disabled = true;
  setMsg(dom.msg, 'Wird gesendet …');
  try {
    await reportOutcome(reading.id, await send());
  } finally {
    dom.saveBtn.disabled = false;
  }
});

dom.date.addEventListener('input', () => {
  dom.date.dataset.auto = dom.date.value === today() && dom.time.dataset.auto !== '0' ? '1' : '0';
  updateWhen();
});
// Selbst gewählte Uhrzeit gehört zum angezeigten Datum – dann springt auch das Datum um Mitternacht nicht weiter
dom.time.addEventListener('input', () => {
  dom.time.dataset.auto = dom.time.value ? '0' : '1';
  dom.date.dataset.auto = dom.date.value === today() && !dom.time.value ? '1' : '0';
});
dom.time.addEventListener('blur', updateWhen);
dom.date.addEventListener('blur', updateWhen);

dom.keyForm.addEventListener('submit', async e => {
  e.preventDefault();
  const key = dom.keyInput.value.trim();
  if (!key) return setMsg(dom.keyMsg, 'Bitte den Schlüssel eingeben.', 'error');
  setMsg(dom.keyMsg, 'Wird geprüft …');
  const err = await load(key); // genau dieser Schlüssel; ein falscher ersetzt den bisherigen nicht
  if (err && err.code === 'AUTH') return;
  storage.set('key', key);
  dom.keyInput.value = '';
  dom.keyForm.hidden = true;
  if (err) return setMsg(dom.msg, `Schlüssel gespeichert, aber noch nicht geprüft: ${err.message}`, 'warn');
  setMsg(dom.msg, 'Verbunden ✓', 'ok');
  if (queue.pendingCount()) send();
});

dom.flushBtn.addEventListener('click', () => send());
dom.changeKeyBtn.addEventListener('click', () => showKeyForm(''));
dom.reloadBtn.addEventListener('click', () => location.reload());

dom.testBtn.addEventListener('click', async () => {
  if (!API_URL) return setMsg(dom.testMsg, 'Keine API-URL eingetragen (docs/config.js).', 'error');
  if (!getKey()) return setMsg(dom.testMsg, 'Kein Schlüssel gespeichert.', 'error');
  setMsg(dom.testMsg, 'Teste …');
  const err = await sync();
  if (!err) return setMsg(dom.testMsg, `Verbindung ok – ${overview.readingsCount} Ablesung(en) im Sheet.`, 'ok');
  if (navigator.onLine === false) return setMsg(dom.testMsg, 'Kein Internet.', 'error');
  const check = err instanceof NetworkError ? '. Prüfe: Web-App-URL in config.js, Bereitstellung mit Zugriff „Jeder“, Internetverbindung.' : '';
  setMsg(dom.testMsg, err.message + check, 'error');
});

// Ansichten über den Hash (#erfassen, #prognose, #analyse, #einstellungen); alte Lesezeichen #auswertung → Prognose
function route() {
  const hash = location.hash.slice(1) === 'auswertung' ? 'prognose' : location.hash.slice(1);
  view = hash in RENDER ? hash : 'erfassen';
  for (const v of Object.keys(RENDER)) {
    $(`view-${v}`).hidden = v !== view;
    const tab = $(`tab-${v}`);
    if (v === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  renderAll();
}
window.addEventListener('hashchange', () => {
  route();
  window.scrollTo(0, 0);
});

// Live-Zähler und Uhrzeit im Formular: alle 10 s weiterlaufen, solange die App sichtbar ist
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  updateWhen();
  if (view === 'erfassen' && !dom.odo.hidden) renderMeter(dom, overview, newestPending(queue.entries()), today());
}, 10000);

// Wieder sichtbar (iOS friert Home-Bildschirm-Apps oft nur ein): Datum aktualisieren, Daten holen, nach Updates sehen.
function onResume() {
  renderAll();
  if (Date.now() - lastSync > 20000) sync();
  if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') onResume();
});
window.addEventListener('pageshow', e => {
  if (e.persisted) onResume();
});
window.addEventListener('online', () => {
  setOffline(false);
  sync();
});
window.addEventListener('offline', () => setOffline(true));

// Service Worker: App-Hülle offline verfügbar
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch(() => {});
  // Neue Version installiert: sofort neu laden, außer du tippst gerade etwas ein (dann Hinweis mit Knopf)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if (!dom.value.value && !dom.keyInput.value && !dom.confirmDialog.open) location.reload();
    else dom.updateBanner.hidden = false;
  });
}

// Start
dom.appVersion.textContent = APP_VERSION;
if (!API_URL) {
  dom.setupNotice.hidden = false;
  dom.setupNotice.textContent =
    'Die App ist noch nicht mit dem Server verbunden: In docs/config.js die Web-App-URL (…/exec) eintragen – siehe README, Schritt „Einrichtung“. Ablesungen werden bis dahin lokal gespeichert.';
}
setOffline(false);
route();
if (API_URL && !getKey()) showKeyForm('');
else sync();
window.gasStarted = true; // für js/guard.js: App läuft
if ($('guardMsg')) $('guardMsg').remove();
