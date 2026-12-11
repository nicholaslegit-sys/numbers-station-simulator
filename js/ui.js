// Small DOM helpers shared by the views.

import { escapeHtml, pad2 } from './core/util.js';
import { state } from './store.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
export const esc = escapeHtml;

export function html(strings, ...values) {
  return strings.reduce((out, s, i) => out + s + (i < values.length ? renderValue(values[i]) : ''), '');
}
function renderValue(v) {
  if (v == null || v === false) return '';
  if (Array.isArray(v)) return v.map(renderValue).join('');
  if (v && v.__raw) return v.__raw;
  return escapeHtml(v);
}
/** Mark a string as already-safe HTML. */
export const raw = (s) => ({ __raw: String(s) });

export function fmtUTC(ms, withDate = false) {
  const d = new Date(ms);
  const t = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
  return withDate ? `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${t}` : t;
}

export function fmtLocal(ms, withDay = false) {
  const opts = { hour: '2-digit', minute: '2-digit' };
  if (withDay) opts.weekday = 'short';
  return new Date(ms).toLocaleString(undefined, opts);
}

export function fmtDayHeading(ms) {
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}

export function fmtKhz(f) {
  if (f == null) return '—';
  return Number.isInteger(f) ? String(f) : f.toFixed(1);
}

export function toast(message, kind = 'info', ms = 4200) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
}

/**
 * Show a modal dialog. `body` is HTML. Returns the dialog element.
 * Buttons with [data-close] close it; forms submit to onSubmit(formData, dialog).
 */
export function modal(title, body, { onSubmit, wide = false, onClose } = {}) {
  const dlg = $('#modal');
  dlg.className = wide ? 'wide' : '';
  dlg.innerHTML = `<div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">×</button></div><div class="modal-body">${body}</div>`;
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dlg.close()));
  const form = dlg.querySelector('form');
  if (form && onSubmit) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const keep = await onSubmit(new FormData(form), dlg, e.submitter);
        if (keep !== true) dlg.close();
      } catch (err) {
        const out = form.querySelector('.form-error') || form.appendChild(Object.assign(document.createElement('p'), { className: 'form-error' }));
        out.textContent = err.message;
      }
    });
  }
  dlg.onclose = () => { onClose?.(); };
  if (!dlg.open) dlg.showModal();
  const first = dlg.querySelector('[autofocus]') || dlg.querySelector('input, select, textarea, button:not([data-close])');
  first?.focus();
  return dlg;
}

export function download(filename, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

export async function copyText(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast('Copy is blocked here. Select the text and copy it by hand.', 'error');
  }
}

export function readFile(accept) {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept });
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      resolve(f ? await f.text() : null);
    });
    input.click();
  });
}

export const isUtcFirst = () => true;
export const showLocal = () => state.settings.showLocal;
