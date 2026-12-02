// =====================================================================
// PRZEPISY — lista, szczegóły, edycja, import JSON z Gema,
// kalorie na porcję, „Dodaj do listy” z odznaczaniem tego, co jest w domu
// =====================================================================
import * as db from './db.js';
import { h, icon, toast, sheet } from './ui.js';
import { recipeNutrition, normUnit, NEGLIGIBLE, baseAmount } from './nutrition.js';
import { addToList } from './list.js';
import { openProductEditor } from './pantry.js';

let app = null;
let rootEl = null;
let view = { name: 'list', id: null };
let search = '';
let tagFilter = null;
let cache = { recipes: [], products: [], pm: new Map() };
let editorRefresh = null;

const DEVICES = { lidlomix: 'Lidlomix', thermomix: 'Thermomix', inny: 'Robot' };
const UNITS = ['g', 'kg', 'ml', 'l', 'szt', 'łyżka', 'łyżeczka', 'szklanka', 'szczypta', 'ząbek', 'plaster', 'garść', 'opakowanie', 'puszka', 'pęczek', 'do smaku'];

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const norm = (s) => (s || '').toLowerCase().trim();
const fmt = (n, d = 1) => Number(n).toLocaleString('pl-PL', { maximumFractionDigits: d });

async function load() {
  const [recipes, products] = await Promise.all([db.getAll('recipes'), db.getAll('products')]);
  cache = { recipes, products, pm: new Map(products.map((p) => [p.id, p])) };
}

// ---------------------------------------------------------------------
// Dopasowanie składnika do produktu ze Spiżarni
// ---------------------------------------------------------------------

export function matchProduct(name, products) {
  const n = norm(name);
  if (!n) return { product: null, note: null };
  const names = (p) => [p.name, ...(p.aliases || [])].map(norm);
  let p = products.find((x) => names(x).includes(n));
  if (p) return { product: p, note: null };
  // „mleko bez laktozy” → mleko + dopisek
  let best = null;
  for (const x of products) for (const c of names(x)) {
    if (c.length >= 3 && n.startsWith(c + ' ') && (!best || c.length > best.len)) best = { product: x, len: c.length, note: name.trim().slice(c.length).trim() };
  }
  if (best) return { product: best.product, note: best.note };
  // proste końcówki liczby mnogiej / dopełniacza: pomidory, pomidorów → pomidor
  // marchewki → marchew, cebuli → cebula
  if (!n.includes(' ')) {
    const stem = n.replace(/(ami|ach|ów|om|y|i|e|a)$/u, '');
    p = products.find((x) => names(x).some((c) => !c.includes(' ') && c.length >= 4 && (
      (n.startsWith(c) && n.length - c.length <= 3) ||
      (stem.length >= 4 && c.startsWith(stem) && c.length - stem.length <= 2)
    )));
    if (p) return { product: p, note: null };
  }
  return { product: null, note: null };
}

// ---------------------------------------------------------------------
// Import JSON (schemat chef.recipe.v1)
// ---------------------------------------------------------------------

export function parseRecipeJson(text) {
  let t = (text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('Nie widzę obiektu JSON. Wklej odpowiedź Gema w całości.');
  let o;
  try { o = JSON.parse(t.slice(a, b + 1)); } catch (e) { throw new Error('To nie jest poprawny JSON: ' + e.message); }
  if (!o.name || typeof o.name !== 'string') throw new Error('Brak nazwy przepisu („name”).');
  if (!Array.isArray(o.ingredients) || !o.ingredients.length) throw new Error('Brak listy składników („ingredients”).');
  const type = o.type === 'thermo' ? 'thermo' : 'manual';
  const steps = Array.isArray(o.steps) ? o.steps.map((s) => (typeof s === 'string' ? s : s?.text || '')).map((s) => s.trim()).filter(Boolean) : [];
  return {
    name: o.name.trim().slice(0, 120),
    type,
    device: type === 'thermo' ? (DEVICES[o.device] ? o.device : 'inny') : null,
    device_ref: o.device_ref || null,
    servings: Number(o.servings) > 0 ? Number(o.servings) : null,
    prep_minutes: Number(o.prep_minutes) > 0 ? Math.round(Number(o.prep_minutes)) : null,
    tags: Array.isArray(o.tags) ? o.tags.map((x) => String(x).toLowerCase().trim()).filter(Boolean).slice(0, 8) : [],
    ingredients: o.ingredients.map((i) => ({
      id: crypto.randomUUID(),
      group: i.group || null,
      name: String(i.name || i.raw || '').trim(),
      product_id: null,
      qty: i.qty == null || i.qty === '' ? null : Number(i.qty),
      unit: i.unit || null,
      note: i.note || null,
      raw: i.raw || null,
      grams_override: null,
    })).filter((i) => i.name),
    steps,
    notes: o.notes || null,
    source: o.source || null,
  };
}

export const GEM_PROMPT = `Jesteś parserem przepisów dla aplikacji „Chef”. Dostajesz zdjęcie lub tekst przepisu (ze strony, aplikacji robota Lidlomix/Thermomix, książki, odręcznej kartki).

TRYB PRACY
1. Przeanalizuj przepis.
2. Jeśli brakuje informacji BLOKUJĄCYCH, NIE generuj JSON-a. Zadaj krótkie, numerowane pytania (maks. 5) i czekaj na odpowiedź. Blokujące są tylko:
   - nieczytelna nazwa lub ilość składnika,
   - brak liczby porcji,
   - przepis ręczny bez kroków przygotowania,
   - nie wiadomo, czy to przepis z robota, czy ręczny.
   Pozostałych braków nie dopytuj – wpisz null.
3. Jeśli wszystko jest jasne albo użytkownik napisze „generuj”, odpowiedz WYŁĄCZNIE obiektem JSON. Bez wstępu, komentarza ani markdownu.

FORMAT
{
  "schema": "chef.recipe.v1",
  "name": "Zupa pomidorowa babci",
  "type": "manual",
  "device": null,
  "servings": 4,
  "prep_minutes": 60,
  "tags": ["zupa", "obiad"],
  "ingredients": [
    { "group": null, "name": "pomidor", "qty": 1, "unit": "kg", "note": null, "raw": "1 kg pomidorów" }
  ],
  "steps": ["Pomidory sparzyć i obrać."],
  "notes": null,
  "source": "kartka od babci"
}

ZASADY
- type="thermo", jeśli przepis jest z robota (parametry czas/temperatura/obroty, Monsieur Cuisine, Cookidoo). Wtedy steps=[], device="lidlomix" lub "thermomix". Zbierz składniki ze wszystkich kroków w jedną listę, sekcje oznacz w "group".
- type="manual" dla pozostałych. Kroki: zwięzłe zdania w trybie rozkazującym, jeden krok = jedna czynność, zachowaj czasy i temperatury.
- Nie wymyślaj składników ani ilości. Nie licz kalorii.
- name składnika: polski, mianownik liczby pojedynczej, bez ilości („pomidor”, nie „pomidorów”). Wariant, który nie zmienia kalorii (marka, „bez laktozy”), wpisz do note.
- qty: liczba z kropką (½ → 0.5). Zakres „2–3” → qty=3, note="2–3". „Do smaku” → qty=null, unit="do smaku".
- unit z listy: g, kg, ml, l, szt, łyżka, łyżeczka, szklanka, szczypta, ząbek, plaster, garść, opakowanie, puszka, pęczek, do smaku. Nic nie pasuje → zapis dosłowny.
- raw: dosłowny zapis linijki składnika z oryginału.
- tags: maks. 5, małymi literami (np. obiad, zupa, makaron, szybkie, wege, mięso, ryba, deser, dla dzieci).
- prep_minutes tylko jeśli podano, inaczej null.
- Przepis w innym języku przetłumacz na polski.`;

// ---------------------------------------------------------------------
// Widok listy
// ---------------------------------------------------------------------

function kcalBadge(r) {
  const n = recipeNutrition(r, cache.pm);
  if (!r.ingredients?.length) return null;
  return h(`span.kcal${n.complete ? '' : '.partial'}`, { title: n.complete ? '' : 'Niepełne: część składników bez kalorii' },
    `${n.complete ? '' : '≥ '}${fmt(n.perServing.kcal, 0)} kcal/porcja`);
}

function renderList() {
  const allTags = [...new Set(cache.recipes.flatMap((r) => r.tags || []))].sort((a, b) => a.localeCompare(b, 'pl'));
  const q = norm(search);
  let list = cache.recipes.slice();
  if (q) list = list.filter((r) => norm(r.name).includes(q) || (r.ingredients || []).some((i) => norm(i.name).includes(q)) || (r.tags || []).some((t) => t.includes(q)));
  if (tagFilter) list = list.filter((r) => (r.tags || []).includes(tagFilter));
  list.sort((a, b) => a.name.localeCompare(b.name, 'pl'));

  const searchIn = h('input', {
    type: 'search', value: search, placeholder: 'Szukaj: nazwa, składnik, tag…', 'aria-label': 'Szukaj przepisu',
    oninput: (e) => { search = e.target.value; const pos = e.target.selectionStart; paint(); const el = rootEl.querySelector('input[type=search]'); el?.focus(); el?.setSelectionRange(pos, pos); },
  });

  return h('div',
    h('div.page-head', h('h2', 'Przepisy'), h('p.muted', cache.recipes.length ? `${cache.recipes.length} w bazie` : 'Baza jest jeszcze pusta')),
    h('div.toolbar',
      h('button.btn.primary', { type: 'button', onclick: () => go('edit', null) }, icon('plus', 18), 'Przepis'),
      h('button.btn', { type: 'button', onclick: openImport }, 'Import z Gema'),
    ),
    cache.recipes.length ? searchIn : null,
    allTags.length ? h('div.chips.filters', allTags.map((t) => h('button.chip', { type: 'button', class: tagFilter === t ? 'on' : '', onclick: () => { tagFilter = tagFilter === t ? null : t; paint(); } }, t))) : null,
    list.length
      ? h('div.recipe-list', list.map((r) => h('button.recipe-card', { type: 'button', onclick: () => go('detail', r.id) },
          h('span.rc-name', r.name),
          h('span.rc-meta',
            r.type === 'thermo' ? h('span.badge.thermo', DEVICES[r.device] || 'Robot') : h('span.badge', 'ręcznie'),
            h('span', `${fmt(r.servings)} porc.`),
            r.prep_minutes ? h('span', `${r.prep_minutes} min`) : null,
            kcalBadge(r),
          ),
          r.tags?.length ? h('span.rc-tags', r.tags.join(' · ')) : null,
        )))
      : h('div.card.soon',
          h('p', cache.recipes.length ? 'Nic nie pasuje.' : 'Dodaj pierwszy przepis ręcznie albo wklej JSON z Gema.'),
          cache.recipes.length ? null : h('p.muted.small', 'Gem zamienia zdjęcie przepisu (z Lidlomixa, książki, kartki od babci) na gotowy JSON.'),
        ),
  );
}

// ---------------------------------------------------------------------
// Widok szczegółów
// ---------------------------------------------------------------------

function scaled(qty, k) {
  if (qty == null) return '';
  const v = qty * k;
  return fmt(v, v < 10 ? 2 : 0);
}

function renderDetail(r) {
  let servings = Number(r.servings) || 1;
  const body = h('div');
  const paintBody = () => {
    const k = servings / (Number(r.servings) || 1);
    const n = recipeNutrition(r, cache.pm);
    const groups = new Map();
    for (const i of r.ingredients || []) {
      const g = i.group || '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(i);
    }
    body.replaceChildren(
      h('section.card.nutri',
        h('div.nutri-main', h('b', `${n.complete ? '' : '≥ '}${fmt(n.perServing.kcal, 0)}`), h('span', 'kcal / porcja')),
        h('div.nutri-macros',
          h('span', h('b', fmt(n.perServing.protein)), ' g białka'),
          h('span', h('b', fmt(n.perServing.fat)), ' g tłuszczu'),
          h('span', h('b', fmt(n.perServing.carbs)), ' g węgl.'),
        ),
        n.missing.length ? h('details.missing',
          h('summary', `Niepełne: ${n.missing.length} skł. bez kalorii`),
          h('ul', n.missing.map((m) => h('li', `${cap(m.name)} — ${m.reason}`))),
          h('p.muted.small', 'Uzupełnisz w edycji przepisu (dopasuj produkt, podaj gramy) albo w Spiżarni.'),
        ) : null,
      ),
      h('section.card',
        h('h3', 'Składniki', h('small', `na ${fmt(servings)} porc.`)),
        [...groups].map(([g, items]) => [
          g ? h('h4.ing-group', g) : null,
          h('ul.ings', items.map((i) => h('li',
            h('span.ing-qty', [scaled(i.qty, k), i.unit].filter(Boolean).join(' ')),
            h('span.ing-name', cap(i.name), i.note ? h('small', ` (${i.note})`) : null),
          ))),
        ]),
      ),
    );
  };
  paintBody();

  const steps = (r.steps || []).filter(Boolean);
  return h('div.recipe-detail',
    h('button.back', { type: 'button', onclick: () => go('list') }, '‹ Przepisy'),
    h('div.page-head', h('h2', r.name),
      h('p.rc-meta',
        r.type === 'thermo' ? h('span.badge.thermo', DEVICES[r.device] || 'Robot') : h('span.badge', 'ręcznie'),
        r.prep_minutes ? h('span', `${r.prep_minutes} min`) : null,
        r.tags?.length ? h('span', r.tags.join(' · ')) : null,
      ),
    ),
    h('div.detail-bar',
      h('div.field', h('span', 'Porcje'), stepperNum(servings, (v) => { servings = v; paintBody(); })),
      h('button.btn.primary', { type: 'button', onclick: () => openAddToList(r, servings) }, icon('list', 18), 'Dodaj do listy'),
    ),
    body,
    r.type === 'thermo'
      ? h('section.card.soon', h('p', `Kroki są w ${DEVICES[r.device] || 'robocie'}.`), r.device_ref ? h('p.muted', `Szukaj: ${r.device_ref}`) : null)
      : steps.length ? h('section.card', h('h3', 'Przygotowanie'), h('ol.steps', steps.map((s) => h('li', s)))) : null,
    r.notes ? h('section.card', h('h3', 'Notatki'), h('p.pre', r.notes)) : null,
    r.source ? h('p.muted.small.center', `Źródło: ${r.source}`) : null,
    h('div.btn-row.detail-actions',
      h('button.btn', { type: 'button', onclick: () => go('edit', r.id) }, 'Edytuj'),
      h('button.btn.ghost.danger', {
        type: 'button',
        onclick: async () => {
          if (!confirm(`Usunąć przepis „${r.name}”?`)) return;
          await db.remove('recipes', r.id, app.hid);
          go('list');
          toast('Usunięto przepis', { action: 'Cofnij', onAction: () => db.save('recipes', { id: r.id, deleted_at: null }, app.hid) });
        },
      }, 'Usuń'),
    ),
  );
}

function stepperNum(value, onChange, min = 1, max = 40) {
  const out = h('output', fmt(value));
  const set = (v) => { value = Math.min(max, Math.max(min, v)); out.textContent = fmt(value); onChange(value); };
  return h('div.stepper',
    h('button', { type: 'button', 'aria-label': 'mniej', onclick: () => set(value - 1) }, '−'),
    out,
    h('button', { type: 'button', 'aria-label': 'więcej', onclick: () => set(value + 1) }, '+'),
  );
}

// ---------------------------------------------------------------------
// „Dodaj do listy” — odznacz to, co już jest w domu
// ---------------------------------------------------------------------

export function openAddToList(r, servings, extra = {}) {
  const k = servings / (Number(r.servings) || 1);
  const rows = (r.ingredients || []).map((i) => {
    const negligible = NEGLIGIBLE.includes(normUnit(i.unit));
    const p = i.product_id ? cache.pm.get(i.product_id) : null;
    const cb = h('input', { type: 'checkbox', checked: !negligible });
    const qty = i.qty == null ? '' : Math.round(i.qty * k * 100) / 100;
    const q = h('input', { type: 'number', inputMode: 'decimal', step: 'any', min: 0, value: qty, 'aria-label': 'Ilość' });
    const u = h('input', { value: negligible ? '' : i.unit || '', maxLength: 20, 'aria-label': 'Jednostka', list: 'units-add-dl' });
    const row = h('li.add-row', { class: cb.checked ? '' : 'off' },
      h('label.add-check', cb, h('span', cap(p?.name || i.name), i.note ? h('small', ` · ${i.note}`) : null)),
      h('div.add-qty', q, u),
    );
    cb.addEventListener('change', () => row.classList.toggle('off', !cb.checked));
    return { i, p, cb, q, u, row };
  });
  const setAll = (v) => rows.forEach((x) => { x.cb.checked = v; x.row.classList.toggle('off', !v); });
  const s = sheet('Dodaj do listy', [
    h('p.muted.small', `${r.name} · ${fmt(servings)} porc. Odznacz to, co już masz w domu. Ilości możesz poprawić.`),
    h('div.btn-row', h('button.chip', { type: 'button', onclick: () => setAll(true) }, 'Zaznacz wszystko'), h('button.chip', { type: 'button', onclick: () => setAll(false) }, 'Odznacz wszystko')),
    h('datalist', { id: 'units-add-dl' }, UNITS.map((x) => h('option', { value: x }))),
    h('ul.add-list', rows.map((x) => x.row)),
    h('div.btn-row.sheet-actions', h('button.btn.primary', {
      type: 'button',
      onclick: async () => {
        const chosen = rows.filter((x) => x.cb.checked);
        if (!chosen.length) { s.close(); return; }
        await addToList(chosen.map((x) => {
          const qty = x.q.value === '' ? null : Number(x.q.value);
          return {
            name: x.p?.name || x.i.name,
            product_id: x.p?.id || null,
            qty: qty > 0 ? qty : null,
            unit: x.u.value.trim() || null,
            note: x.i.note || undefined,
            source_recipe_id: r.id,
            source_plan_id: extra.planId || null,
          };
        }), app);
        s.close();
        toast(`Dodano na listę: ${chosen.length} poz.`);
      },
    }, 'Zatwierdź')),
  ]);
}

// ---------------------------------------------------------------------
// Edytor (nowy / edycja / po imporcie)
// ---------------------------------------------------------------------

function renderEditor(src) {
  const isNew = !src?.id;
  const r = src || { name: '', type: 'manual', servings: app.household?.default_servings || 2, ingredients: [], steps: [], tags: [] };

  const nameIn = h('input', { value: r.name || '', maxLength: 120, placeholder: 'np. Leczo z cukinią' });
  let type = r.type || 'manual';
  const devSel = h('select', Object.entries(DEVICES).map(([k, v]) => h('option', { value: k, selected: k === (r.device || 'lidlomix') }, v)));
  const devRef = h('input', { value: r.device_ref || '', maxLength: 200, placeholder: 'nazwa przepisu w robocie (opcjonalnie)' });
  const thermoBox = h('div.thermo-box', h('label.field', h('span', 'Robot'), devSel), h('label.field', h('span', 'Gdzie go znaleźć'), devRef));
  const stepsIn = h('textarea', { rows: 7, value: (r.steps || []).join('\n'), placeholder: 'Każdy krok w nowej linii.\nPokrój cebulę.\nZeszklij na oleju…' });
  const stepsBox = h('label.field', h('span', 'Przygotowanie — każdy krok w nowej linii'), stepsIn);
  const servingsIn = h('input', { type: 'number', inputMode: 'decimal', min: 1, step: 'any', value: r.servings ?? '' });
  const timeIn = h('input', { type: 'number', inputMode: 'numeric', min: 0, value: r.prep_minutes ?? '', placeholder: 'min' });
  const tagsIn = h('input', { value: (r.tags || []).join(', '), placeholder: 'obiad, szybkie, dla dzieci' });
  const notesIn = h('textarea', { rows: 3, value: r.notes || '', placeholder: 'Notatki, zamienniki, porady' });
  const sourceIn = h('input', { value: r.source || '', maxLength: 200, placeholder: 'np. kartka od babci, link' });

  const seg = h('div.seg',
    h('button', { type: 'button', 'data-t': 'manual' }, 'Ręcznie'),
    h('button', { type: 'button', 'data-t': 'thermo' }, 'Z robota'),
  );
  const paintType = () => {
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.t === type));
    thermoBox.hidden = type !== 'thermo';
    stepsBox.hidden = type === 'thermo';
  };
  seg.addEventListener('click', (e) => { if (e.target.dataset.t) { type = e.target.dataset.t; paintType(); } });
  paintType();

  // składniki
  const ingWrap = h('div.ing-edit');
  const rows = [];
  const productNames = h('datalist', { id: 'prod-dl' });
  const paintProductNames = () => productNames.replaceChildren(...cache.products.map((p) => h('option', { value: p.name })));
  paintProductNames();

  function addRow(i = {}) {
    const row = {
      id: i.id || crypto.randomUUID(),
      product_id: i.product_id || null,
      raw: i.raw || null,
      group: i.group || null,
      name: h('input', { value: i.name || '', placeholder: 'składnik', list: 'prod-dl', 'aria-label': 'Składnik' }),
      qty: h('input', { type: 'number', inputMode: 'decimal', step: 'any', min: 0, value: i.qty ?? '', placeholder: 'ilość', 'aria-label': 'Ilość' }),
      unit: h('input', { value: i.unit || '', placeholder: 'jedn.', list: 'units-dl2', 'aria-label': 'Jednostka' }),
      note: h('input', { value: i.note || '', placeholder: 'dopisek (np. drobno pokrojona)', maxLength: 120 }),
      grams: h('input', { type: 'number', inputMode: 'decimal', step: 'any', min: 0, value: i.grams_override ?? '', placeholder: 'g ≈ (opc.)' }),
      status: h('div.ing-status'),
    };
    row.name.addEventListener('change', () => { row.product_id = null; rematch(row, true); });
    row.unit.addEventListener('change', () => paintStatus(row));
    row.qty.addEventListener('input', () => paintStatus(row));
    row.el = h('div.ing-row',
      h('div.ing-top', row.name, h('button.icon-btn', { type: 'button', 'aria-label': 'Usuń składnik', onclick: () => { rows.splice(rows.indexOf(row), 1); row.el.remove(); } }, '×')),
      h('div.ing-mid', row.qty, row.unit, h('label.grams', row.grams, h('span', 'g ≈'))),
      row.note,
      row.raw ? h('small.muted.raw', `oryginał: ${row.raw}`) : null,
      row.status,
    );
    rows.push(row);
    ingWrap.append(row.el);
    rematch(row, false);
    return row;
  }

  function rematch(row, fromName) {
    if (!row.product_id || fromName) {
      const m = matchProduct(row.name.value, cache.products);
      row.product_id = m.product?.id || null;
      if (m.note && !row.note.value) {
        row.note.value = m.note;
        row.name.value = m.product.name; // „mleko bez laktozy” → „mleko” + dopisek
      }
    }
    paintStatus(row);
  }

  function paintStatus(row) {
    const p = row.product_id ? cache.pm.get(row.product_id) : null;
    const name = row.name.value.trim();
    if (!name) { row.status.replaceChildren(); return; }
    const unit = normUnit(row.unit.value);
    if (!p && NEGLIGIBLE.includes(unit)) { row.status.replaceChildren(h('span.st.muted', 'do smaku — pomijane w kaloriach')); return; }
    if (!p) {
      row.status.replaceChildren(h('span.st.warn', '⚠ brak w Spiżarni'),
        h('button.link-btn', { type: 'button', onclick: () => openProductEditor(name.toLowerCase(), app) }, 'Dodaj produkt'));
      return;
    }
    const parts = [h('span.st.ok', `✓ ${cap(p.name)}`)];
    if (p.kcal == null) parts.push(h('span.st.warn', 'bez kalorii'), h('button.link-btn', { type: 'button', onclick: () => openProductEditor(p.name, app) }, 'Uzupełnij'));
    else if (!NEGLIGIBLE.includes(unit) && row.qty.value !== '' && !(Number(row.grams.value) > 0)) {
      if (baseAmount(1, unit || 'szt', p) == null) parts.push(h('span.st.warn', `ile waży 1 ${unit || 'szt'}? wpisz gramy`));
    }
    parts.push(h('button.link-btn', { type: 'button', onclick: () => { row.product_id = null; row.name.focus(); paintStatus(row); } }, 'zmień'));
    row.status.replaceChildren(...parts);
  }

  editorRefresh = async () => {
    await load();
    paintProductNames();
    rows.forEach((row) => rematch(row, false));
  };

  for (const i of r.ingredients || []) addRow(i);
  if (!rows.length) { addRow(); addRow(); addRow(); }

  const msg = h('p.msg.err');

  async function save() {
    msg.textContent = '';
    const name = nameIn.value.trim();
    const servings = Number(servingsIn.value);
    const ingredients = rows.map((row) => {
      const qty = row.qty.value === '' ? null : Number(row.qty.value);
      const g = Number(row.grams.value);
      return {
        id: row.id,
        group: row.group,
        name: row.name.value.trim().toLowerCase(),
        product_id: row.product_id,
        qty: qty > 0 ? qty : null,
        unit: row.unit.value.trim() || null,
        note: row.note.value.trim() || null,
        raw: row.raw,
        grams_override: g > 0 ? g : null,
      };
    }).filter((i) => i.name);
    const steps = type === 'manual' ? stepsIn.value.split('\n').map((s) => s.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean) : [];

    if (!name) return fail('Podaj nazwę przepisu.', nameIn);
    if (!(servings > 0)) return fail('Podaj liczbę porcji.', servingsIn);
    if (!ingredients.length) return fail('Dodaj przynajmniej jeden składnik.');
    if (type === 'manual' && !steps.length) return fail('Przepis ręczny potrzebuje kroków przygotowania (albo wybierz „Z robota”).', stepsIn);

    const saved = await db.save('recipes', {
      ...(isNew ? {} : { id: r.id }),
      name: name.slice(0, 120),
      type,
      device: type === 'thermo' ? devSel.value : null,
      device_ref: type === 'thermo' ? devRef.value.trim() || null : null,
      servings,
      prep_minutes: Number(timeIn.value) > 0 ? Math.round(Number(timeIn.value)) : null,
      tags: tagsIn.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 8),
      ingredients,
      steps,
      notes: notesIn.value.trim() || null,
      source: sourceIn.value.trim() || null,
    }, app.hid);
    toast(isNew ? 'Przepis zapisany' : 'Zapisano zmiany');
    go('detail', saved.id);
  }

  function fail(text, el) {
    msg.textContent = text;
    el?.focus();
    msg.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  return h('div.recipe-edit',
    h('button.back', { type: 'button', onclick: () => (isNew ? go('list') : go('detail', r.id)) }, isNew ? '‹ Anuluj' : '‹ Wróć bez zapisu'),
    h('div.page-head', h('h2', isNew ? (src ? 'Sprawdź import' : 'Nowy przepis') : 'Edycja przepisu'),
      src && isNew ? h('p.muted', 'Sprawdź dopasowanie składników do Spiżarni i zapisz.') : null),
    h('section.card',
      h('label.field', h('span', 'Nazwa'), nameIn),
      h('div.field', h('span', 'Rodzaj'), seg),
      thermoBox,
      h('div.row2', h('label.field', h('span', 'Porcje'), servingsIn), h('label.field', h('span', 'Czas (min)'), timeIn)),
      h('label.field', h('span', 'Tagi (po przecinku)'), tagsIn),
    ),
    h('section.card',
      h('h3', 'Składniki'),
      h('p.muted.small', 'Jednostki jak w przepisie. Pole „g ≈” wypełnij tylko, gdy kalorii nie da się policzyć (np. „2 garście”).'),
      productNames,
      h('datalist', { id: 'units-dl2' }, UNITS.map((x) => h('option', { value: x }))),
      ingWrap,
      h('button.btn.ghost.full', { type: 'button', onclick: () => addRow().name.focus() }, icon('plus', 16), 'Składnik'),
    ),
    h('section.card', stepsBox, h('label.field', h('span', 'Notatki'), notesIn), h('label.field', h('span', 'Źródło'), sourceIn)),
    msg,
    h('div.btn-row.sticky-save', h('button.btn.primary.full', { type: 'button', onclick: save }, 'Zapisz przepis')),
  );
}

// ---------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------

function openImport() {
  const ta = h('textarea', { rows: 9, placeholder: 'Wklej tutaj odpowiedź Gema (JSON)…', spellcheck: false, class: 'mono' });
  const msg = h('p.msg.err');
  const s = sheet('Import z Gema', [
    h('ol.small.howto',
      h('li', 'W Gemini otwórz swojego Gema „Chef – przepisy” i wrzuć zdjęcie przepisu.'),
      h('li', 'Odpowiedz na jego pytania (jeśli zada), skopiuj JSON.'),
      h('li', 'Wklej poniżej i sprawdź dopasowanie składników.'),
    ),
    ta,
    msg,
    h('div.btn-row.sheet-actions',
      h('button.btn.ghost', {
        type: 'button',
        onclick: async () => { try { await navigator.clipboard.writeText(GEM_PROMPT); toast('Skopiowano instrukcję dla Gema'); } catch { toast('Nie udało się skopiować'); } },
      }, 'Kopiuj instrukcję Gema'),
      h('button.btn.primary', {
        type: 'button',
        onclick: () => {
          try {
            const r = parseRecipeJson(ta.value);
            if (!r.servings) r.servings = Number(app.household?.default_servings) || 2;
            s.close();
            go('edit', null, r);
          } catch (e) { msg.textContent = e.message; }
        },
      }, 'Dalej'),
    ),
  ]);
  setTimeout(() => ta.focus(), 250);
}

// ---------------------------------------------------------------------
// Nawigacja wewnątrz zakładki
// ---------------------------------------------------------------------

function go(name, id = null, draft = null) {
  view = { name, id, draft };
  editorRefresh = null;
  paint();
  window.scrollTo({ top: 0 });
}

function paint() {
  if (!rootEl) return;
  let node;
  if (view.name === 'detail') {
    const r = cache.recipes.find((x) => x.id === view.id);
    node = r ? renderDetail(r) : renderList();
  } else if (view.name === 'edit') {
    node = renderEditor(view.draft || cache.recipes.find((x) => x.id === view.id) || null);
  } else node = renderList();
  rootEl.replaceChildren(node);
}

let redrawTimer = null;
window.addEventListener('chef:data', (e) => {
  if (!rootEl?.isConnected || !['recipes', 'products'].includes(e.detail.table)) return;
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(async () => {
    if (view.name === 'edit') { editorRefresh?.(); return; } // nie kasuj tego, co wpisujesz
    if (document.querySelector('.sheet-back')) { await load(); return; }
    await load();
    paint();
  }, 120);
});

export const przepisy = {
  tables: [],
  async render(a) {
    app = a;
    if (!rootEl) rootEl = h('div.recipes');
    await load();
    if (view.name !== 'edit') paint();
    else if (!rootEl.firstChild) paint();
    return rootEl;
  },
};

// Z innych ekranów (np. grafik): ustaw kontekst i otwórz okno „Dodaj do listy”
export async function openAddToListFor(r, servings, ctx, extra = {}) {
  app = ctx;
  await load();
  openAddToList(r, servings, extra);
}
