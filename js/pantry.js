// =====================================================================
// SPIŻARNIA — produkty (makro, przeliczniki), działy sklepu, ulubione
// =====================================================================
import * as db from './db.js';
import { h, icon, toast, sheet } from './ui.js';
import { baseAmount, macrosFor } from './nutrition.js';
import { addToList, removeProductFromList } from './list.js';

let app = null;
let rootEl, bodyEl, searchIn, filterEl;
let filter = 'all';
let cache = { products: [], categories: [], onList: new Set() };

const UNIT_SUGGEST = ['szt', 'łyżka', 'łyżeczka', 'szklanka', 'ząbek', 'plaster', 'garść', 'kromka', 'opakowanie', 'puszka', 'kostka', 'pęczek', 'główka', 'woreczek', 'słoik', 'butelka'];

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const norm = (s) => (s || '').toLowerCase().trim();
const fmt = (v, d = 1) => (v == null || v === '' ? '–' : Number(v).toLocaleString('pl-PL', { maximumFractionDigits: d }));

async function load() {
  const [products, categories, items] = await Promise.all([db.getAll('products'), db.getAll('categories'), db.getAll('shopping_items')]);
  categories.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'pl'));
  const onList = new Set(items.filter((i) => !i.checked && i.product_id).map((i) => i.product_id));
  cache = { products, categories, onList };
}

// ---------------------------------------------------------------------
// Ekran
// ---------------------------------------------------------------------

function buildRoot() {
  searchIn = h('input', { type: 'search', placeholder: 'Szukaj produktu…', 'aria-label': 'Szukaj produktu', oninput: () => paint() });
  filterEl = h('div.chips.filters');
  bodyEl = h('div');
  rootEl = h('div.pantry',
    h('div.page-head', h('h2', 'Spiżarnia'), h('p.muted', 'Produkty, kalorie na 100 g / 100 ml i działy sklepu')),
    h('div.toolbar',
      h('button.btn.primary', { type: 'button', onclick: () => openProduct(null) }, icon('plus', 18), 'Produkt'),
      h('button.btn', { type: 'button', onclick: openCategories }, 'Działy'),
      h('button.btn', { type: 'button', onclick: openFavorites }, '★ Ulubione'),
    ),
    searchIn,
    filterEl,
    bodyEl,
  );
}

async function refresh() {
  if (!rootEl) return;
  await load();
  paint();
}

function paint() {
  const noKcal = cache.products.filter((p) => p.kcal == null && !isNonFood(p));
  const favs = cache.products.filter((p) => p.favorite);
  const onListN = cache.products.filter((p) => cache.onList.has(p.id)).length;
  filterEl.replaceChildren(
    chip('all', `Wszystkie (${cache.products.length})`),
    chip('onlist', `Na liście (${onListN})`),
    chip('nokcal', `Bez kalorii (${noKcal.length})`),
  );

  const q = norm(searchIn.value);
  let list = cache.products;
  if (filter === 'nokcal') list = noKcal;
  if (filter === 'onlist') list = list.filter((p) => cache.onList.has(p.id));
  if (q) list = list.filter((p) => [p.name, ...(p.aliases || [])].some((n) => norm(n).includes(q)));

  const byCat = new Map(cache.categories.map((c) => [c.id, { c, items: [] }]));
  const other = { c: { name: 'Bez działu', icon: '📦' }, items: [] };
  for (const p of list) (byCat.get(p.category_id) || other).items.push(p);
  const groups = [...byCat.values(), other].filter((g) => g.items.length);

  const favCard = !q && filter === 'all' && favs.length
    ? h('section.card.group.fav-card',
        h('h3', h('span.cat-ico', '★'), 'Ulubione', h('small', 'dotknij +, aby dodać na listę')),
        h('div.fav-grid', favs.sort((a, b) => (a.fav_sort ?? 999) - (b.fav_sort ?? 999)).map((p) => h('button.fav-tile', {
          type: 'button', class: cache.onList.has(p.id) ? 'on' : '', onclick: () => toggleList(p),
        }, h('span.fav-mark', cache.onList.has(p.id) ? '✓' : '+'), h('span', cap(p.name)),
          p.fav_qty || p.shop_note ? h('small', [p.fav_qty ? `${fmt(p.fav_qty, 2)} ${p.fav_unit || ''}` : '', p.shop_note || ''].filter(Boolean).join(' · ')) : null))),
      )
    : null;

  bodyEl.replaceChildren(favCard || '', ...(groups.length ? groups.map((g) => h('section.card.group',
    h('h3', h('span.cat-ico', g.c.icon || '•'), g.c.name, h('small', String(g.items.length))),
    h('ul.plist', g.items.sort((a, b) => a.name.localeCompare(b.name, 'pl')).map((p) => h('li.prow-li',
      addBtn(p),
      h('button.prow', { type: 'button', onclick: () => openProduct(p) },
        h('span.pname', cap(p.name), p.favorite ? h('span.star', ' ★') : null),
        h('span.macro', p.kcal == null
          ? (isNonFood(p) ? 'nie-spożywczy' : h('span.warn', 'uzupełnij kalorie'))
          : `${fmt(p.kcal, 0)} kcal · B ${fmt(p.protein)} · T ${fmt(p.fat)} · W ${fmt(p.carbs)} / 100 ${p.base_unit || 'g'}`),
      ),
    ))),
  )) : [h('div.card.soon', h('p', q ? 'Nic nie pasuje do wyszukiwania.' : 'Pusto.'), q ? h('button.btn', { type: 'button', onclick: () => openProduct(null, searchIn.value.trim()) }, `Dodaj „${searchIn.value.trim()}”`) : null)]));
}

function addBtn(p) {
  const on = cache.onList.has(p.id);
  return h('button.add-mini', {
    type: 'button', class: on ? 'on' : '',
    'aria-label': on ? `Usuń z listy: ${p.name}` : `Dodaj na listę: ${p.name}`,
    onclick: () => toggleList(p),
  }, on ? '✓' : '+');
}

async function toggleList(p) {
  if (cache.onList.has(p.id)) {
    const removed = await removeProductFromList(p.id, app);
    toast(`Zdjęto z listy: ${cap(p.name)}`, {
      action: 'Cofnij',
      onAction: async () => { for (const it of removed) await db.save('shopping_items', { id: it.id, deleted_at: null }, app.hid); },
    });
  } else {
    await addToList([{ name: p.name, product_id: p.id, qty: p.fav_qty, unit: p.fav_unit }], app);
    toast(`Na liście: ${cap(p.name)}${p.shop_note ? ` (${p.shop_note})` : ''}`);
  }
}

function isNonFood(p) {
  const c = cache.categories.find((x) => x.id === p.category_id);
  return c?.seed_key === 'chemia';
}

function chip(id, label) {
  return h('button.chip', { type: 'button', class: filter === id ? 'on' : '', onclick: () => { filter = id; paint(); } }, label);
}

// ---------------------------------------------------------------------
// Edycja produktu
// ---------------------------------------------------------------------

function numIn(value, label, attrs = {}) {
  return h('label.field.num', h('span', label), h('input', { type: 'number', inputMode: 'decimal', step: 'any', min: 0, value: value ?? '', ...attrs }));
}

function openProduct(p, presetName = '') {
  const isNew = !p;
  p = p || { name: presetName, aliases: [], base_unit: 'g', unit_grams: {}, favorite: false };

  const nameIn = h('input', { value: cap(p.name || ''), maxLength: 80, required: true, placeholder: 'np. jogurt grecki' });
  const aliasIn = h('input', { value: (p.aliases || []).join(', '), placeholder: 'np. jogurt typu greckiego, grecki' });
  const catSel = h('select',
    h('option', { value: '' }, 'Bez działu'),
    cache.categories.map((c) => h('option', { value: c.id, selected: c.id === p.category_id }, `${c.icon || ''} ${c.name}`)),
  );

  let base = p.base_unit || 'g';
  const baseLabel = h('span');
  const seg = h('div.seg.small-seg',
    ['g', 'ml'].map((u) => h('button', { type: 'button', class: base === u ? 'on' : '', onclick: (e) => {
      base = u;
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
      baseLabel.textContent = `Wartości na 100 ${base}`;
      preview();
    } }, u === 'g' ? 'na 100 g' : 'na 100 ml')),
  );
  baseLabel.textContent = `Wartości na 100 ${base}`;

  const kcal = numIn(p.kcal, 'kcal'), prot = numIn(p.protein, 'Białko g'), fat = numIn(p.fat, 'Tłuszcz g'), carbs = numIn(p.carbs, 'Węglowodany g');
  const val = (f) => { const v = f.querySelector('input').value; return v === '' ? null : Number(v); };

  // przeliczniki
  const convWrap = h('div.convs');
  const dl = h('datalist', { id: 'units-dl' }, UNIT_SUGGEST.map((u) => h('option', { value: u })));
  const addConv = (unit = '', grams = '') => {
    const u = h('input', { value: unit, list: 'units-dl', placeholder: 'szt', 'aria-label': 'Jednostka', oninput: preview });
    const g = h('input', { type: 'number', inputMode: 'decimal', step: 'any', min: 0, value: grams, placeholder: 'g', 'aria-label': 'Gramy', oninput: preview });
    const row = h('div.conv', h('span.conv-1', '1'), u, h('span', '='), g, h('span', 'g'),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Usuń przelicznik', onclick: () => { row.remove(); preview(); } }, '×'));
    row._u = u; row._g = g;
    convWrap.append(row);
  };
  for (const [u, g] of Object.entries(p.unit_grams || {})) addConv(u, g);
  if (!Object.keys(p.unit_grams || {}).length) addConv();

  const density = numIn(p.density, 'Gęstość (g na 1 ml)', { placeholder: 'np. 0,92 dla oleju' });

  const readConvs = () => {
    const out = {};
    for (const row of convWrap.children) {
      const u = row._u.value.trim().toLowerCase();
      const g = Number(row._g.value);
      if (u && g > 0) out[u] = g;
    }
    return out;
  };

  const previewEl = h('div.preview');
  function preview() {
    const tmp = { base_unit: base, kcal: val(kcal), protein: val(prot), fat: val(fat), carbs: val(carbs), unit_grams: readConvs(), density: val(density) };
    if (tmp.kcal == null) { previewEl.replaceChildren(h('p.muted.small', 'Wpisz kalorie, a pokażę ile ma sztuka, łyżka itd.')); return; }
    const lines = Object.keys(tmp.unit_grams).map((u) => {
      const amt = baseAmount(1, u, tmp);
      return amt == null ? null : h('li', `1 ${u} ≈ ${fmt(tmp.unit_grams[u], 0)} g → ${fmt(macrosFor(amt, tmp).kcal, 0)} kcal`);
    }).filter(Boolean);
    previewEl.replaceChildren(h('ul.small', lines.length ? lines : h('li.muted', 'Dodaj przelicznik, np. 1 szt = 150 g.')));
  }
  [kcal, prot, fat, carbs, density].forEach((f) => f.querySelector('input').addEventListener('input', preview));
  preview();

  // ulubione
  let fav = !!p.favorite;
  const favQty = h('input', { type: 'number', inputMode: 'decimal', step: 'any', min: 0, value: p.fav_qty ?? '', placeholder: 'ilość' });
  const favUnit = h('input', { value: p.fav_unit || '', placeholder: 'jedn., np. l', maxLength: 20 });
  const favExtra = h('div.inline.fav-extra', h('span.muted.small', 'Dodawaj jako:'), favQty, favUnit);
  const shopNote = h('input', { value: p.shop_note || '', maxLength: 200, placeholder: 'np. bez laktozy, Łaciate, BIO' });
  const favBtn = h('button.btn.fav-toggle', { type: 'button' });
  const paintFav = () => { favBtn.textContent = fav ? '★ W ulubionych' : '☆ Dodaj do ulubionych'; favBtn.classList.toggle('on', fav); favExtra.hidden = !fav; };
  favBtn.onclick = () => { fav = !fav; paintFav(); };
  paintFav();

  const msg = h('p.msg.err');

  const s = sheet(isNew ? 'Nowy produkt' : cap(p.name), [
    h('label.field', h('span', 'Nazwa'), nameIn),
    h('label.field', h('span', 'Inne nazwy (po przecinku) — pomagają dopasować przepisy'), aliasIn),
    h('label.field', h('span', 'Dział sklepu'), catSel),
    h('div.field', baseLabel, seg),
    h('div.macro-grid', kcal, prot, fat, carbs),
    h('div.field', h('span', 'Przeliczniki — ile gramów waży 1 sztuka, łyżka, opakowanie…'), convWrap, dl,
      h('button.btn.ghost', { type: 'button', onclick: () => addConv() }, icon('plus', 16), 'Przelicznik')),
    previewEl,
    h('details.more', h('summary', 'Więcej: gęstość'), h('p.muted.small', 'Potrzebna tylko, gdy przepis podaje ml/łyżki, a produkt liczysz w gramach (albo odwrotnie). Woda i mleko ≈ 1, olej ≈ 0,92, miód ≈ 1,4.'), density),
    h('label.field', h('span', 'Dopisek na liście zakupów (wariant, marka) — nie zmienia kalorii'), shopNote),
    favBtn, favExtra,
    msg,
    h('div.btn-row.sheet-actions',
      isNew ? null : h('button.btn.ghost.danger', {
        type: 'button',
        onclick: async () => {
          if (!confirm(`Usunąć „${p.name}” ze Spiżarni? Pozycje na liście i w przepisach zostaną, ale bez powiązania z produktem.`)) return;
          await db.remove('products', p.id, app.hid);
          s.close();
          toast(`Usunięto: ${cap(p.name)}`, { action: 'Cofnij', onAction: () => db.save('products', { id: p.id, deleted_at: null }, app.hid) });
        },
      }, 'Usuń'),
      h('button.btn.primary', {
        type: 'button',
        onclick: async () => {
          const name = nameIn.value.trim().toLowerCase();
          if (!name) { msg.textContent = 'Podaj nazwę.'; return; }
          const dup = cache.products.find((x) => x.id !== p.id && norm(x.name) === name);
          if (dup) { msg.textContent = `Produkt „${dup.name}” już istnieje.`; return; }
          const nums = [val(kcal), val(prot), val(fat), val(carbs)];
          if (nums.some((n) => n != null && (n < 0 || n > 900))) { msg.textContent = 'Sprawdź wartości odżywcze (0–900 na 100 g).'; return; }
          const patch = {
            name,
            aliases: aliasIn.value.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, 20),
            category_id: catSel.value || null,
            base_unit: base,
            kcal: nums[0], protein: nums[1], fat: nums[2], carbs: nums[3],
            unit_grams: readConvs(),
            density: val(density) > 0 ? val(density) : null,
            favorite: fav,
            fav_qty: fav && Number(favQty.value) > 0 ? Number(favQty.value) : null,
            fav_unit: fav && favUnit.value.trim() ? favUnit.value.trim() : null,
          };
          if (shopNote.value.trim() || p.shop_note) patch.shop_note = shopNote.value.trim() || null;
          if (fav && !p.favorite) patch.fav_sort = Math.max(0, ...cache.products.filter((x) => x.favorite).map((x) => x.fav_sort || 0)) + 1;
          if (!isNew) patch.id = p.id;
          await db.save('products', patch, app.hid);
          s.close();
          toast(isNew ? `Dodano: ${cap(name)}` : 'Zapisano');
        },
      }, 'Zapisz'),
    ),
  ]);
  if (isNew) setTimeout(() => nameIn.focus(), 250);
}

// ---------------------------------------------------------------------
// Działy sklepu
// ---------------------------------------------------------------------

function openCategories() {
  const rows = cache.categories.map((c) => ({ id: c.id, name: c.name, icon: c.icon || '', sort: c.sort, removed: false, orig: c }));
  const ol = h('ol.layout.cats-edit');
  const paintRows = () => {
    const visible = rows.filter((r) => !r.removed);
    ol.replaceChildren(...visible.map((r, i) => {
      const ico = h('input.emoji', { value: r.icon, maxLength: 4, 'aria-label': 'Ikona', oninput: (e) => (r.icon = e.target.value) });
      const nm = h('input', { value: r.name, maxLength: 40, 'aria-label': 'Nazwa działu', oninput: (e) => (r.name = e.target.value) });
      const move = (d) => {
        const a = rows.indexOf(r), target = rows.indexOf(visible[i + d]);
        [rows[a], rows[target]] = [rows[target], rows[a]];
        paintRows();
      };
      return h('li', ico, nm,
        h('button.icon-btn', { type: 'button', disabled: i === 0, 'aria-label': 'W górę', onclick: () => move(-1) }, '▲'),
        h('button.icon-btn', { type: 'button', disabled: i === visible.length - 1, 'aria-label': 'W dół', onclick: () => move(1) }, '▼'),
        h('button.icon-btn', { type: 'button', 'aria-label': 'Usuń dział', onclick: () => {
          const n = cache.products.filter((p) => p.category_id === r.id).length;
          if (n && !confirm(`W dziale „${r.name}” jest ${n} produktów. Trafią do „Bez działu”. Usunąć?`)) return;
          r.removed = true; paintRows();
        } }, '×'),
      );
    }));
  };
  paintRows();

  const s = sheet('Działy sklepu', [
    h('p.muted.small', 'Ta kolejność to domyślny układ. Kolejność w konkretnym sklepie ustawisz na liście zakupów (przycisk „Sklep”).'),
    ol,
    h('button.btn.ghost', { type: 'button', onclick: () => { rows.push({ id: null, name: '', icon: '🛒', removed: false }); paintRows(); ol.lastChild?.querySelector('input:not(.emoji)')?.focus(); } }, icon('plus', 16), 'Nowy dział'),
    h('div.btn-row.sheet-actions',
      h('button.btn.primary', {
        type: 'button',
        onclick: async () => {
          let i = 1;
          for (const r of rows) {
            if (r.removed) {
              if (r.id) {
                await db.remove('categories', r.id, app.hid);
                for (const p of cache.products.filter((x) => x.category_id === r.id)) await db.save('products', { id: p.id, category_id: null }, app.hid);
              }
              continue;
            }
            const name = r.name.trim();
            if (!name) continue;
            const sort = i++;
            if (!r.id) await db.save('categories', { name: name.slice(0, 40), icon: r.icon.trim() || null, sort }, app.hid);
            else if (name !== r.orig.name || (r.icon || null) !== (r.orig.icon || null) || sort !== r.orig.sort) {
              await db.save('categories', { id: r.id, name: name.slice(0, 40), icon: r.icon.trim() || null, sort }, app.hid);
            }
          }
          s.close();
          toast('Zapisano działy');
        },
      }, 'Zapisz'),
    ),
  ]);
}

// ---------------------------------------------------------------------
// Kolejność ulubionych
// ---------------------------------------------------------------------

function openFavorites() {
  const favs = cache.products.filter((p) => p.favorite).sort((a, b) => (a.fav_sort ?? 999) - (b.fav_sort ?? 999) || a.name.localeCompare(b.name, 'pl'));
  const removed = new Set();
  const ol = h('ol.layout');
  const paintRows = () => {
    const vis = favs.filter((p) => !removed.has(p.id));
    ol.replaceChildren(...(vis.length ? vis.map((p, i) => h('li',
      h('span.num', String(i + 1)),
      h('span.lname', cap(p.name), p.fav_qty ? h('small.muted', ` · ${fmt(p.fav_qty, 2)} ${p.fav_unit || ''}`) : null),
      h('button.icon-btn', { type: 'button', disabled: i === 0, 'aria-label': 'W górę', onclick: () => { const a = favs.indexOf(p), b = favs.indexOf(vis[i - 1]); [favs[a], favs[b]] = [favs[b], favs[a]]; paintRows(); } }, '▲'),
      h('button.icon-btn', { type: 'button', disabled: i === vis.length - 1, 'aria-label': 'W dół', onclick: () => { const a = favs.indexOf(p), b = favs.indexOf(vis[i + 1]); [favs[a], favs[b]] = [favs[b], favs[a]]; paintRows(); } }, '▼'),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Usuń z ulubionych', onclick: () => { removed.add(p.id); paintRows(); } }, '☆'),
    )) : [h('li.muted', 'Brak ulubionych. Oznacz produkt gwiazdką w jego edycji albo na liście zakupów.')]));
  };
  paintRows();
  const s = sheet('Ulubione', [
    h('p.muted.small', 'W tej kolejności pokazują się guziki szybkiego dodawania na liście zakupów.'),
    ol,
    h('div.btn-row.sheet-actions', h('button.btn.primary', {
      type: 'button',
      onclick: async () => {
        let i = 1;
        for (const p of favs) {
          if (removed.has(p.id)) await db.save('products', { id: p.id, favorite: false, fav_sort: null }, app.hid);
          else { const sort = i++; if (p.fav_sort !== sort) await db.save('products', { id: p.id, fav_sort: sort }, app.hid); }
        }
        s.close();
        toast('Zapisano ulubione');
      },
    }, 'Zapisz')),
  ]);
}

// ---------------------------------------------------------------------

let redrawTimer = null;
window.addEventListener('chef:data', (e) => {
  if (!rootEl?.isConnected || !['products', 'categories', 'shopping_items'].includes(e.detail.table)) return;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(refresh, 80);
});

export const spizarnia = {
  tables: [],
  async render(a) {
    app = a;
    if (!rootEl) buildRoot();
    await refresh();
    return rootEl;
  },
};

// Otwórz edytor produktu z innego ekranu (np. z przepisu: „dodaj do Spiżarni”)
export async function openProductEditor(name, ctx) {
  if (ctx) app = ctx;
  await load();
  const existing = cache.products.find((p) => norm(p.name) === norm(name));
  openProduct(existing || null, existing ? '' : name);
}
