// =====================================================================
// TYDZIEŃ — grafik posiłków
//  * wpis = przepis albo własny tekst, na dzień i porę, dla wszystkich / dorosłych / dzieci
//  * „resztki”: ugotuj raz, jedz kilka dni (wpis resztek wskazuje wpis „gotowane”)
//  * składniki tygodnia trafiają na listę tylko z wpisów „gotowane” (resztki ich nie dublują)
// Tabela meal_plan: date, slot, sort, recipe_id, custom_text, servings, audience, leftover_of, note
// =====================================================================
import * as db from './db.js';
import { h, icon, toast, sheet } from './ui.js';
import { stepper } from './app.js';
import { recipeNutrition, normUnit, NEGLIGIBLE } from './nutrition.js';
import { addToList, sumQty } from './list.js';
import { openAddToListFor, matchProduct } from './recipes.js';
import { openPlanner } from './ai.js';

let app = null;
let rootEl = null;
let weekOffset = 0;
let cache = { plan: [], recipes: [], products: [], pm: new Map(), rm: new Map(), planOnList: new Set() };

const SLOT_ORDER = ['śniadanie', 'drugie śniadanie', 'obiad', 'podwieczorek', 'kolacja'];
const AUDIENCE = { all: 'Wszyscy', adults: 'Dorośli', kids: 'Dzieci' };

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const norm = (s) => (s || '').toLowerCase().trim();
const fmt = (n, d = 1) => Number(n).toLocaleString('pl-PL', { maximumFractionDigits: d });

// ---------- daty (lokalne, bez UTC) ----------

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
const mondayOf = (d) => addDays(d, -((d.getDay() + 6) % 7));
const dayLong = (d) => d.toLocaleDateString('pl-PL', { weekday: 'long' });
const dayShort = (d) => d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' });
const dayLabel = (s) => { const d = parseYmd(s); return `${d.toLocaleDateString('pl-PL', { weekday: 'short' })} ${d.getDate()}.${pad(d.getMonth() + 1)}`; };

// ---------- dane ----------

async function load() {
  const [plan, recipes, products, items] = await Promise.all([
    db.getAll('meal_plan'), db.getAll('recipes'), db.getAll('products'), db.getAll('shopping_items'),
  ]);
  cache = {
    plan, recipes, products,
    pm: new Map(products.map((p) => [p.id, p])),
    rm: new Map(recipes.map((r) => [r.id, r])),
    planOnList: new Set(items.filter((i) => i.source_plan_id).map((i) => i.source_plan_id)),
  };
}

function configuredSlots() {
  const s = app.household?.meal_slots;
  return s?.length ? s : ['obiad'];
}

function slotsFor(date) {
  const set = new Set(configuredSlots());
  for (const e of cache.plan) if (e.date === date) set.add(e.slot);
  return [...set].sort((a, b) => {
    const ia = SLOT_ORDER.indexOf(a), ib = SLOT_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b, 'pl');
  });
}

function entriesAt(date, slot) {
  return cache.plan
    .filter((e) => e.date === date && e.slot === slot)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || (a.created_at || '').localeCompare(b.created_at || ''));
}

function defaultServings(audience) {
  const hh = app.household || {};
  if (audience === 'adults') return Math.max(1, Number(hh.adults) || 1);
  if (audience === 'kids') return Math.max(1, Number(hh.kids) || 1);
  return Math.max(1, Number(hh.default_servings) || 2);
}

function titleOf(e) {
  const r = e.recipe_id ? cache.rm.get(e.recipe_id) : null;
  return r?.name || e.custom_text || (e.recipe_id ? '(przepis usunięty)' : 'Wpis');
}

function kcalOf(e) {
  const r = e.recipe_id ? cache.rm.get(e.recipe_id) : null;
  if (!r?.ingredients?.length) return null;
  const n = recipeNutrition(r, cache.pm);
  return `${n.complete ? '' : '≥ '}${fmt(n.perServing.kcal, 0)} kcal`;
}

async function nextSort(date, slot) {
  return Math.max(-1, ...entriesAt(date, slot).map((e) => e.sort ?? 0)) + 1;
}

// ---------------------------------------------------------------------
// Widok tygodnia
// ---------------------------------------------------------------------

function weekTitle() {
  return { '-1': 'Zeszły tydzień', 0: 'Ten tydzień', 1: 'Przyszły tydzień' }[weekOffset] || 'Tydzień';
}

function paint() {
  if (!rootEl) return;
  const mon = addDays(mondayOf(new Date()), weekOffset * 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  const today = ymd(new Date());

  const cooked = cache.plan.filter((e) => days.some((d) => ymd(d) === e.date) && !e.leftover_of && e.recipe_id && cache.rm.has(e.recipe_id));

  rootEl.replaceChildren(
    h('div.page-head', h('h2', weekTitle()), h('p.muted', `${dayShort(days[0])} – ${dayShort(days[6])}`)),
    h('div.week-nav',
      h('button.btn', { type: 'button', 'aria-label': 'Poprzedni tydzień', disabled: weekOffset <= -4, onclick: () => { weekOffset--; paint(); } }, '‹'),
      h('button.btn', { type: 'button', class: weekOffset === 0 ? 'on' : '', onclick: () => { weekOffset = 0; paint(); } }, 'Dziś'),
      h('button.btn', { type: 'button', 'aria-label': 'Następny tydzień', disabled: weekOffset >= 8, onclick: () => { weekOffset++; paint(); } }, '›'),
      h('button.btn.primary.grow', { type: 'button', onclick: () => openWeekToList(days) }, icon('list', 18),
        cooked.length ? `Składniki tygodnia (${cooked.length})` : 'Składniki tygodnia'),
    ),
    h('button.btn.ai-btn', { type: 'button', onclick: () => openAi() }, '✨ Zaplanuj z AI'),
    ...days.map((d) => dayCard(d, today)),
  );
}

function dayCard(d, today) {
  const date = ymd(d);
  return h('section.card.wk-day', { class: [date === today ? 'today' : '', date < today ? 'past' : ''].join(' ') },
    h('h3', h('span.wk-dname', dayLong(d)), h('small', dayShort(d)), date === today ? h('span.badge.now', 'dziś') : null),
    slotsFor(date).map((slot) => {
      const list = entriesAt(date, slot);
      return h('div.wk-slot',
        h('div.wk-slot-head', h('span.slot-label', slot),
          h('button.add-mini.small', { type: 'button', 'aria-label': `Dodaj: ${slot}, ${dayShort(d)}`, onclick: () => openAdd(date, slot) }, '+')),
        list.length
          ? list.map(entryEl)
          : h('button.wk-empty', { type: 'button', onclick: () => openAdd(date, slot) }, 'Dodaj posiłek'),
      );
    }),
  );
}

function entryEl(e) {
  const kcal = kcalOf(e);
  const src = e.leftover_of ? cache.plan.find((x) => x.id === e.leftover_of) : null;
  return h('button.entry', { type: 'button', class: [e.leftover_of ? 'leftover' : '', e.audience !== 'all' ? 'aud-' + e.audience : ''].join(' '), onclick: () => openEdit(e) },
    h('span.entry-title', titleOf(e)),
    h('span.entry-meta',
      e.leftover_of ? h('span.badge.left', src ? `resztki z ${dayLabel(src.date)}` : 'resztki') : (e.servings ? h('span', `${fmt(e.servings)} porc.`) : null),
      e.audience !== 'all' ? h('span.badge.aud', AUDIENCE[e.audience]) : null,
      kcal ? h('span.kcal', kcal) : null,
      cache.planOnList.has(e.id) ? h('span.badge.onlist', '✓ na liście') : null,
    ),
    e.note ? h('span.entry-note', e.note) : null,
  );
}

// ---------------------------------------------------------------------
// Dodawanie wpisu
// ---------------------------------------------------------------------

function seg(options, value, onChange) {
  const el = h('div.seg', { class: 'seg-n' + options.length });
  const paintSeg = () => el.replaceChildren(...options.map(([k, label]) => h('button', { type: 'button', class: k === value ? 'on' : '', onclick: () => { value = k; paintSeg(); onChange(k); } }, label)));
  paintSeg();
  return el;
}

function openAdd(date, slot) {
  let mode = 'recipe', recipeId = null, sourceId = null, audience = 'all', servings = defaultServings('all'), touched = false, days = 1;
  const d0 = parseYmd(date);

  const search = h('input', { type: 'search', placeholder: 'Szukaj przepisu…', 'aria-label': 'Szukaj przepisu', oninput: () => paintPick() });
  const pickList = h('div.pick-list');
  const customIn = h('input', { maxLength: 200, placeholder: 'np. pizza na mieście, resztki z lodówki' });
  const noteIn = h('input', { maxLength: 300, placeholder: 'Dopisek (opcjonalnie)' });
  const modeBox = h('div.field');
  const servBox = h('div.field');
  const daysBox = h('div.field');
  const msg = h('p.msg.err');

  function paintPick() {
    const q = norm(search.value);
    const list = cache.recipes.filter((r) => !q || norm(r.name).includes(q) || (r.tags || []).some((t) => t.includes(q))).sort((a, b) => a.name.localeCompare(b.name, 'pl')).slice(0, 40);
    pickList.replaceChildren(...(list.length ? list.map((r) => {
      const n = recipeNutrition(r, cache.pm);
      return h('button.pick', { type: 'button', class: r.id === recipeId ? 'on' : '', onclick: () => { recipeId = r.id; if (!touched && audience === 'all') servings = defaultServings('all'); paintPick(); paintServings(); } },
        h('span.pick-name', r.name),
        h('small', [r.type === 'thermo' ? 'z robota' : null, r.prep_minutes ? `${r.prep_minutes} min` : null, r.ingredients?.length ? `${n.complete ? '' : '≥ '}${fmt(n.perServing.kcal, 0)} kcal` : null].filter(Boolean).join(' · ')));
    }) : [h('p.muted.small', cache.recipes.length ? 'Nic nie pasuje.' : 'Nie masz jeszcze przepisów — dodaj je w zakładce Przepisy albo użyj własnego wpisu.')]));
  }

  function leftoverCandidates() {
    const from = ymd(addDays(d0, -6));
    return cache.plan.filter((e) => !e.leftover_of && (e.recipe_id || e.custom_text) && e.date >= from && e.date <= date)
      .sort((a, b) => b.date.localeCompare(a.date) || a.slot.localeCompare(b.slot, 'pl'));
  }

  function paintMode() {
    if (mode === 'recipe') { modeBox.replaceChildren(search, pickList); paintPick(); }
    else if (mode === 'custom') modeBox.replaceChildren(h('span', 'Co jecie?'), customIn);
    else {
      const c = leftoverCandidates();
      if (c.length && !c.some((e) => e.id === sourceId)) sourceId = c[0].id;
      modeBox.replaceChildren(h('span', 'Resztki z (ostatnie 7 dni)'),
        h('div.pick-list', c.length ? c.map((e) => h('button.pick', { type: 'button', class: e.id === sourceId ? 'on' : '', onclick: () => { sourceId = e.id; paintMode(); } },
          h('span.pick-name', titleOf(e)), h('small', `${dayLabel(e.date)} · ${e.slot}`))) : [h('p.muted.small', 'Brak wpisów „gotowane” z ostatnich 7 dni. Najpierw dodaj danie, a potem jego resztki.')]));
    }
    paintServings(); paintDays();
  }

  function paintServings() {
    servBox.replaceChildren(...(mode === 'leftover' ? [] : [h('span', 'Porcje'), stepper(servings, 1, 20, (v) => { servings = v; touched = true; })]));
  }
  function paintDays() {
    const label = mode === 'leftover' ? 'Na ile dni resztki?' : 'Na ile dni to danie? (1 = tylko ten dzień, kolejne dni to resztki)';
    daysBox.replaceChildren(h('span', label), stepper(days, 1, 5, (v) => { days = v; }));
  }

  const audSeg = seg(Object.entries(AUDIENCE), audience, (k) => { audience = k; if (!touched) servings = defaultServings(k); paintServings(); });
  const modeSeg = seg([['recipe', 'Przepis'], ['custom', 'Własny wpis'], ['leftover', 'Resztki']], mode, (k) => { mode = k; msg.textContent = ''; paintMode(); });
  paintMode();

  const s = sheet(`${cap(slot)} · ${dayLabel(date)}`, [
    modeSeg, modeBox,
    h('div.field', h('span', 'Dla kogo'), audSeg),
    servBox, daysBox,
    h('label.field', h('span', 'Dopisek'), noteIn),
    msg,
    h('div.btn-row.sheet-actions', h('button.btn.primary', {
      type: 'button',
      onclick: async () => {
        const base = { slot, audience, note: noteIn.value.trim() || null };
        if (mode === 'recipe' && !recipeId) { msg.textContent = 'Wybierz przepis z listy.'; return; }
        if (mode === 'custom' && !customIn.value.trim()) { msg.textContent = 'Wpisz, co jecie.'; return; }
        if (mode === 'leftover' && !sourceId) { msg.textContent = 'Nie ma z czego zrobić resztek.'; return; }

        let cook = null;
        const start = mode === 'leftover' ? 0 : 1;
        if (mode !== 'leftover') {
          cook = await db.save('meal_plan', {
            ...base, date, sort: await nextSort(date, slot), servings,
            recipe_id: mode === 'recipe' ? recipeId : null,
            custom_text: mode === 'custom' ? customIn.value.trim().slice(0, 200) : null,
            leftover_of: null,
          }, app.hid);
          cache.plan.push(cook);
        }
        const src = cook || cache.plan.find((e) => e.id === sourceId);
        for (let i = start; i < days; i++) {
          const dt = ymd(addDays(d0, i));
          const row = await db.save('meal_plan', {
            ...base, date: dt, sort: await nextSort(dt, slot), servings: null,
            recipe_id: src.recipe_id || null, custom_text: src.custom_text || null, leftover_of: src.id,
          }, app.hid);
          cache.plan.push(row);
        }
        s.close();
        const r = cook?.recipe_id ? cache.rm.get(cook.recipe_id) : null;
        if (r) toast(`Dodano: ${r.name}`, { action: 'Składniki → lista', ms: 7000, onAction: () => openAddToListFor(r, servings, app, { planId: cook.id }) });
        else toast('Dodano do grafiku');
      },
    }, 'Dodaj')),
  ]);
}

// ---------------------------------------------------------------------
// Edycja wpisu
// ---------------------------------------------------------------------

function openEdit(e) {
  const r = e.recipe_id ? cache.rm.get(e.recipe_id) : null;
  const isLeft = !!e.leftover_of;
  let audience = e.audience || 'all', servings = Number(e.servings) || defaultServings(audience);
  const followers = cache.plan.filter((x) => x.leftover_of === e.id);

  const dateIn = h('input', { type: 'date', value: e.date, required: true });
  const slotSel = h('select', [...new Set([...SLOT_ORDER, ...configuredSlots(), e.slot])].map((x) => h('option', { value: x, selected: x === e.slot }, cap(x))));
  const noteIn = h('input', { value: e.note || '', maxLength: 300, placeholder: 'Dopisek' });

  const s = sheet(titleOf(e), [
    isLeft ? h('p.muted.small', 'To resztki z wcześniejszego dania — składników nie dodaje się drugi raz.') : null,
    h('div.row2', h('label.field', h('span', 'Dzień'), dateIn), h('label.field', h('span', 'Pora'), slotSel)),
    h('div.field', h('span', 'Dla kogo'), seg(Object.entries(AUDIENCE), audience, (k) => { audience = k; })),
    isLeft ? null : h('div.field', h('span', 'Porcje'), stepper(servings, 1, 20, (v) => { servings = v; })),
    h('label.field', h('span', 'Dopisek'), noteIn),
    r && !isLeft ? h('button.btn.full', { type: 'button', onclick: () => { s.close(); openAddToListFor(r, servings, app, { planId: e.id }); } }, icon('list', 18), 'Składniki → lista') : null,
    h('div.btn-row.sheet-actions',
      h('button.btn.ghost.danger', {
        type: 'button',
        onclick: async () => {
          const all = [e, ...followers];
          for (const x of all) await db.remove('meal_plan', x.id, app.hid);
          s.close();
          toast(followers.length ? `Usunięto wpis i ${followers.length} z resztkami` : 'Usunięto wpis', {
            action: 'Cofnij', ms: 6000,
            onAction: async () => { for (const x of all) await db.save('meal_plan', { id: x.id, deleted_at: null }, app.hid); },
          });
        },
      }, followers.length ? 'Usuń (i resztki)' : 'Usuń'),
      h('button.btn.primary', {
        type: 'button',
        onclick: async () => {
          if (!dateIn.value) return;
          const patch = { id: e.id, date: dateIn.value, slot: slotSel.value, audience, note: noteIn.value.trim() || null };
          if (!isLeft) patch.servings = servings;
          if (dateIn.value !== e.date || slotSel.value !== e.slot) patch.sort = await nextSort(dateIn.value, slotSel.value);
          await db.save('meal_plan', patch, app.hid);
          s.close();
        },
      }, 'Zapisz'),
    ),
  ]);
}

// ---------------------------------------------------------------------
// Składniki tygodnia → lista zakupów
// ---------------------------------------------------------------------

function openWeekToList(days) {
  const dates = new Set(days.map(ymd));
  const cooks = cache.plan
    .filter((e) => dates.has(e.date) && !e.leftover_of && e.recipe_id && cache.rm.has(e.recipe_id))
    .sort((a, b) => a.date.localeCompare(b.date) || a.slot.localeCompare(b.slot, 'pl'));
  if (!cooks.length) { toast('W tym tygodniu nie ma jeszcze przepisów w grafiku'); return; }

  const chosen = new Set(cooks.filter((e) => !cache.planOnList.has(e.id)).map((e) => e.id));
  const state = new Map(); // klucz składnika → zaznaczony?
  const entriesBox = h('div.wk-pick');
  const rowsBox = h('ul.add-list');
  const countEl = h('p.muted.small');

  function groups() {
    const map = new Map();
    for (const e of cooks) {
      if (!chosen.has(e.id)) continue;
      const r = cache.rm.get(e.recipe_id);
      const base = Number(r.servings) || 1;
      const k = (Number(e.servings) || base) / base;
      for (const ing of r.ingredients || []) {
        const p = ing.product_id ? cache.pm.get(ing.product_id) : matchProduct(ing.name, cache.products).product;
        const key = p ? `p:${p.id}` : `n:${norm(ing.name)}`;
        let g = map.get(key);
        if (!g) { g = { key, name: p?.name || ing.name, product: p, parts: [], recipes: new Set(), negligible: true }; map.set(key, g); }
        if (!(NEGLIGIBLE.includes(normUnit(ing.unit)) && ing.qty == null)) g.negligible = false;
        g.parts.push({ ing, e, r, qty: ing.qty == null ? null : Math.round(ing.qty * k * 100) / 100 });
        g.recipes.add(r.name);
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  }
  const isOn = (g) => (state.has(g.key) ? state.get(g.key) : !g.negligible);

  function paintEntries() {
    entriesBox.replaceChildren(...cooks.map((e) => {
      const cb = h('input', { type: 'checkbox', checked: chosen.has(e.id) });
      cb.addEventListener('change', () => { cb.checked ? chosen.add(e.id) : chosen.delete(e.id); paintRows(); });
      return h('label.wk-pick-row', cb, h('span', h('b', dayLabel(e.date)), ` · ${titleOf(e)}`,
        h('small', ` ${fmt(e.servings || cache.rm.get(e.recipe_id).servings)} porc.${cache.planOnList.has(e.id) ? ' · już na liście' : ''}`)));
    }));
  }

  function paintRows() {
    const gs = groups();
    countEl.textContent = gs.length ? 'Odznacz to, co już masz w domu.' : 'Zaznacz przynajmniej jedno danie.';
    rowsBox.replaceChildren(...gs.map((g) => {
      const cb = h('input', { type: 'checkbox', checked: isOn(g) });
      const row = h('li.add-row.wk-ing', { class: cb.checked ? '' : 'off' },
        h('label.add-check', cb, h('span', cap(g.name), h('small', ` · ${[...g.recipes].join(', ')}`))),
        h('span.wk-qty', sumQty(g.parts.map((p) => ({ qty: p.qty, unit: p.ing.unit })))));
      cb.addEventListener('change', () => { state.set(g.key, cb.checked); row.classList.toggle('off', !cb.checked); });
      return row;
    }));
  }
  paintEntries(); paintRows();

  const s = sheet('Składniki tygodnia', [
    h('p.muted.small', 'Składniki trafiają z dań „gotowane”. Resztki ich nie dublują.'),
    entriesBox, countEl, rowsBox,
    h('div.btn-row.sheet-actions', h('button.btn.primary', {
      type: 'button',
      onclick: async () => {
        const rows = [];
        for (const g of groups()) {
          if (!isOn(g)) continue;
          for (const p of g.parts) rows.push({
            name: g.product?.name || g.name, product_id: g.product?.id || null,
            qty: p.qty, unit: p.qty ? p.ing.unit : null, note: p.ing.note || undefined,
            source_recipe_id: p.r.id, source_plan_id: p.e.id,
          });
        }
        if (!rows.length) { s.close(); return; }
        await addToList(rows, app);
        s.close();
        toast(`Dodano na listę: ${new Set(rows.map((r) => r.product_id || norm(r.name))).size} poz.`);
      },
    }, 'Zatwierdź')),
  ]);
}

// ---------------------------------------------------------------------
// Asystent AI (szkic → zatwierdzenie)
// ---------------------------------------------------------------------

function openAi() {
  openPlanner({
    app,
    plan: () => cache.plan,
    recipes: () => cache.recipes,
    slots: configuredSlots,
    kcal: (id) => { const r = cache.rm.get(id); if (!r?.ingredients?.length) return null; const n = recipeNutrition(r, cache.pm); return `${n.complete ? '' : '≥ '}${fmt(n.perServing.kcal, 0)} kcal`; },
    kcalNum: (id) => { const r = cache.rm.get(id); if (!r?.ingredients?.length) return null; const n = recipeNutrition(r, cache.pm); return Math.round(n.perServing.kcal); },
    nextSort,
    defaultServings,
    pushPlan: (row) => cache.plan.push(row),
    onSaved: (rows, skipped) => {
      paint();
      const cooks = rows.filter((e) => !e.leftover_of && e.recipe_id);
      const note = skipped ? ` (pominięto ${skipped} — pora zajęta)` : '';
      if (!rows.length) { toast(`Nic nie dodano${note}`); return; }
      toast(`Dodano do grafiku: ${rows.length}${note}`, cooks.length ? {
        action: 'Składniki → lista', ms: 9000,
        onAction: () => {
          const dates = [...new Set(cooks.map((e) => e.date))].sort();
          const mon = mondayOf(parseYmd(dates[0]));
          const span = Math.ceil((parseYmd(dates[dates.length - 1]) - mon) / 864e5) + 1;
          openWeekToList(Array.from({ length: Math.max(7, span) }, (_, i) => addDays(mon, i)));
        },
      } : undefined);
    },
  });
}

// ---------------------------------------------------------------------

let redrawTimer = null;
window.addEventListener('chef:data', (ev) => {
  if (!rootEl?.isConnected || !['meal_plan', 'recipes', 'products', 'shopping_items'].includes(ev.detail.table)) return;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(async () => {
    await load();
    if (!document.querySelector('.sheet-back')) paint();
  }, 120);
});

export const tydzien = {
  tables: [],
  async render(a) {
    app = a;
    if (!rootEl) rootEl = h('div.week-screen');
    await load();
    paint();
    return rootEl;
  },
};
