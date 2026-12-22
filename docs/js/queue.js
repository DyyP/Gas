// Offline-Warteschlange: Jede Ablesung wird ZUERST lokal gespeichert und dann gesendet.
// Geht das Senden schief (kein Netz, Serverfehler), bleibt sie liegen und wird später erneut
// gesendet – sicher, weil der Server gleichen Tag + Uhrzeit + Wert nur einmal speichert.
//
// Zustände: pending (wartet) · confirm (Server fragt nach) · rejected (abgelehnt, mit Grund)
import { isRetryable } from './api.js';

export function createQueue({ storage, api, getKey, onChange = () => {} }) {
  let running = null;
  let sending = null; // ID, die gerade unterwegs ist
  const load = () => {
    const q = storage.get('queue', []);
    return Array.isArray(q) ? q : [];
  };
  const save = q => {
    // Speicher voll? Die zwischengespeicherte Übersicht ist entbehrlich, eine Ablesung nicht.
    const ok = storage.set('queue', q) || (storage.remove('overview'), storage.set('queue', q));
    onChange();
    return ok;
  };
  const update = (id, patch) => save(load().map(e => (e.id === id ? { ...e, ...patch } : e)));
  const drop = id => save(load().filter(e => e.id !== id));

  async function run() {
    const result = { sent: [], stoppedBy: null, error: null, overview: null };
    const tried = new Set();
    for (;;) {
      const next = load().find(e => e.state === 'pending' && !tried.has(e.id));
      if (!next) break;
      tried.add(next.id);
      const key = getKey();
      if (!key) {
        result.stoppedBy = 'nokey';
        break;
      }
      sending = next.id;
      onChange();
      try {
        const data = await api.addReading({ date: next.date, time: next.time, value: next.value, confirmed: next.confirmed === true }, key);
        result.sent.push({ id: next.id, saved: data.saved });
        result.overview = data.overview;
        drop(next.id);
      } catch (err) {
        if (isRetryable(err) || err.code === 'AUTH' || err.code === 'NOT_CONFIGURED' || err.code === 'NO_URL') {
          update(next.id, { error: err.message });
          result.stoppedBy = err.code === 'AUTH' ? 'auth' : 'network';
          result.error = err;
          break; // Rest bleibt in der Warteschlange
        }
        // PLAUSIBILITY: Rückfrage · VALIDATION, CONFLICT, BAD_REQUEST: abgelehnt
        update(next.id, { state: err.code === 'PLAUSIBILITY' ? 'confirm' : 'rejected', error: err.message });
      } finally {
        sending = null;
      }
    }
    return result;
  }

  return {
    /** Rückgabe false: Der Browser konnte nicht speichern (voll oder gesperrt) – der Eintrag existiert dann nicht. */
    add: ({ id, date, time, value, confirmed = false }) => save([...load(), { id, date, time, value, confirmed, state: 'pending', error: null }]),
    entries: load,
    pendingCount: () => load().filter(e => e.state === 'pending').length,
    isSending: id => id === sending,
    /** Sendet alle wartenden Einträge nacheinander. Gleichzeitige Aufrufe teilen sich einen Lauf. */
    flush() {
      if (!running) running = run().finally(() => { running = null; onChange(); });
      return running;
    },
    /** Rückfrage bestätigt → erneut senden mit confirmed. */
    confirm: id => update(id, { state: 'pending', confirmed: true, error: null }),
    /** Entfernt einen Eintrag und gibt ihn zurück; null, wenn er fehlt oder gerade gesendet wird. */
    take(id) {
      const e = id !== sending && load().find(x => x.id === id);
      if (e) drop(id);
      return e || null;
    },
  };
}
