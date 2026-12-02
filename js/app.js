// =====================================================================
// CHEF — start aplikacji, logowanie, dom, nawigacja
// =====================================================================
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

// Wersja aplikacji (config.js zostaje nietknięty przy aktualizacjach)
const APP_VERSION = '0.7.0';
import * as db from './db.js';
import * as sync from './sync.js';
import { h, icon, chefHat, toast, fmtAgo, errText } from './ui.js';
import { screens } from './screens.js';

const root = document.getElementById('app');

export const app = {
  sb: null,
  user: null,          // { id, email }
  hid: null,           // household_id
  household: null,     // wiersz households (cache)
  members: [],
  tab: null,
};

const TABS = [
  { id: 'tydzien',   label: 'Tydzień',   icon: 'week',   color: 'blue' },
  { id: 'przepisy',  label: 'Przepisy',  icon: 'book',   color: 'pink' },
  { id: 'lista',     label: 'Lista',     icon: 'list',   color: 'green', main: true },
  { id: 'spizarnia', label: 'Spiżarnia', icon: 'pantry', color: 'yellow' },
  { id: 'dom',       label: 'Dom',       icon: 'home',   color: 'lilac' },
];

// ---------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------

const configured = !SUPABASE_URL.includes('TWOJ-PROJEKT') && !SUPABASE_KEY.startsWith('WKLEJ');

if (!configured) {
  renderMessage('Brak konfiguracji', 'Uzupełnij SUPABASE_URL i SUPABASE_KEY w pliku js/config.js, a potem odśwież stronę.');
} else if (!window.supabase) {
  renderMessage('Brak połączenia', 'Pierwsze uruchomienie aplikacji wymaga internetu. Połącz się i odśwież stronę.');
} else {
  app.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  app.sb.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') renderNewPassword();
    if (event === 'SIGNED_OUT') onSignedOut();
  });
  boot();
}

registerServiceWorker();

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

async function boot() {
  renderLoading();
  let session = null;
  try {
    ({ data: { session } } = await withTimeout(app.sb.auth.getSession(), 5000));
  } catch (e) {
    console.warn('getSession', e);
  }

  const cachedUser = await db.meta('user');
  const cachedHid = await db.meta('household_id');

  if (!session) {
    // Offline w sklepie, sesja nie dała się odświeżyć — pracujemy na danych lokalnych
    if (!navigator.onLine && cachedUser && cachedHid) {
      app.user = cachedUser;
      return enterApp(cachedHid);
    }
    return renderLogin();
  }

  app.user = { id: session.user.id, email: session.user.email };
  if (cachedUser && cachedUser.id !== app.user.id) await db.clearAll();
  await db.meta('user', app.user);

  let hid = cachedHid;
  if (navigator.onLine) {
    const { data, error } = await app.sb.from('household_members').select('household_id').eq('user_id', app.user.id).maybeSingle();
    if (!error) {
      if (hid && data?.household_id !== hid) await db.clearAll();
      hid = data?.household_id || null;
      await db.meta('user', app.user);
    }
  }
  if (!hid) return renderHouseholdSetup();
  enterApp(hid);
}

async function enterApp(hid) {
  app.hid = hid;
  await db.meta('household_id', hid);
  app.household = (await db.meta('household')) || null;
  app.members = (await db.meta('members')) || [];
  await refreshHousehold();
  renderShell();
  sync.start(app.sb, hid);
}

export async function refreshHousehold() {
  if (!navigator.onLine || !app.sb) return;
  const [hh, mm] = await Promise.all([
    app.sb.from('households').select('*').eq('id', app.hid).maybeSingle(),
    app.sb.from('household_members').select('user_id, role, display_name, joined_at').eq('household_id', app.hid).order('joined_at'),
  ]);
  if (hh.data) app.household = await db.meta('household', hh.data);
  if (mm.data) app.members = await db.meta('members', mm.data);
}

window.addEventListener('chef:household', async (e) => {
  app.household = await db.meta('household', { ...app.household, ...e.detail });
  updateHeader();
  if (app.tab === 'dom') renderTab();
});

async function onSignedOut() {
  await sync.stop();
  await db.clearAll();
  Object.assign(app, { user: null, hid: null, household: null, members: [] });
  renderLogin();
}

export async function signOut() {
  if (!confirm('Wylogować? Niewysłane zmiany z tego telefonu zostaną utracone.')) return;
  await app.sb.auth.signOut({ scope: 'local' });
  onSignedOut();
}

// ---------------------------------------------------------------------
// Ekrany startowe
// ---------------------------------------------------------------------

function brand(sub) {
  return h('div.brand', chefHat(56), h('h1', 'Chef'), sub ? h('p.muted', sub) : null);
}

function renderMessage(title, text) {
  root.replaceChildren(h('main.center', h('div.card.narrow', brand(), h('h2', title), h('p', text))));
}

function renderLoading() {
  root.replaceChildren(h('main.center', h('div.brand.pulse', chefHat(56), h('h1', 'Chef'))));
}

function field(label, input) {
  return h('label.field', h('span', label), input);
}

function renderLogin(mode = 'login') {
  const email = h('input', { type: 'email', autocomplete: 'email', required: true, placeholder: 'ty@przyklad.pl' });
  const pass = h('input', {
    type: 'password', required: true, minLength: 6,
    autocomplete: mode === 'login' ? 'current-password' : 'new-password',
  });
  const msg = h('p.msg');
  const btn = h('button.btn.primary', { type: 'submit' }, mode === 'login' ? 'Zaloguj się' : 'Załóż konto');

  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      msg.textContent = '';
      try {
        if (mode === 'login') {
          const { error } = await app.sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
          if (error) throw error;
          boot();
        } else {
          const { data, error } = await app.sb.auth.signUp({
            email: email.value.trim(),
            password: pass.value,
            options: { emailRedirectTo: appUrl() },
          });
          if (error) throw error;
          if (data.session) return boot();
          msg.className = 'msg ok';
          msg.textContent = 'Konto utworzone. Kliknij link w mailu (sprawdź też spam), potem wróć tutaj i zaloguj się.';
        }
      } catch (err) {
        msg.className = 'msg err';
        msg.textContent = errText(err);
      } finally {
        btn.disabled = false;
      }
    },
  },
    field('E-mail', email),
    field('Hasło', pass),
    btn,
    msg,
  );

  const forgot = mode === 'login'
    ? h('button.link', {
        type: 'button',
        onclick: async () => {
          if (!email.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Wpisz najpierw swój e-mail.'; return; }
          const { error } = await app.sb.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: appUrl() });
          msg.className = error ? 'msg err' : 'msg ok';
          msg.textContent = error ? errText(error) : 'Wysłaliśmy link do zmiany hasła. Otwórz go w przeglądarce.';
        },
      }, 'Nie pamiętam hasła')
    : null;

  root.replaceChildren(h('main.center',
    h('div.card.narrow',
      brand('Przepisy, tydzień i wspólna lista zakupów'),
      h('div.seg',
        h('button', { type: 'button', class: mode === 'login' ? 'on' : '', onclick: () => renderLogin('login') }, 'Logowanie'),
        h('button', { type: 'button', class: mode === 'signup' ? 'on' : '', onclick: () => renderLogin('signup') }, 'Nowe konto'),
      ),
      form,
      forgot,
    ),
  ));
}

function renderNewPassword() {
  const pass = h('input', { type: 'password', required: true, minLength: 6, autocomplete: 'new-password' });
  const msg = h('p.msg');
  root.replaceChildren(h('main.center', h('div.card.narrow', brand(), h('h2', 'Nowe hasło'),
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const { error } = await app.sb.auth.updateUser({ password: pass.value });
        if (error) { msg.className = 'msg err'; msg.textContent = errText(error); return; }
        toast('Hasło zmienione');
        history.replaceState(null, '', location.pathname);
        boot();
      },
    }, field('Nowe hasło (min. 6 znaków)', pass), h('button.btn.primary', { type: 'submit' }, 'Zapisz hasło'), msg),
  )));
}

export function stepper(value, min, max, onChange) {
  const out = h('output', String(value));
  const set = (v) => {
    value = Math.min(max, Math.max(min, v));
    out.textContent = String(value);
    onChange(value);
  };
  return h('div.stepper',
    h('button', { type: 'button', 'aria-label': 'mniej', onclick: () => set(value - 1) }, '−'),
    out,
    h('button', { type: 'button', 'aria-label': 'więcej', onclick: () => set(value + 1) }, '+'),
  );
}

function renderHouseholdSetup() {
  let adults = 2, kids = 0;
  const name = h('input', { required: true, maxLength: 60, placeholder: 'np. Dom Kowalskich' });
  const myName = h('input', { maxLength: 40, placeholder: 'np. Ania' });
  const msg1 = h('p.msg');

  const createForm = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!navigator.onLine) { msg1.className = 'msg err'; msg1.textContent = 'Do założenia domu potrzebny jest internet.'; return; }
      e.submitter.disabled = true;
      const { data, error } = await app.sb.rpc('create_household', {
        p_name: name.value.trim(), p_adults: adults, p_kids: kids, p_display_name: myName.value.trim() || null,
      });
      e.submitter.disabled = false;
      if (error) { msg1.className = 'msg err'; msg1.textContent = errText(error); return; }
      enterApp(data);
    },
  },
    field('Nazwa domu', name),
    h('div.row2',
      h('div.field', h('span', 'Dorośli'), stepper(adults, 1, 12, (v) => (adults = v))),
      h('div.field', h('span', 'Dzieci'), stepper(kids, 0, 12, (v) => (kids = v))),
    ),
    field('Twoje imię', myName),
    h('button.btn.primary', { type: 'submit' }, 'Załóż dom'),
    msg1,
  );

  const code = h('input', { required: true, maxLength: 12, placeholder: 'np. 4F9A1C2B7D', autocapitalize: 'characters', autocomplete: 'off', class: 'code-input' });
  const myName2 = h('input', { maxLength: 40, placeholder: 'np. Tomek' });
  const msg2 = h('p.msg');
  const joinForm = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!navigator.onLine) { msg2.className = 'msg err'; msg2.textContent = 'Do dołączenia potrzebny jest internet.'; return; }
      e.submitter.disabled = true;
      const { data, error } = await app.sb.rpc('join_household', { p_code: code.value, p_display_name: myName2.value.trim() || null });
      e.submitter.disabled = false;
      if (error) { msg2.className = 'msg err'; msg2.textContent = errText(error); return; }
      enterApp(data);
    },
  },
    field('Kod zaproszenia', code),
    field('Twoje imię', myName2),
    h('button.btn', { type: 'submit' }, 'Dołącz'),
    msg2,
  );

  root.replaceChildren(h('main.center.setup',
    brand('Witaj! Ustawmy Twój dom.'),
    h('div.card.narrow.tab-blue', h('h2', 'Nowy dom'), h('p.muted', 'Skład domu pomaga liczyć porcje i podpowiadać grafik.'), createForm),
    h('div.card.narrow.tab-pink', h('h2', 'Mam kod zaproszenia'), h('p.muted', 'Kod znajdziesz u domownika w zakładce Dom.'), joinForm),
    h('button.link', { onclick: signOut }, `Wyloguj (${app.user?.email || ''})`),
  ));
}

// ---------------------------------------------------------------------
// Główny widok: nagłówek + treść + zakładki-przekładki
// ---------------------------------------------------------------------

let headerEl, mainEl, barEl, syncEl;

function renderShell() {
  syncEl = h('button.sync', { 'aria-label': 'Stan synchronizacji', onclick: () => sync.syncNow() });
  headerEl = h('header.top',
    h('button.logo', { onclick: () => go('dom'), 'aria-label': 'Dom' }, chefHat(30), h('span', 'Chef')),
    h('span.hh-name'),
    syncEl,
  );
  mainEl = h('main.page', { id: 'page' });
  barEl = h('nav.tabs', { 'aria-label': 'Zakładki' },
    TABS.map((t) => h(`button.tab.tab-${t.color}${t.main ? '.main' : ''}`, {
      'data-tab': t.id,
      onclick: () => go(t.id),
    }, icon(t.icon, t.main ? 26 : 22), h('span', t.label))),
  );
  root.replaceChildren(headerEl, mainEl, barEl);
  updateHeader();
  updateSync(sync.state);

  const fromHash = location.hash.replace('#/', '');
  let saved = null;
  try { saved = localStorage.getItem('chef.tab'); } catch {}
  go(TABS.some((t) => t.id === fromHash) ? fromHash : saved || 'lista', true);
}

function updateHeader() {
  const el = headerEl?.querySelector('.hh-name');
  if (el) el.textContent = app.household?.name || '';
}

function updateSync(s) {
  if (!syncEl) return;
  const off = !s.online;
  syncEl.className = 'sync' + (off ? ' off' : s.syncing ? ' busy' : s.lastError ? ' err' : s.pending ? ' wait' : ' ok');
  syncEl.replaceChildren(...[icon(off ? 'cloudOff' : 'cloud', 20), s.pending ? h('b', String(s.pending)) : null].filter(Boolean));
  syncEl.title = off
    ? `Offline — zmiany czekają w telefonie (${s.pending})`
    : s.lastError ? `Błąd synchronizacji: ${s.lastError}` : `Zsynchronizowano ${fmtAgo(s.lastSync)}`;
}

window.addEventListener('chef:sync', (e) => {
  updateSync(e.detail);
  if (app.tab === 'dom') screens.dom.refreshSync?.(e.detail);
});

export function go(tab, replace = false) {
  app.tab = tab;
  try { localStorage.setItem('chef.tab', tab); } catch {}
  const url = `#/${tab}`;
  if (replace) history.replaceState(null, '', url); else if (location.hash !== url) history.pushState(null, '', url);
  barEl.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  document.body.dataset.tab = TABS.find((t) => t.id === tab)?.color || '';
  renderTab();
}

window.addEventListener('popstate', () => {
  const t = location.hash.replace('#/', '');
  if (mainEl && TABS.some((x) => x.id === t)) go(t, true);
});

async function renderTab() {
  const scr = screens[app.tab];
  if (!scr || !mainEl) return;
  const node = await scr.render(app);
  if (app.tab && screens[app.tab] === scr && mainEl.firstChild !== node) {
    mainEl.replaceChildren(node);
  }
}

// Zmiana danych (lokalna, z innego telefonu, z serwera) → przerysuj bieżący ekran
let redrawTimer = null;
window.addEventListener('chef:data', (e) => {
  const scr = screens[app.tab];
  if (!scr?.tables?.includes(e.detail.table)) return;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(() => {
    // nie przerywaj pisania w polu formularza
    if (mainEl?.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    renderTab();
  }, 120);
});

// ---------------------------------------------------------------------
// Pomocnicze
// ---------------------------------------------------------------------

export function appUrl() {
  return location.origin + location.pathname;
}

export function info() {
  return { version: APP_VERSION };
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) {
          toast('Jest nowa wersja aplikacji', { action: 'Odśwież', onAction: () => location.reload(), ms: 15000 });
        }
      });
    });
  }).catch((e) => console.warn('SW', e));

  // Poproś przeglądarkę, żeby nie czyściła danych (ważne na iPhonie)
  navigator.storage?.persist?.().catch(() => {});
}
