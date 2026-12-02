// =====================================================================
// ASYSTENT GRAFIKU (AI) — szkic w telefonie, nic nie trafia do grafiku bez „Zatwierdź”
// Telefon → Edge Function „plan-week” → Gemini. Klucza AI w aplikacji nie ma.
// ctx (z week.js): { app, plan(), recipes(), products(), kcal(recipeId), nextSort(date,slot),
//                    defaultServings(aud), slots(), onSaved(rows) }
// =====================================================================
import * as db from './db.js';
import { h, toast, sheet } from './ui.js';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
const mondayOf = (d) => addDays(d, -((d.getDay() + 6) % 7));
const dayLabel = (s) => { const d = parseYmd(s); return `${d.toLocaleDateString('pl-PL', { weekday: 'long' })} ${d.getDate()}.${pad(d.getMonth() + 1)}`; };
const AUD = { all: 'wszyscy', adults: 'dorośli', kids: 'dzieci' };

async function callPlanner(ctx, payload) {
  const { app } = ctx;
  const { data, error } = await app.sb.functions.invoke('plan-week', { body: payload });
  if (error) {
    let msg = error.message;
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; } catch {}
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export function openPlanner(ctx) {
  const { app } = ctx;
  if (!navigator.onLine) { toast('Asystent działa tylko z internetem'); return; }

  let range = 'this';          // this | next | both
  let draft = null;            // [{date, slot, recipe_id, custom_text, audience, cook_days, why}]
  let aiMessage = '';
  let busy = false;
  let fillMode = 'empty';      // empty | add
  let lastRequest = '';

  const reqIn = h('textarea', {
    rows: 4, maxLength: 2000,
    placeholder: 'np. W lodówce mam kurczaka i cukinię. W środę mało czasu. Chcę 3 dni pod rząd ten sam obiad.',
  });
  const refineIn = h('input', { maxLength: 500, placeholder: 'Poproś o zmianę, np. „w czwartek coś bez mięsa”' });
  const rangeBox = h('div.seg');
  const draftBox = h('div.ai-draft');
  const msg = h('p.msg');
  const goBtn = h('button.btn.primary', { type: 'button', onclick: () => run(false) }, 'Zaproponuj grafik');

  function dates() {
    const mon = mondayOf(new Date());
    const n = range === 'both' ? 14 : 7;
    const start = range === 'next' ? addDays(mon, 7) : mon;
    return Array.from({ length: n }, (_, i) => ymd(addDays(start, i))).filter((d) => d >= ymd(new Date()));
  }

  function paintRange() {
    rangeBox.replaceChildren(...[['this', 'Ten tydzień'], ['next', 'Przyszły'], ['both', 'Oba']].map(([k, label]) =>
      h('button', { type: 'button', class: range === k ? 'on' : '', onclick: () => { range = k; paintRange(); } }, label)));
  }

  function titleOf(e) {
    const r = e.recipe_id ? ctx.recipes().find((x) => x.id === e.recipe_id) : null;
    return r?.name || e.custom_text || 'Danie';
  }

  function paintDraft() {
    if (!draft) { draftBox.replaceChildren(); return; }
    const byDate = new Map();
    for (const e of draft) { if (!byDate.has(e.date)) byDate.set(e.date, []); byDate.get(e.date).push(e); }
    const days = [...byDate.keys()].sort();
    const existing = ctx.plan();
    draftBox.replaceChildren(...[
      aiMessage ? h('p.ai-msg', aiMessage) : null,
      draft.length ? null : h('p.muted', 'Asystent nie zaproponował żadnych pozycji. Zmień opis i spróbuj ponownie.'),
      ...days.map((date) => h('section.ai-day',
        h('h4', dayLabel(date)),
        ...byDate.get(date).map((e) => {
          const k = e.recipe_id ? ctx.kcal(e.recipe_id) : null;
          const busySlot = existing.some((x) => x.date === date && x.slot === e.slot);
          return h('div.ai-card', { class: e.recipe_id ? '' : 'custom' },
            h('div.ai-card-main',
              h('b', titleOf(e)),
              h('small', ` · ${e.slot}${e.audience !== 'all' ? ' · ' + AUD[e.audience] : ''}${e.cook_days > 1 ? ` · ${e.cook_days} dni (resztki)` : ''}${k ? ' · ' + k : ''}`),
              e.why ? h('p.muted.small', e.why) : null,
              busySlot ? h('p.muted.small', 'W grafiku jest już wpis na tę porę.') : null),
            h('button.btn.ghost.sm', { type: 'button', 'aria-label': 'Usuń z szkicu', onclick: () => { draft = draft.filter((x) => x !== e); paintDraft(); } }, '✕'));
        }))),
      draft.length ? h('div.ai-refine', refineIn,
        h('button.btn', { type: 'button', onclick: () => run(true) }, 'Zmień')) : null,
      draft.length ? h('div.field', h('span', 'Zatwierdzanie'),
        h('div.seg', ...[['empty', 'Tylko puste pory'], ['add', 'Dodaj obok istniejących']].map(([k, label]) =>
          h('button', { type: 'button', class: fillMode === k ? 'on' : '', onclick: (ev) => {
            fillMode = k; ev.target.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === ev.target));
          } }, label)))) : null,
      draft.length ? h('div.btn-row.sheet-actions', h('button.btn.primary', { type: 'button', onclick: approve }, `Zatwierdź (${draft.length})`)) : null,
    ].filter(Boolean));
  }

  async function run(refine) {
    if (busy) return;
    if (!navigator.onLine) { msg.textContent = 'Brak internetu.'; return; }
    const request = refine ? refineIn.value.trim() : reqIn.value.trim();
    if (refine && !request) { msg.textContent = 'Napisz, co zmienić.'; return; }
    busy = true; msg.textContent = ''; goBtn.disabled = true;
    draftBox.replaceChildren(h('p.muted', 'Asystent układa grafik… to potrwa kilka sekund.'));

    const ds = dates();
    const today = ymd(new Date());
    const rs = ctx.recipes();
    const recent = ctx.plan()
      .filter((e) => e.date >= ymd(addDays(new Date(), -21)) && e.date < ds[0])
      .map((e) => ({ date: e.date, slot: e.slot, title: e.recipe_id ? rs.find((r) => r.id === e.recipe_id)?.name : e.custom_text }))
      .filter((e) => e.title && !e.leftover);
    const existing = ctx.plan().filter((e) => ds.includes(e.date)).map((e) => ({
      date: e.date, slot: e.slot, title: e.recipe_id ? rs.find((r) => r.id === e.recipe_id)?.name : e.custom_text,
    }));
    try {
      const out = await callPlanner(ctx, {
        household_id: app.hid, today, dates: ds, slots: ctx.slots(),
        adults: app.household?.adults, kids: app.household?.kids,
        preferences: app.household?.ai_preferences || '',
        request: refine ? `${lastRequest}\n\nPOPRAWKA DO SZKICU: ${request}` : request,
        recent, existing,
        draft: refine ? draft : null,
        recipes: rs.map((r) => ({ id: r.id, name: r.name, servings: r.servings, kcal: ctx.kcalNum(r.id), main: (r.ingredients || []).map((i) => i.name) })),
      });
      if (!refine) lastRequest = request; else refineIn.value = '';
      draft = out.entries; aiMessage = out.message || '';
    } catch (e) {
      msg.textContent = `Nie udało się: ${e.message}`;
      if (!refine) draft = null;
    } finally {
      busy = false; goBtn.disabled = false; paintDraft();
    }
  }

  async function approve() {
    const existing = ctx.plan();
    const saved = [];
    let skipped = 0;
    for (const e of [...draft].sort((a, b) => a.date.localeCompare(b.date))) {
      if (fillMode === 'empty' && existing.some((x) => x.date === e.date && x.slot === e.slot)) { skipped++; continue; }
      const servings = ctx.defaultServings(e.audience) * e.cook_days;
      const base = { slot: e.slot, audience: e.audience, note: null };
      const cook = await db.save('meal_plan', {
        ...base, date: e.date, sort: await ctx.nextSort(e.date, e.slot), servings,
        recipe_id: e.recipe_id, custom_text: e.custom_text, leftover_of: null,
      }, app.hid);
      ctx.pushPlan(cook); saved.push(cook);
      for (let i = 1; i < e.cook_days; i++) {
        const dt = ymd(addDays(parseYmd(e.date), i));
        const row = await db.save('meal_plan', {
          ...base, date: dt, sort: await ctx.nextSort(dt, e.slot), servings: null,
          recipe_id: e.recipe_id, custom_text: e.custom_text, leftover_of: cook.id,
        }, app.hid);
        ctx.pushPlan(row); saved.push(row);
      }
    }
    s.close();
    ctx.onSaved(saved, skipped);
  }

  paintRange(); paintDraft();
  const s = sheet('Zaplanuj z AI', [
    h('p.muted.small', 'Asystent zna Wasze przepisy i „Upodobania domu”. Dostaniesz szkic — nic nie zmieni się w grafiku, dopóki nie zatwierdzisz.'),
    h('div.field', h('span', 'Na jaki okres'), rangeBox),
    h('label.field', h('span', 'Co ma uwzględnić? (opcjonalnie)'), reqIn),
    h('div.btn-row', goBtn),
    msg, draftBox,
  ]);
}
