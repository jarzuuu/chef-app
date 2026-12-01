// =====================================================================
// LISTA ZAKUPÓW
//  * każdy wiersz w bazie = jeden „wkład” (ręcznie, z przepisu, z grafiku)
//  * na ekranie wkłady tego samego produktu łączą się w jedną pozycję
//    i sumują (g+kg, ml+l, te same jednostki); różne jednostki obok siebie
//  * kolejność działów wg wybranego układu sklepu (osobno na każdym telefonie)
//  * odhaczenie chowa pozycję od razu, z paskiem „Cofnij”
// =====================================================================
import * as db from './db.js';
import { h, icon, toast, sheet } from './ui.js';

let app = null;
let rootEl = null;
let bodyEl = null;
let favEl = null;
let shopBtn = null;
let input = null;
let suggestEl = null;
let showBought = false;
let cache = { items: [], products: [], categories: [], layouts: [], recipes: [] };

// ---------------------------------------------------------------------
// Jednostki i wpisywanie „2 kg ziemniaki”
// ---------------------------------------------------------------------

const UNIT_ALIASES = {
  g: 'g', gr: 'g', gram: 'g', gramy: 'g', gramów: 'g', dag: 'dag', dkg: 'dag', kg: 'kg', kilo: 'kg',
  ml: 'ml', l: 'l', litr: 'l', litry: 'l', litrów: 'l',
  szt: 'szt', sztuka: 'szt', sztuki: 'szt', sztuk: 'szt', x: 'szt',
  opak: 'opakowanie', opakowanie: 'opakowanie', opakowania: 'opakowanie', opakowań: 'opakowanie',
  paczka: 'paczka', paczki: 'paczka', paczek: 'paczka',
  puszka: 'puszka', puszki: 'puszka', puszek: 'puszka',
  butelka: 'butelka', butelki: 'butelka', butelek: 'butelka',
  słoik: 'słoik', słoiki: 'słoik', słoików: 'słoik',
  kostka: 'kostka', kostki: 'kostka', kostek: 'kostka',
  pęczek: 'pęczek', pęczki: 'pęczek', pęczków: 'pęczek',
  główka: 'główka', główki: 'główka',
  torebka: 'torebka', torebki: 'torebka',
};
export const UNIT_LIST = ['szt', 'g', 'kg', 'ml', 'l', 'opakowanie', 'paczka', 'puszka', 'butelka', 'słoik', 'kostka', 'pęczek', 'główka', 'torebka'];

const FAMILY = { g: ['mass', 1], dag: ['mass', 10], kg: ['mass', 1000], ml: ['vol', 1], l: ['vol', 1000] };

function unitOf(token) {
  if (!token) return null;
  return UNIT_ALIASES[token.toLowerCase().replace(/\.$/, '')] || null;
}

const num = (s) => Number(String(s).replace(',', '.'));

// „2 kg ziemniaki”, „ziemniaki 2kg”, „3 jajka”, „masło”
export function parseEntry(text) {
  const t = text.trim().replace(/\s+/g, ' ');
  let m = t.match(/^(\d+(?:[.,]\d+)?)\s*([^\d\s]+\.?)?\s+(.+)$/);
  if (m) {
    const u = unitOf(m[2]);
    if (u) return { qty: num(m[1]), unit: u, name: m[3] };
    if (!m[2]) return { qty: num(m[1]), unit: 'szt', name: m[3] };
    return { qty: num(m[1]), unit: 'szt', name: `${m[2]} ${m[3]}` };
  }
  m = t.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)\s*([^\d\s]+\.?)?$/);
  if (m && (!m[3] || unitOf(m[3]))) return { qty: num(m[2]), unit: unitOf(m[3]) || 'szt', name: m[1] };
  return { qty: null, unit: null, name: t };
}

const norm = (s) => (s || '').toLowerCase().trim();

function fmtNum(n) {
  return Number(n).toLocaleString('pl-PL', { maximumFractionDigits: 2 });
}

// Suma wkładów → „1,5 kg + 2 szt”
export function sumQty(items) {
  let mass = 0, vol = 0, any = false;
  const other = new Map();
  for (const it of items) {
    if (it.qty == null) continue;
    any = true;
    const f = FAMILY[it.unit];
    if (f?.[0] === 'mass') mass += it.qty * f[1];
    else if (f?.[0] === 'vol') vol += it.qty * f[1];
    else {
      const u = it.unit || '';
      other.set(u, (other.get(u) || 0) + Number(it.qty));
    }
  }
  if (!any) return '';
  const parts = [];
  if (mass) parts.push(mass >= 1000 ? `${fmtNum(mass / 1000)} kg` : `${fmtNum(mass)} g`);
  if (vol) parts.push(vol >= 1000 ? `${fmtNum(vol / 1000)} l` : `${fmtNum(vol)} ml`);
  for (const [u, q] of other) parts.push(u ? `${fmtNum(q)} ${u}` : fmtNum(q));
  return parts.join(' + ');
}

// ---------------------------------------------------------------------
// Dane
// ---------------------------------------------------------------------

async function load() {
  const [items, products, categories, layouts, recipes] = await Promise.all([
    db.getAll('shopping_items'),
    db.getAll('products'),
    db.getAll('categories'),
    db.getAll('shop_layouts'),
    db.getAll('recipes'),
  ]);
  cache = { items, products, categories, layouts, recipes };
}

function productMap() {
  return new Map(cache.products.map((p) => [p.id, p]));
}

function findProduct(name) {
  const n = norm(name);
  if (!n) return null;
  return cache.products.find((p) => norm(p.name) === n || (p.aliases || []).some((a) => norm(a) === n)) || null;
}

// „mleko bez laktozy” → produkt „mleko” + dopisek „bez laktozy”
// (najdłuższa nazwa/inna nazwa produktu, od której zaczyna się wpis)
function matchWithNote(name) {
  const exact = findProduct(name);
  if (exact) return { product: exact, note: null };
  const n = norm(name);
  let best = null;
  for (const p of cache.products) {
    for (const cand of [p.name, ...(p.aliases || [])].map(norm)) {
      if (cand.length >= 3 && n.startsWith(cand + ' ') && (!best || cand.length > best.len)) {
        best = { product: p, len: cand.length, note: name.trim().slice(cand.length).trim() };
      }
    }
  }
  return best ? { product: best.product, note: best.note } : { product: null, note: null };
}

function suggestions(text) {
  const n = norm(parseEntry(text).name);
  if (!n) return [];
  const scored = [];
  for (const p of cache.products) {
    const names = [p.name, ...(p.aliases || [])].map(norm);
    let score = 0;
    if (names.some((x) => x === n)) score = 3;
    else if (names.some((x) => x.startsWith(n))) score = 2;
    else if (names.some((x) => x.includes(n))) score = 1;
    if (score) scored.push([score + (p.favorite ? 0.5 : 0), p]);
  }
  return scored.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name, 'pl')).slice(0, 6).map((x) => x[1]);
}

function activeLayout() {
  let id = null;
  try { id = localStorage.getItem('chef.shop'); } catch {}
  return cache.layouts.find((l) => l.id === id) || cache.layouts.slice().sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''))[0] || null;
}

function setActiveLayout(id) {
  try { localStorage.setItem('chef.shop', id); } catch {}
}

// Kolejność działów: najpierw wg układu sklepu, potem pozostałe wg domyślnej kolejności
function orderedCategories() {
  const layout = activeLayout();
  const byId = new Map(cache.categories.map((c) => [c.id, c]));
  const out = [];
  const seen = new Set();
  for (const id of layout?.category_order || []) {
    if (byId.has(id) && !seen.has(id)) { out.push(byId.get(id)); seen.add(id); }
  }
  for (const c of cache.categories.slice().sort((a, b) => a.sort - b.sort)) if (!seen.has(c.id)) out.push(c);
  return out;
}

// Wkłady → pozycje (po produkcie lub po nazwie)
function groupItems(items) {
  const pm = productMap();
  const groups = new Map();
  for (const it of items) {
    const p = it.product_id ? pm.get(it.product_id) : null;
    const key = p ? `p:${p.id}` : `n:${norm(it.name)}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, product: p, name: p?.name || it.name, items: [], category_id: null };
      groups.set(key, g);
    }
    g.items.push(it);
    g.category_id = g.category_id || it.category_id || p?.category_id || null;
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------------
// Operacje (dostępne też dla przepisów i grafiku w kolejnych krokach)
// ---------------------------------------------------------------------

// rows: [{ name, product_id?, qty?, unit?, note?, category_id?, source_recipe_id?, source_plan_id? }]
export async function addToList(rows, ctx) {
  if (ctx) app = ctx;
  await load();
  const pm = productMap();
  for (const r of rows) {
    let p = r.product_id ? pm.get(r.product_id) : null;
    let autoNote = null;
    if (!p) ({ product: p, note: autoNote } = matchWithNote(r.name));
    const note = r.note !== undefined && r.note !== null && r.note !== '' ? r.note : autoNote || p?.shop_note || null;
    await db.save('shopping_items', {
      name: (p?.name || r.name).slice(0, 80),
      product_id: p?.id || null,
      category_id: r.category_id || p?.category_id || null,
      qty: r.qty > 0 ? r.qty : null,
      unit: r.qty > 0 ? r.unit || null : null,
      note: note ? String(note).slice(0, 200) : null,
      source_recipe_id: r.source_recipe_id || null,
      source_plan_id: r.source_plan_id || null,
      checked: false,
      checked_at: null,
      created_by: app?.user?.id || null,
    }, app.hid);
  }
}

// Usuń z listy wszystkie niekupione wpisy produktu (np. drugie dotknięcie ✓ w Spiżarni)
export async function removeProductFromList(productId, ctx) {
  if (ctx) app = ctx;
  const items = (await db.getAll('shopping_items')).filter((i) => i.product_id === productId && !i.checked);
  for (const it of items) await db.remove('shopping_items', it.id, app.hid);
  return items;
}

async function setChecked(items, checked) {
  const at = new Date().toISOString();
  for (const it of items) {
    await db.save('shopping_items', { id: it.id, checked, checked_at: at, checked_by: app.user?.id || null }, app.hid);
  }
}

async function ensureProduct(g, patch = {}) {
  if (g.product) {
    if (Object.keys(patch).length) await db.save('products', { id: g.product.id, ...patch }, app.hid);
    return g.product.id;
  }
  const p = await db.save('products', {
    name: g.name.toLowerCase().slice(0, 80), aliases: [], base_unit: 'g', unit_grams: {}, favorite: false, ...patch,
  }, app.hid);
  for (const it of g.items) await db.save('shopping_items', { id: it.id, product_id: p.id }, app.hid);
  return p.id;
}

// ---------------------------------------------------------------------
// Ekran
// ---------------------------------------------------------------------

function buildRoot() {
  input = h('input', {
    type: 'text', enterKeyHint: 'done', autocomplete: 'off', autocapitalize: 'sentences',
    placeholder: 'Dodaj: np. 2 kg ziemniaki, masło…', 'aria-label': 'Dodaj produkt',
    oninput: renderSuggest,
    onblur: () => setTimeout(() => suggestEl.replaceChildren(), 150),
  });
  suggestEl = h('div.suggest');
  const form = h('form.add', {
    onsubmit: async (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      const parsed = parseEntry(v);
      await addToList([parsed]);
      input.value = '';
      suggestEl.replaceChildren();
      input.focus();
    },
  }, input, h('button.btn.primary.add-btn', { type: 'submit', 'aria-label': 'Dodaj' }, icon('plus', 22)));

  shopBtn = h('button.shop-btn', { type: 'button', onclick: openShops });
  favEl = h('div.favs');
  bodyEl = h('div.list-body');

  rootEl = h('div.list-screen',
    h('div.page-head.list-head', h('h2', 'Lista zakupów'), shopBtn),
    h('div.add-wrap', form, suggestEl),
    favEl,
    bodyEl,
  );
}

function renderSuggest() {
  const list = suggestions(input.value);
  const parsed = parseEntry(input.value);
  suggestEl.replaceChildren(...list.map((p) => h('button.sug', {
    type: 'button',
    onmousedown: (e) => e.preventDefault(),
    onclick: async () => {
      await addToList([{ ...parsed, name: p.name, product_id: p.id }]);
      input.value = '';
      suggestEl.replaceChildren();
      input.focus();
    },
  }, p.favorite ? '★ ' : '', cap(p.name), parsed.qty ? h('small', ` ${fmtNum(parsed.qty)} ${parsed.unit || ''}`) : null)));
}

async function refresh() {
  if (!rootEl) return;
  await load();
  const layout = activeLayout();
  shopBtn.replaceChildren(h('small', 'Sklep'), h('b', layout?.name || '—'), h('span.caret', '▾'));

  const open = cache.items.filter((i) => !i.checked);
  const bought = cache.items.filter((i) => i.checked);
  const groups = groupItems(open);
  const onList = new Set(groups.map((g) => g.product?.id).filter(Boolean));

  // ulubione
  const favs = cache.products.filter((p) => p.favorite).sort((a, b) => (a.fav_sort ?? 999) - (b.fav_sort ?? 999) || a.name.localeCompare(b.name, 'pl'));
  favEl.replaceChildren(...(favs.length
    ? [h('span.favs-label', '★'), ...favs.map((p) => h('button.fav', {
        type: 'button',
        class: onList.has(p.id) ? 'on' : '',
        onclick: async () => {
          if (onList.has(p.id)) return toast(`${cap(p.name)} już jest na liście`);
          await addToList([{ name: p.name, product_id: p.id, qty: p.fav_qty, unit: p.fav_unit }]);
          toast(`Dodano: ${cap(p.name)}`);
        },
      }, onList.has(p.id) ? '✓ ' : '+ ', cap(p.name)))]
    : []));
  favEl.hidden = !favs.length;

  // pozycje wg działów
  const cats = orderedCategories();
  const byCat = new Map(cats.map((c) => [c.id, []]));
  const none = [];
  for (const g of groups) (byCat.get(g.category_id) || none).push(g);
  const recipeName = new Map(cache.recipes.map((r) => [r.id, r.name]));

  const sections = [];
  for (const c of cats) {
    const gs = byCat.get(c.id);
    if (gs.length) sections.push(section(c.icon, c.name, gs, recipeName));
  }
  if (none.length) sections.push(section('📦', 'Bez działu', none, recipeName));

  const head = rootEl.querySelector('.list-head h2');
  head.dataset.count = groups.length ? String(groups.length) : '';

  bodyEl.replaceChildren(
    ...(sections.length ? sections : [h('div.card.soon.empty',
      h('p', 'Lista jest pusta.'),
      h('p.muted.small', favs.length ? 'Dodaj coś powyżej albo dotknij ulubionego produktu.' : 'Wpisz produkt powyżej. Ulubione oznaczysz gwiazdką po dotknięciu pozycji.'),
    )]),
    bought.length ? boughtSection(bought) : null,
  );
}

function cap(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function section(ico, name, groups, recipeName) {
  groups.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  return h('section.card.cat',
    h('h3', h('span.cat-ico', ico || '•'), name, h('small', String(groups.length))),
    h('ul.items', groups.map((g) => row(g, recipeName))),
  );
}

function row(g, recipeName) {
  const qty = sumQty(g.items);
  const notes = [...new Set(g.items.map((i) => i.note).filter(Boolean))];
  const sources = [...new Set(g.items.map((i) => i.source_recipe_id).filter(Boolean))].map((id) => recipeName.get(id)).filter(Boolean);
  const li = h('li.item',
    h('button.check', {
      type: 'button', 'aria-label': `Kupione: ${g.name}`,
      onclick: async () => {
        li.classList.add('done');
        await new Promise((r) => setTimeout(r, 180));
        await setChecked(g.items, true);
        toast(`Kupione: ${cap(g.name)}`, { action: 'Cofnij', onAction: () => setChecked(g.items, false), ms: 5000 });
      },
    }),
    h('button.item-main', { type: 'button', onclick: () => openEdit(g) },
      h('span.item-name', cap(g.name), g.product?.favorite ? h('span.star', ' ★') : null),
      qty ? h('span.item-qty', qty) : null,
      notes.length || sources.length
        ? h('span.item-sub', [...notes, ...(sources.length ? [`z: ${sources.join(', ')}`] : [])].join(' · '))
        : null,
    ),
  );
  return li;
}

function boughtSection(bought) {
  const groups = groupItems(bought).sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  return h('section.bought',
    h('button.bought-toggle', { type: 'button', onclick: () => { showBought = !showBought; refresh(); } },
      `${showBought ? '▾' : '▸'} Kupione (${groups.length})`),
    showBought ? h('div.card.bought-list',
      h('ul.items', groups.map((g) => h('li.item.is-bought',
        h('button.check.on', { type: 'button', 'aria-label': `Przywróć: ${g.name}`, onclick: () => setChecked(g.items, false) }),
        h('span.item-main', h('span.item-name', cap(g.name)), sumQty(g.items) ? h('span.item-qty', sumQty(g.items)) : null),
      ))),
      h('button.btn.ghost.full', {
        type: 'button',
        onclick: async () => {
          if (!confirm('Zakończyć zakupy? Kupione pozycje znikną z listy.')) return;
          for (const it of bought) await db.remove('shopping_items', it.id, app.hid);
          showBought = false;
          toast('Lista wyczyszczona z kupionych');
        },
      }, 'Zakończ zakupy — usuń kupione'),
    ) : null,
  );
}

// ---------------------------------------------------------------------
// Edycja pozycji (panel od dołu)
// ---------------------------------------------------------------------

function unitSelect(value) {
  const sel = h('select', { 'aria-label': 'Jednostka' },
    h('option', { value: '' }, '—'),
    UNIT_LIST.map((u) => h('option', { value: u, selected: u === value }, u)),
  );
  if (value && !UNIT_LIST.includes(value)) sel.append(h('option', { value, selected: true }, value));
  return sel;
}

function openEdit(g) {
  const recipeName = new Map(cache.recipes.map((r) => [r.id, r.name]));
  const nameIn = h('input', { value: cap(g.name), maxLength: 80 });
  const catSel = h('select',
    h('option', { value: '' }, 'Bez działu'),
    orderedCategories().map((c) => h('option', { value: c.id, selected: c.id === g.category_id }, `${c.icon || ''} ${c.name}`)),
  );
  let fav = !!g.product?.favorite;
  const favBtn = h('button.btn.fav-toggle', { type: 'button', class: fav ? 'on' : '' });
  const paintFav = () => { favBtn.textContent = fav ? '★ W ulubionych' : '☆ Dodaj do ulubionych'; favBtn.classList.toggle('on', fav); };
  paintFav();
  favBtn.onclick = () => { fav = !fav; paintFav(); };

  const rows = g.items.map((it) => {
    const q = h('input', { type: 'number', inputMode: 'decimal', step: 'any', min: 0, value: it.qty ?? '', placeholder: 'ilość', 'aria-label': 'Ilość' });
    const u = unitSelect(it.unit);
    const n = h('input', { value: it.note || '', maxLength: 200, placeholder: 'dopisek, np. bez laktozy' });
    let removed = false;
    const wrap = h('div.contrib',
      h('div.contrib-top',
        q, u,
        h('button.icon-btn', { type: 'button', 'aria-label': 'Usuń ten wpis', onclick: () => { removed = !removed; wrap.classList.toggle('removed', removed); } }, '🗑'),
      ),
      n,
      it.source_recipe_id ? h('small.muted', `z przepisu: ${recipeName.get(it.source_recipe_id) || '—'}`) : null,
    );
    return { it, q, u, n, wrap, isRemoved: () => removed };
  });

  const s = sheet(cap(g.name), [
    h('label.field', h('span', 'Nazwa'), nameIn),
    h('label.field', h('span', 'Dział sklepu'), catSel),
    h('div.field', h('span', g.items.length > 1 ? `Wpisy (${g.items.length}) — sumują się na liście` : 'Ilość i dopisek'), rows.map((r) => r.wrap)),
    favBtn,
    h('div.btn-row.sheet-actions',
      h('button.btn.ghost.danger', {
        type: 'button',
        onclick: async () => {
          for (const it of g.items) await db.remove('shopping_items', it.id, app.hid);
          s.close();
          toast(`Usunięto: ${cap(g.name)}`, {
            action: 'Cofnij',
            onAction: async () => { for (const it of g.items) await db.save('shopping_items', { id: it.id, deleted_at: null }, app.hid); },
          });
        },
      }, 'Usuń z listy'),
      h('button.btn.primary', {
        type: 'button',
        onclick: async () => {
          const newName = nameIn.value.trim() || g.name;
          const category_id = catSel.value || null;
          // Zmiana nazwy = inny produkt (np. „mleko 2%” → „mleko bez laktozy”).
          // Szukamy go w bazie; jeśli go nie ma, pozycja staje się wpisem własnym.
          const renamed = norm(newName) !== norm(g.name);
          const match = renamed ? matchWithNote(newName) : { product: g.product, note: null };
          const product = match.product;
          const kept = [];
          for (const r of rows) {
            if (r.isRemoved()) { await db.remove('shopping_items', r.it.id, app.hid); continue; }
            const qty = r.q.value === '' ? null : Number(r.q.value);
            kept.push(r.it);
            await db.save('shopping_items', {
              id: r.it.id,
              name: (product?.name || newName).slice(0, 80),
              product_id: product?.id || null,
              qty: qty > 0 ? qty : null,
              unit: qty > 0 ? r.u.value || null : null,
              note: (r.n.value.trim() || match.note || '').slice(0, 200) || null,
              category_id: category_id || product?.category_id || null,
            }, app.hid);
          }
          // Zapamiętaj dział i ulubione w produkcie — następnym razem będzie od razu dobrze
          const catChanged = category_id !== (product?.category_id || null);
          const favChanged = fav !== !!product?.favorite;
          if (kept.length && ((category_id && (catChanged || !product)) || favChanged)) {
            const patch = {};
            if (category_id && catChanged) patch.category_id = category_id;
            if (favChanged) {
              patch.favorite = fav;
              if (fav) {
                const maxSort = Math.max(0, ...cache.products.filter((p) => p.favorite).map((p) => p.fav_sort || 0));
                patch.fav_sort = maxSort + 1;
              }
            }
            await ensureProduct({ name: newName, product, items: kept }, patch);
          }
          s.close();
        },
      }, 'Zapisz'),
    ),
  ]);
}

// ---------------------------------------------------------------------
// Sklepy (układy działów)
// ---------------------------------------------------------------------

function openShops() {
  const active = activeLayout();
  const list = h('div.shops',
    cache.layouts.slice().sort((a, b) => a.name.localeCompare(b.name, 'pl')).map((l) => h('div.shop-row',
      h('button.shop-pick', {
        type: 'button', class: l.id === active?.id ? 'on' : '',
        onclick: () => { setActiveLayout(l.id); s.close(); refresh(); },
      }, h('span.radio'), l.name),
      h('button.btn.ghost', { type: 'button', onclick: () => { s.close(); openLayoutEditor(l); } }, 'Ułóż działy'),
    )),
  );
  const s = sheet('Sklep', [
    h('p.muted.small', 'Wybór sklepu jest zapamiętany na tym telefonie. Domownik może w tym samym czasie mieć inny.'),
    list,
    h('button.btn.full', {
      type: 'button',
      onclick: async () => {
        const name = prompt('Nazwa sklepu, np. Biedronka Kościuszki');
        if (!name?.trim()) return;
        const l = await db.save('shop_layouts', {
          name: name.trim().slice(0, 40),
          category_order: orderedCategories().map((c) => c.id),
        }, app.hid);
        setActiveLayout(l.id);
        s.close();
        await load();
        openLayoutEditor(l);
      },
    }, icon('plus', 18), 'Nowy sklep'),
  ]);
}

function openLayoutEditor(layout) {
  const byId = new Map(cache.categories.map((c) => [c.id, c]));
  const order = [];
  for (const id of layout.category_order || []) if (byId.has(id) && !order.includes(id)) order.push(id);
  for (const c of cache.categories.slice().sort((a, b) => a.sort - b.sort)) if (!order.includes(c.id)) order.push(c.id);

  const nameIn = h('input', { value: layout.name, maxLength: 40 });
  const ol = h('ol.layout');
  const paint = () => {
    ol.replaceChildren(...order.map((id, i) => h('li',
      h('span.num', String(i + 1)),
      h('span.lname', `${byId.get(id).icon || ''} ${byId.get(id).name}`),
      h('button.icon-btn', { type: 'button', disabled: i === 0, 'aria-label': 'W górę', onclick: () => { [order[i - 1], order[i]] = [order[i], order[i - 1]]; paint(); } }, '▲'),
      h('button.icon-btn', { type: 'button', disabled: i === order.length - 1, 'aria-label': 'W dół', onclick: () => { [order[i + 1], order[i]] = [order[i], order[i + 1]]; paint(); } }, '▼'),
    )));
  };
  paint();

  const s = sheet('Układ sklepu', [
    h('label.field', h('span', 'Nazwa sklepu'), nameIn),
    h('p.muted.small', 'Ułóż działy w kolejności, w jakiej idziesz przez sklep.'),
    ol,
    h('div.btn-row.sheet-actions',
      cache.layouts.length > 1 ? h('button.btn.ghost.danger', {
        type: 'button',
        onclick: async () => {
          if (!confirm(`Usunąć sklep „${layout.name}”?`)) return;
          await db.remove('shop_layouts', layout.id, app.hid);
          try { if (localStorage.getItem('chef.shop') === layout.id) localStorage.removeItem('chef.shop'); } catch {}
          s.close();
        },
      }, 'Usuń sklep') : null,
      h('button.btn.primary', {
        type: 'button',
        onclick: async () => {
          await db.save('shop_layouts', { id: layout.id, name: nameIn.value.trim() || layout.name, category_order: order }, app.hid);
          setActiveLayout(layout.id);
          s.close();
          toast('Zapisano układ sklepu');
        },
      }, 'Zapisz'),
    ),
  ]);
}

// ---------------------------------------------------------------------
// Rejestracja ekranu
// ---------------------------------------------------------------------

let redrawTimer = null;
window.addEventListener('chef:data', (e) => {
  if (!rootEl?.isConnected) return;
  if (!['shopping_items', 'products', 'categories', 'shop_layouts', 'recipes'].includes(e.detail.table)) return;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(refresh, 80);
});

export const lista = {
  tables: [], // ekran odświeża się sam (nie przerywa wpisywania)
  async render(a) {
    app = a;
    if (!rootEl) buildRoot();
    await refresh();
    return rootEl;
  },
  reset() {
    rootEl = null;
  },
};
