// =====================================================================
// Ekrany zakładek. W kroku 2: Dom (pełny) + Spiżarnia (podgląd danych,
// test synchronizacji) + zaślepki Tydzień / Przepisy / Lista.
// Każdy ekran: { tables: [...] — przy zmianie tych tabel ekran się odświeża,
//               render(app) → Node }
// =====================================================================
import * as db from './db.js';
import * as sync from './sync.js';
import { h, icon, toast, fmtAgo, errText } from './ui.js';
import { signOut, stepper, refreshHousehold, info } from './app.js';

const SLOT_OPTIONS = ['śniadanie', 'drugie śniadanie', 'obiad', 'podwieczorek', 'kolacja'];

function pageHead(title, sub) {
  return h('div.page-head', h('h2', title), sub ? h('p.muted', sub) : null);
}

function soon(text, step) {
  return h('div.card.soon', h('p', text), h('p.muted.small', `Pojawi się w kroku ${step}.`));
}

// ---------------------------------------------------------------------
// TYDZIEŃ — na razie szkic tygodnia (prawdziwy grafik w kroku 6)
// ---------------------------------------------------------------------

function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

const tydzien = {
  tables: ['meal_plan'],
  async render(app) {
    const slots = app.household?.meal_slots?.length ? app.household.meal_slots : ['obiad'];
    const mon = mondayOf(new Date());
    const todayStr = new Date().toDateString();
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(mon);
      d.setDate(mon.getDate() + i);
      return d;
    });
    return h('div',
      pageHead('Ten tydzień', `${days[0].toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' })} – ${days[6].toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' })}`),
      h('div.week',
        days.map((d) => h(`div.day${d.toDateString() === todayStr ? '.today' : ''}`,
          h('div.day-name', d.toLocaleDateString('pl-PL', { weekday: 'long' }), h('small', d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'numeric' }))),
          slots.map((s) => h('div.slot', h('span.slot-label', s), h('span.slot-empty', '—'))),
        )),
      ),
      soon('Tu ułożysz posiłki na tydzień, ręcznie albo z podpowiedzią AI.', 6),
    );
  },
};

// ---------------------------------------------------------------------
// PRZEPISY — zaślepka
// ---------------------------------------------------------------------

const przepisy = {
  tables: ['recipes'],
  async render() {
    const n = (await db.getAll('recipes')).length;
    return h('div',
      pageHead('Przepisy', n ? `${n} w bazie` : 'Baza jest jeszcze pusta'),
      soon('Tu będą Wasze przepisy: ręczne i z Lidlomixa, import JSON z Gema, kalorie na porcję.', 5),
    );
  },
};

// ---------------------------------------------------------------------
// LISTA — zaślepka
// ---------------------------------------------------------------------

const lista = {
  tables: ['shopping_items'],
  async render() {
    const items = (await db.getAll('shopping_items')).filter((i) => !i.checked);
    return h('div',
      pageHead('Lista zakupów', items.length ? `${items.length} do kupienia` : 'Pusto — nic do kupienia'),
      soon('Tu będzie wspólna lista: działy sklepu, układy Biedronka / Lidl, ulubione, działanie offline.', 3),
    );
  },
};

// ---------------------------------------------------------------------
// SPIŻARNIA — podgląd produktów (test: zmień produkt w Supabase → zmienia się tu na żywo)
// ---------------------------------------------------------------------

const spizarnia = {
  tables: ['products', 'categories'],
  async render() {
    const [products, categories] = await Promise.all([db.getAll('products'), db.getAll('categories')]);
    if (!products.length) {
      return h('div', pageHead('Spiżarnia'), h('div.card.soon', h('p', 'Pobieram produkty…'), h('p.muted.small', 'Jeśli to trwa długo, sprawdź połączenie w zakładce Dom.')));
    }
    const byCat = new Map();
    for (const c of categories.sort((a, b) => a.sort - b.sort)) byCat.set(c.id, { c, items: [] });
    const other = { c: { name: 'Bez działu', icon: '📦' }, items: [] };
    for (const p of products) (byCat.get(p.category_id) || other).items.push(p);
    const groups = [...byCat.values(), other].filter((g) => g.items.length);
    const fmt = (v) => (v == null ? '–' : Number(v).toLocaleString('pl-PL'));

    return h('div',
      pageHead('Spiżarnia', `${products.length} produktów · wartości na 100 g / 100 ml`),
      groups.map((g) => h('section.card.group',
        h('h3', h('span.cat-ico', g.c.icon || '•'), g.c.name, h('small', String(g.items.length))),
        h('ul.plist', g.items.sort((a, b) => a.name.localeCompare(b.name, 'pl')).map((p) => h('li',
          h('span.pname', p.name),
          h('span.macro', p.kcal == null ? 'bez kcal' : `${fmt(p.kcal)} kcal · B ${fmt(p.protein)} · T ${fmt(p.fat)} · W ${fmt(p.carbs)}`),
        ))),
      )),
      h('p.muted.small.center', 'Edycja produktów i działów pojawi się w kroku 4.'),
    );
  },
};

// ---------------------------------------------------------------------
// DOM — ustawienia gospodarstwa, zaproszenie, synchronizacja, konto
// ---------------------------------------------------------------------

let syncBox = null;

function syncLines(s) {
  return [
    h('div.kv', h('span', 'Połączenie'), h('b', s.online ? 'online' : 'offline')),
    h('div.kv', h('span', 'Ostatnia synchronizacja'), h('b', fmtAgo(s.lastSync))),
    h('div.kv', h('span', 'Czeka na wysłanie'), h('b', String(s.pending))),
    s.lastError ? h('p.msg.err', s.lastError) : null,
  ];
}

async function updateHousehold(app, patch, okText = 'Zapisano') {
  if (!navigator.onLine) { toast('Ustawienia domu zmienisz, gdy będzie internet'); return false; }
  const { data, error } = await app.sb.from('households').update(patch).eq('id', app.hid).select().single();
  if (error) { toast(errText(error)); return false; }
  app.household = await db.meta('household', data);
  toast(okText);
  return true;
}

const dom = {
  tables: [],
  refreshSync(s) {
    if (syncBox?.isConnected) syncBox.replaceChildren(...syncLines(s));
  },
  async render(app) {
    await refreshHousehold();
    const hh = app.household || {};
    const online = navigator.onLine;
    const me = app.members.find((m) => m.user_id === app.user?.id);

    // --- skład domu ---
    let adults = hh.adults ?? 2, kids = hh.kids ?? 0, servings = Number(hh.default_servings ?? 2);
    const nameIn = h('input', { value: hh.name || '', maxLength: 60 });
    const houseCard = h('section.card',
      h('h3', 'Dom'),
      h('label.field', h('span', 'Nazwa'), nameIn),
      h('div.row3',
        h('div.field', h('span', 'Dorośli'), stepper(adults, 1, 12, (v) => (adults = v))),
        h('div.field', h('span', 'Dzieci'), stepper(kids, 0, 12, (v) => (kids = v))),
        h('div.field', h('span', 'Porcje'), stepper(servings, 1, 20, (v) => (servings = v))),
      ),
      h('button.btn', {
        disabled: !online,
        onclick: () => updateHousehold(app, { name: nameIn.value.trim() || hh.name, adults, kids, default_servings: servings })
          .then((ok) => ok && document.querySelector('.hh-name') && (document.querySelector('.hh-name').textContent = app.household.name)),
      }, 'Zapisz'),
    );

    // --- pory posiłków ---
    const active = new Set(hh.meal_slots?.length ? hh.meal_slots : ['obiad']);
    const slotsCard = h('section.card',
      h('h3', 'Pory posiłków w grafiku'),
      h('p.muted.small', 'Zaznacz, co planujecie. Obiad zawsze można zostawić jako jedyny.'),
      h('div.chips', SLOT_OPTIONS.map((s) => h('button.chip', {
        class: active.has(s) ? 'on' : '',
        disabled: !online,
        onclick: async (e) => {
          active.has(s) ? active.delete(s) : active.add(s);
          if (!active.size) active.add('obiad');
          const ordered = SLOT_OPTIONS.filter((x) => active.has(x));
          if (await updateHousehold(app, { meal_slots: ordered })) e.target.classList.toggle('on', active.has(s));
        },
      }, s))),
    );

    // --- preferencje dla AI ---
    const prefs = h('textarea', {
      rows: 4, maxLength: 3000, value: hh.ai_preferences || '',
      placeholder: 'np. Dziecko nie je grzybów ani ostrego. W piątek ryba. Lubimy kuchnię włoską i azjatycką. W tygodniu max 40 min gotowania.',
    });
    const prefsCard = h('section.card',
      h('h3', 'Upodobania domu'),
      h('p.muted.small', 'Z tego skorzysta asystent grafiku (krok 7). Piszcie normalnie, jak do człowieka.'),
      prefs,
      h('button.btn', { disabled: !online, onclick: () => updateHousehold(app, { ai_preferences: prefs.value.trim() }) }, 'Zapisz upodobania'),
    );

    // --- zaproszenie ---
    const codeEl = h('div.invite-code', hh.invite_code || '—');
    const inviteCard = h('section.card.tab-pink',
      h('h3', 'Zaproś domownika'),
      h('p.muted.small', 'Druga osoba zakłada konto w Chef, wybiera „Mam kod zaproszenia” i wpisuje ten kod.'),
      codeEl,
      h('div.btn-row',
        h('button.btn', {
          onclick: async () => {
            const code = app.household?.invite_code;
            if (!code) return;
            const text = `Dołącz do naszego domu w aplikacji Chef: ${location.origin + location.pathname}\nKod zaproszenia: ${code}`;
            if (navigator.share) { try { await navigator.share({ text }); return; } catch {} }
            try { await navigator.clipboard.writeText(code); toast('Skopiowano kod'); } catch { toast(code); }
          },
        }, icon('copy', 18), navigator.share ? 'Wyślij' : 'Kopiuj'),
        h('button.btn.ghost', {
          disabled: !online,
          onclick: async () => {
            if (!confirm('Wygenerować nowy kod? Stary przestanie działać.')) return;
            const { data, error } = await app.sb.rpc('regenerate_invite_code');
            if (error) return toast(errText(error));
            app.household = await db.meta('household', { ...app.household, invite_code: data });
            codeEl.textContent = data;
            toast('Nowy kod gotowy');
          },
        }, icon('refresh', 18), 'Nowy kod'),
      ),
    );

    // --- domownicy + moje imię ---
    const myNameIn = h('input', { value: me?.display_name || '', maxLength: 40, placeholder: 'Twoje imię' });
    const membersCard = h('section.card',
      h('h3', 'Domownicy'),
      h('ul.members', app.members.map((m) => h('li',
        h('span.avatar', (m.display_name || '?').slice(0, 1).toUpperCase()),
        h('span', m.display_name || 'Bez imienia', m.user_id === app.user?.id ? h('small', ' (Ty)') : null),
        m.role === 'owner' ? h('small.muted', 'założyciel') : null,
      ))),
      h('div.inline',
        myNameIn,
        h('button.btn', {
          disabled: !online,
          onclick: async () => {
            const { error } = await app.sb.rpc('set_display_name', { p_name: myNameIn.value });
            if (error) return toast(errText(error));
            await refreshHousehold();
            toast('Zapisano imię');
            const page = document.getElementById('page');
            page?.replaceChildren(await dom.render(app));
          },
        }, 'Zapisz'),
      ),
    );

    // --- synchronizacja ---
    syncBox = h('div', syncLines(sync.state));
    const syncCard = h('section.card',
      h('h3', 'Synchronizacja'),
      syncBox,
      h('div.btn-row',
        h('button.btn', { onclick: () => sync.syncNow() }, icon('refresh', 18), 'Synchronizuj teraz'),
      ),
      h('p.muted.small', 'Zmiany zapisują się najpierw w telefonie. Bez internetu czekają w kolejce i wysyłają się same, gdy wróci zasięg.'),
    );

    // --- konto ---
    const accountCard = h('section.card',
      h('h3', 'Konto'),
      h('div.kv', h('span', 'E-mail'), h('b', app.user?.email || '—')),
      h('div.kv', h('span', 'Wersja'), h('b', info().version)),
      h('button.btn.ghost.danger', { onclick: signOut }, 'Wyloguj'),
    );

    return h('div',
      pageHead(hh.name || 'Dom', online ? null : 'Offline — ustawienia domu zmienisz po powrocie internetu'),
      inviteCard, houseCard, slotsCard, prefsCard, membersCard, syncCard, accountCard,
    );
  },
};

export const screens = { tydzien, przepisy, lista, spizarnia, dom };
