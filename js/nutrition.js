// =====================================================================
// Kalorie i makro — liczone deterministycznie, bez AI.
// Produkt ma wartości na 100 g (base_unit='g') albo 100 ml (base_unit='ml').
// Kolejność przeliczania ilości z przepisu na gramy/ml produktu:
//   1. przelicznik produktu (unit_grams), np. {"szt":150,"łyżka":15}
//   2. jednostki wagi (g, dag, kg)
//   3. miary objętości (ml, l, łyżka, łyżeczka, szklanka) + gęstość produktu
// =====================================================================

export const MASS = { g: 1, dag: 10, kg: 1000 };
export const VOLUME = { ml: 1, l: 1000, 'łyżka': 15, 'łyżeczka': 5, 'szklanka': 250 };
// Ilości pomijalne kalorycznie — nie psują kompletności wyliczenia
export const NEGLIGIBLE = ['do smaku', 'szczypta', 'opcjonalnie'];

const ALIASES = {
  gr: 'g', gram: 'g', gramy: 'g', dkg: 'dag', kilo: 'kg',
  litr: 'l', litry: 'l',
  łyżki: 'łyżka', łyżek: 'łyżka', 'łyż.': 'łyżka',
  łyżeczki: 'łyżeczka', łyżeczek: 'łyżeczka', 'łyżecz.': 'łyżeczka',
  szklanki: 'szklanka', szklanek: 'szklanka',
  sztuka: 'szt', sztuki: 'szt', sztuk: 'szt', 'szt.': 'szt',
  ząbki: 'ząbek', ząbków: 'ząbek',
  plastry: 'plaster', plastrów: 'plaster',
  garście: 'garść', garści: 'garść',
  szczypty: 'szczypta', szczypt: 'szczypta',
};

export function normUnit(u) {
  if (!u) return '';
  const x = String(u).trim().toLowerCase();
  return ALIASES[x] || x;
}

// Ilość w jednostce bazowej produktu (g lub ml). null = nie da się przeliczyć.
export function baseAmount(qty, unit, product, gramsOverride) {
  if (!product) return null;
  const density = Number(product.density) || null;
  const toBaseFromGrams = (g) => (product.base_unit === 'ml' ? (density ? g / density : null) : g);
  const toBaseFromMl = (ml) => (product.base_unit === 'ml' ? ml : density ? ml * density : null);

  if (gramsOverride > 0) return toBaseFromGrams(Number(gramsOverride));
  if (qty == null || qty === '') return null;
  const q = Number(qty);
  const u = normUnit(unit);
  const ug = product.unit_grams || {};

  if (ug[u] > 0) return toBaseFromGrams(q * ug[u]);
  if (MASS[u]) return toBaseFromGrams(q * MASS[u]);
  if (VOLUME[u]) {
    const ml = q * VOLUME[u];
    // płyny podane w ml/l przy produkcie liczonym w gramach: zakładamy gęstość ≈ 1
    if (product.base_unit !== 'ml' && !density && (u === 'ml' || u === 'l')) return ml;
    return toBaseFromMl(ml);
  }
  if (!u && product.base_unit) return null;
  return null;
}

export function macrosFor(amountBase, product) {
  const k = amountBase / 100;
  return {
    kcal: (Number(product.kcal) || 0) * k,
    protein: (Number(product.protein) || 0) * k,
    fat: (Number(product.fat) || 0) * k,
    carbs: (Number(product.carbs) || 0) * k,
  };
}

// Przepis → suma i na porcję; missing = składniki, których nie dało się policzyć
export function recipeNutrition(recipe, productsById) {
  const total = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
  const missing = [];
  for (const ing of recipe.ingredients || []) {
    const unit = normUnit(ing.unit);
    if (NEGLIGIBLE.includes(unit) && !(ing.grams_override > 0)) continue;
    const p = ing.product_id ? productsById.get(ing.product_id) : null;
    if (!p) { missing.push({ name: ing.name, reason: 'brak produktu w Spiżarni' }); continue; }
    if (p.kcal == null) { missing.push({ name: ing.name, reason: 'produkt bez kalorii' }); continue; }
    const amount = baseAmount(ing.qty, ing.unit, p, ing.grams_override);
    if (amount == null) {
      missing.push({ name: ing.name, reason: ing.qty == null ? 'brak ilości' : `nie wiem, ile waży „${ing.unit || 'szt'}”` });
      continue;
    }
    const m = macrosFor(amount, p);
    for (const k in total) total[k] += m[k];
  }
  const servings = Number(recipe.servings) || 1;
  const perServing = Object.fromEntries(Object.entries(total).map(([k, v]) => [k, v / servings]));
  return { total, perServing, missing, complete: missing.length === 0 };
}
