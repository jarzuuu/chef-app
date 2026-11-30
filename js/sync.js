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
      await push();
      await pull();
    } while (again);
    state.lastError = null;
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
  for (const entry of entries) {
    const { error } = await sb.from(entry.table).upsert(entry.patch, { onConflict: 'id' });
    if (error) {
      // Błąd sieci → przerwij i spróbuj później. Błąd danych (np. walidacja) →
      // odłóż wpis na bok, żeby jeden zły rekord nie blokował całej kolejki.
      if (isNetworkError(error)) throw error;
      console.error('[sync] odrzucony zapis', entry, error);
      await db.meta(`rejected:${entry.key}`, { entry, error: error.message, at: Date.now() });
    }
    await db.outboxAck(entry);
  }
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
