// =====================================================================
// Lokalna baza (IndexedDB) — źródło prawdy dla interfejsu.
// Interfejs NIGDY nie czeka na sieć: zapis lokalny + wpis w kolejce (outbox).
// =====================================================================
import { SYNC_TABLES } from './config.js';

const DB_NAME = 'chef';
const DB_VERSION = 1;
let dbp = null;

function req(r) {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function done(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });
}

export function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const t of SYNC_TABLES) {
        if (!db.objectStoreNames.contains(t)) db.createObjectStore(t, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

function emit(table) {
  window.dispatchEvent(new CustomEvent('chef:data', { detail: { table } }));
}

// ---------- odczyt ----------

export async function getAll(table, { withDeleted = false } = {}) {
  const db = await open();
  const rows = await req(db.transaction(table).objectStore(table).getAll());
  return withDeleted ? rows : rows.filter((r) => !r.deleted_at);
}

export async function get(table, id) {
  const db = await open();
  return req(db.transaction(table).objectStore(table).get(id));
}

// ---------- zapis lokalny (z interfejsu) ----------

// Tworzy lub zmienia rekord. patch = tylko zmienione pola.
// Nowy rekord: podaj patch bez id → dostanie UUID z telefonu.
export async function save(table, patch, householdId) {
  const db = await open();
  const id = patch.id || crypto.randomUUID();
  const tx = db.transaction([table, 'outbox'], 'readwrite');
  const store = tx.objectStore(table);
  const outbox = tx.objectStore('outbox');

  const current = (await req(store.get(id))) || { id, household_id: householdId };
  const next = { ...current, ...patch, id, household_id: current.household_id || householdId };
  store.put(next);

  const key = `${table}:${id}`;
  const prev = await req(outbox.get(key));
  outbox.put({
    key,
    table,
    id,
    patch: { ...(prev?.patch || {}), ...patch, id, household_id: next.household_id },
    rev: (prev?.rev || 0) + 1,
    created: prev?.created || Date.now(),
  });

  await done(tx);
  emit(table);
  window.dispatchEvent(new CustomEvent('chef:local-write'));
  return next;
}

// Miękkie usunięcie
export function remove(table, id, householdId) {
  return save(table, { id, deleted_at: new Date().toISOString() }, householdId);
}

// ---------- dane z serwera (pull / realtime) ----------

// Wiersz z serwera nadpisuje lokalny, ale niewysłane lokalne zmiany
// (outbox) zostają nałożone na wierzch — nic nie znika użytkownikowi.
export async function applyServerRows(table, rows) {
  if (!rows.length) return;
  const db = await open();
  const tx = db.transaction([table, 'outbox'], 'readwrite');
  const store = tx.objectStore(table);
  const outbox = tx.objectStore('outbox');

  for (const row of rows) {
    const local = await req(store.get(row.id));
    // starsza wersja z serwera niż już mamy (np. spóźnione zdarzenie) → pomiń
    if (local?._server_at && row.updated_at && row.updated_at < local._server_at) continue;
    const pending = await req(outbox.get(`${table}:${row.id}`));
    store.put({ ...row, ...(pending?.patch || {}), _server_at: row.updated_at });
  }
  await done(tx);
  emit(table);
}

// ---------- kolejka ----------

export async function outboxAll() {
  const db = await open();
  const all = await req(db.transaction('outbox').objectStore('outbox').getAll());
  return all.sort((a, b) => a.created - b.created);
}

export async function outboxCount() {
  const db = await open();
  return req(db.transaction('outbox').objectStore('outbox').count());
}

// Usuń wpis tylko jeśli w międzyczasie nie było nowej zmiany tego rekordu
export async function outboxAck(entry) {
  const db = await open();
  const tx = db.transaction('outbox', 'readwrite');
  const store = tx.objectStore('outbox');
  const now = await req(store.get(entry.key));
  if (now && now.rev === entry.rev) store.delete(entry.key);
  await done(tx);
}

// ---------- meta (ustawienia lokalne, znaczniki synchronizacji) ----------

export async function meta(k, v) {
  const db = await open();
  if (v === undefined) {
    const r = await req(db.transaction('meta').objectStore('meta').get(k));
    return r?.v;
  }
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ k, v });
  await done(tx);
  return v;
}

// Odrzucone zapisy (meta 'rejected:*'); zwraca i usuwa te, które spełniają warunek
export async function takeRejected(pred) {
  const db = await open();
  const tx = db.transaction('meta', 'readwrite');
  const store = tx.objectStore('meta');
  const all = await req(store.getAll());
  const out = [];
  for (const m of all) {
    if (m.k.startsWith('rejected:') && pred(m.v)) { out.push(m.v); store.delete(m.k); }
  }
  await done(tx);
  return out;
}

// Wylogowanie / zmiana domu: czyścimy wszystko lokalnie
export async function clearAll() {
  const db = await open();
  const names = [...SYNC_TABLES, 'outbox', 'meta'];
  const tx = db.transaction(names, 'readwrite');
  for (const n of names) tx.objectStore(n).clear();
  await done(tx);
}
