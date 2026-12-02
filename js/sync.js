// =====================================================================
// Synchronizacja: outbox → Supabase, Supabase → IndexedDB (pull + Realtime)
//
//  push:     każdy wpis kolejki to upsert TYLKO zmienionych pól (po id).
//            Serwer ustawia updated_at; inne pola rekordu zostają nietknięte.
//  pull:     po starcie / powrocie sieci pobieramy wszystko z updated_at
//            większym niż ostatnio widziane (z zakładką 10 s na spóźnione transakcje).
//  realtime: zmiany drugiego telefonu przychodzą na żywo.
// =====================================================================
import { SYNC_TABLES } from './config.js';
import * as db from './db.js';

const PAGE = 1000;
const OVERLAP_MS = 10_000;

let sb = null;
let hid = null;
let channel = null;
let running = false;
let again = false;
let timer = null;
let pushTimer = null;
let rejectedMsg = null;

export const state = {
  online: navigator.onLine,
  syncing: false,
  pending: 0,
  lastSync: null,
  lastError: null,
};

function publish() {
  window.dispatchEvent(new CustomEvent('chef:sync', { detail: { ...state } }));
}

export async function start(client, householdId) {
  sb = client;
  hid = householdId;
  state.lastSync = await db.meta('last_sync_at');
  state.pending = await db.outboxCount();
  publish();

  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('chef:local-write', schedulePush);
  timer = setInterval(() => document.visibilityState === 'visible' && syncNow(), 30_000);

  // Zmiany zgubione przez dawny błąd (odrzucone przez NOT NULL) — zastosuj ponownie
  const lost = await db.takeRejected((r) => /null value|not-null/i.test(r.error || ''));
  for (const r of lost) await db.save(r.entry.table, r.entry.patch, hid);

  subscribe();
  syncNow();
}

export async function stop() {
  window.removeEventListener('online', onOnline);
  window.removeEventListener('offline', onOffline);
  document.removeEventListener('visibilitychange', onVisible);
  window.removeEventListener('chef:local-write', schedulePush);
  clearInterval(timer);
  clearTimeout(pushTimer);
  if (channel) await sb.removeChannel(channel);
  channel = null;
  sb = null;
  hid = null;
}

function onOnline() {
  state.online = true;
  publish();
  subscribe();
  syncNow();
}
function onOffline() {
  state.online = false;
  publish();
}
function onVisible() {
  if (document.visibilityState === 'visible') syncNow();
}
async function schedulePush() {
  state.pending = await db.outboxCount();
  publish();
  clearTimeout(pushTimer);
  pushTimer = setTimeout(syncNow, 400);
}

// Jedna synchronizacja naraz; jeśli w trakcie przyjdzie kolejne żądanie — powtórz po zakończeniu
export async function syncNow() {
  if (!sb || !hid) return;
  if (!navigator.onLine) {
    state.online = false;
    publish();
    return;
  }
  if (running) {
    again = true;
    return;
  }
  running = true;
  state.syncing = true;
  publish();
  try {
    do {
      again = false;
      rejectedMsg = await push();
      await pull();
    } while (again);
    state.lastError = rejectedMsg ? `Serwer odrzucił zmianę: ${rejectedMsg}` : null;
    state.lastSync = await db.meta('last_sync_at', new Date().toISOString());
  } catch (e) {
    console.warn('[sync]', e);
    state.lastError = e?.message || String(e);
  } finally {
    running = false;
    state.syncing = false;
    state.pending = await db.outboxCount();
    publish();
  }
}

// ---------- push ----------

async function push() {
  const entries = await db.outboxAll();
  let rejected = null;
  for (const entry of entries) {
    const { error } = await sendEntry(entry);
    if (error) {
      // Błąd sieci → przerwij i spróbuj później. Błąd danych (np. walidacja) →
      // odłóż wpis na bok, żeby jeden zły rekord nie blokował całej kolejki.
      if (isNetworkError(error)) throw error;
      console.error('[sync] odrzucony zapis', entry, error);
      await db.meta(`rejected:${entry.key}`, { entry, error: error.message, at: Date.now() });
      rejected = rejected || error.message;
    }
    await db.outboxAck(entry);
  }
  return rejected;
}

// Najpierw zwykła zmiana istniejącego rekordu (tylko zmienione pola).
// Uwaga: upsert samych zmienionych pól NIE działa — baza sprawdza kolumny NOT NULL
// (np. name) już dla „wstawianego” wiersza, więc odrzuca każdą częściową zmianę.
// Jeśli rekordu na serwerze jeszcze nie ma, wysyłamy go w całości.
async function sendEntry(entry) {
  const { id, household_id, ...fields } = entry.patch;
  if (Object.keys(fields).length) {
    const upd = await sb.from(entry.table).update(fields).eq('id', entry.id).select('id');
    if (upd.error) return { error: upd.error };
    if (upd.data?.length) return {};
  }
  const row = await db.get(entry.table, entry.id);
  if (!row) return {};
  const full = Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_') && !['created_at', 'updated_at', 'updated_by'].includes(k)));
  return sb.from(entry.table).upsert(full, { onConflict: 'id' });
}

function isNetworkError(error) {
  const msg = (error?.message || '').toLowerCase();
  return !navigator.onLine || msg.includes('fetch') || msg.includes('network') || msg.includes('timeout') || !error?.code;
}

// ---------- pull ----------

async function pull() {
  for (const table of SYNC_TABLES) {
    const cursorKey = `cursor:${table}`;
    let cursor = await db.meta(cursorKey);
    for (;;) {
      let q = sb.from(table).select('*').eq('household_id', hid).order('updated_at', { ascending: true }).limit(PAGE);
      if (cursor) q = q.gt('updated_at', new Date(new Date(cursor).getTime() - OVERLAP_MS).toISOString());
      const { data, error } = await q;
      if (error) throw error;
      await db.applyServerRows(table, data);
      if (!data.length) break;
      const newest = data[data.length - 1].updated_at;
      if (newest === cursor || data.length < PAGE) {
        cursor = newest;
        break;
      }
      cursor = newest;
    }
    if (cursor) await db.meta(cursorKey, cursor);
  }
}

// ---------- realtime ----------

function subscribe() {
  if (!sb || !hid || channel) return;
  channel = sb.channel(`household:${hid}`);
  for (const table of SYNC_TABLES) {
    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table, filter: `household_id=eq.${hid}` },
      (payload) => {
        if (payload.new && payload.new.id) db.applyServerRows(table, [payload.new]);
      }
    );
  }
  channel.on(
    'postgres_changes',
    { event: 'UPDATE', schema: 'public', table: 'households', filter: `id=eq.${hid}` },
    (payload) => window.dispatchEvent(new CustomEvent('chef:household', { detail: payload.new }))
  );
  channel.subscribe((status) => {
    // Po zerwaniu kanału dociągamy to, co mogło umknąć
    if (status === 'SUBSCRIBED') syncNow();
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
      const c = channel;
      channel = null;
      if (c && sb) sb.removeChannel(c);
      setTimeout(subscribe, 5000);
    }
  });
}
