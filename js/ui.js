// =====================================================================
// Drobne narzędzia interfejsu (bez frameworka)
// =====================================================================

// h('div.card', {onclick}, 'tekst', child) → element
export function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'class') el.className += ' ' + v;
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function icon(name, size = 22) {
  const span = document.createElement('span');
  span.className = 'ico';
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  return span;
}

const S = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
export const ICONS = {
  week: `<rect x="3.5" y="5" width="17" height="15" rx="2" ${S}/><path d="M3.5 9.5h17M8 3v4M16 3v4" ${S}/><path d="M7.5 13h2M11 13h2M14.5 13h2M7.5 16.5h2M11 16.5h2" ${S}/>`,
  book: `<path d="M5 4.5h10.5a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z" ${S}/><path d="M5 17a3 3 0 0 1 3-3h10.5" ${S}/><path d="M9 8h6" ${S}/>`,
  list: `<path d="M9 6.5h11M9 12h11M9 17.5h11" ${S}/><path d="m3.5 6.5 1.3 1.3L7 5.5M3.5 12l1.3 1.3L7 11" ${S}/><circle cx="5" cy="17.5" r="1.2" ${S}/>`,
  pantry: `<path d="M7 3.5h10M8 3.5v2.2a3 3 0 0 1-1 2.2A4 4 0 0 0 5.5 11v7.5A2 2 0 0 0 7.5 20.5h9a2 2 0 0 0 2-2V11A4 4 0 0 0 17 7.9a3 3 0 0 1-1-2.2V3.5" ${S}/><path d="M5.5 12.5h13M5.5 17h13" ${S}/>`,
  home: `<path d="M4 11 12 4l8 7" ${S}/><path d="M6 9.5V20h12V9.5" ${S}/><path d="M10 20v-5h4v5" ${S}/>`,
  copy: `<rect x="8" y="8" width="12" height="12" rx="2" ${S}/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" ${S}/>`,
  refresh: `<path d="M20 11a8 8 0 0 0-14.6-4.5M4 13a8 8 0 0 0 14.6 4.5" ${S}/><path d="M4 4v3.5h3.5M20 20v-3.5h-3.5" ${S}/>`,
  cloud: `<path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 9.6 4.5 4.5 0 0 0 7 18.5z" ${S}/>`,
  cloudOff: `<path d="M7 18.5h10M17.6 10.55A6 6 0 0 0 9 6.3M6.1 9.6A4.5 4.5 0 0 0 7 18.5M3 3l18 18" ${S}/>`,
  plus: `<path d="M12 5v14M5 12h14" ${S}/>`,
};

export function chefHat(size = 34) {
  const span = document.createElement('span');
  span.className = 'hat';
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
    <path d="M18 40c-6.5-1.5-11-7-11-13.5C7 19 13 13 20.5 13c1.5 0 3 .3 4.3.7C27 9 31.2 6 36 6c5.6 0 10.3 3.8 11.6 9 .8-.2 1.6-.3 2.4-.3 6.6 0 11 5.4 11 11.8 0 6.6-4.6 12.2-11 13.5"
      fill="#fffdf7" stroke="#3b3128" stroke-width="3" stroke-linejoin="round"/>
    <path d="M18 38.5h32V54a3 3 0 0 1-3 3H21a3 3 0 0 1-3-3z" fill="#fffdf7" stroke="#3b3128" stroke-width="3" stroke-linejoin="round"/>
    <path d="M18 47h32" stroke="#e98b8b" stroke-width="3"/>
    <path d="M27 30c0-3 2-5 4-6" stroke="#3b3128" stroke-width="2.5" stroke-linecap="round" fill="none" opacity=".35"/>
  </svg>`;
  return span;
}

// Panel wysuwany od dołu (zamiast okienek). Zwraca { close, el }.
export function sheet(title, body, { onClose } = {}) {
  const back = h('div.sheet-back');
  const close = () => {
    if (!back.isConnected) return;
    back.classList.remove('open');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => back.remove(), 220);
    onClose?.();
  };
  const onKey = (e) => e.key === 'Escape' && close();
  const panel = h('div.sheet', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div.sheet-grip'),
    h('div.sheet-head', h('h3', title), h('button.x', { type: 'button', 'aria-label': 'Zamknij', onclick: close }, '×')),
    h('div.sheet-body', body),
  );
  back.append(panel);
  back.addEventListener('click', (e) => e.target === back && close());
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  requestAnimationFrame(() => back.classList.add('open'));
  return { close, el: panel };
}

let toastTimer = null;
export function toast(text, { action, onAction, ms = 3500 } = {}) {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status' });
    document.body.append(el);
  }
  el.replaceChildren(...[h('span', text), action ? h('button', { onclick: () => { onAction?.(); el.classList.remove('show'); } }, action) : null].filter(Boolean));
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

export function fmtAgo(iso) {
  if (!iso) return 'jeszcze nie';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 10) return 'przed chwilą';
  if (s < 60) return `${s} s temu`;
  if (s < 3600) return `${Math.round(s / 60)} min temu`;
  if (s < 86400) return `${Math.round(s / 3600)} h temu`;
  return new Date(iso).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' });
}

// Komunikaty błędów z Supabase/Postgresa po polsku
export function errText(e) {
  const m = e?.message || String(e || '');
  const map = {
    'Invalid login credentials': 'Nieprawidłowy e-mail lub hasło.',
    'Email not confirmed': 'Potwierdź adres e-mail — sprawdź skrzynkę (także spam).',
    'User already registered': 'Konto z tym adresem już istnieje — zaloguj się.',
    'Password should be at least 6 characters': 'Hasło musi mieć co najmniej 6 znaków.',
    'Failed to fetch': 'Brak połączenia z internetem.',
  };
  for (const [k, v] of Object.entries(map)) if (m.includes(k)) return v;
  return m;
}
