import { h, icon } from './dom.js';
import { play } from './audio.js';

let toastHost;
export function toast(message, tone = 'info') {
  toastHost ??= document.getElementById('toasts');
  // Open dialogs are drawn above everything else, so follow them.
  (/** @type {any} */ ([...document.querySelectorAll('dialog[open]')].at(-1)) ?? document.body).append(toastHost);
  const el = h(`div.toast.${tone}`, message);
  toastHost.append(el);
  while (toastHost.children.length > 3) toastHost.firstChild.remove();
  setTimeout(() => el.remove(), tone === 'error' ? 5000 : 3000);
}

/** @param {{ title: string, body: any, className?: string, onClose?: () => void }} options */
export function openDialog({ title, body, className = '', onClose }) {
  const close = () => dialog.close();
  const id = `dialog-${Math.random().toString(36).slice(2)}`;
  const dialog = h('dialog', { class: className, 'aria-labelledby': id },
    h('div.dialog-body',
      h('header.dialog-head', h('h2', { id }, title), h('button.icon-button', { type: 'button', 'aria-label': 'Close', onclick: close }, icon('close'))),
      typeof body === 'function' ? body(close) : body));
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
  dialog.addEventListener('close', () => {
    const host = document.getElementById('toasts');
    if (host && dialog.contains(host)) document.body.append(host);
    dialog.remove(); onClose?.();
  });
  document.body.append(dialog);
  dialog.showModal();
  return { el: dialog, close };
}
export const closeDialogs = () => document.querySelectorAll('dialog[open]').forEach((d) => /** @type {any} */ (d).close());

/** A button that cannot be pressed twice and reports its own failure. */
export function actionButton(label, className, action) {
  const button = h(`button.button.${className}`, { type: 'button' }, label);
  button.addEventListener('click', () => run(button, action));
  return button;
}
export async function run(button, action) {
  if (button.disabled) return;
  const slot = button.closest('form, .dialog-body, .panel')?.querySelector('.form-error');
  if (slot) slot.textContent = '';
  button.disabled = true; button.classList.add('busy'); play('tap');
  try { await action(); } catch (error) {
    if (!error.kind) console.error(error);
    const message = error.kind ? error.message : 'Something went wrong. Try again.';
    if (slot) slot.textContent = message; else toast(message, 'error');
  } finally { button.disabled = false; button.classList.remove('busy'); }
}
export const formError = () => h('p.form-error', { role: 'alert' });

/** @param {any[]} children @param {{ submit: string, onSubmit: (form: any) => any }} options */
export function form(children, { submit, onSubmit }) {
  const button = h('button.button.primary', { type: 'submit' }, submit);
  const el = h('form', { novalidate: true }, children, formError(), button);
  el.addEventListener('submit', (event) => { event.preventDefault(); run(button, () => onSubmit(el)); });
  return el;
}
let ids = 0;
export function field(label, props, hint) {
  const id = `field-${++ids}`;
  return h('div.field', h('label', { for: id }, label), h('input', { id, 'aria-describedby': hint && `${id}-hint`, ...props }), hint && h('p.hint', { id: `${id}-hint` }, hint));
}
/** One choice out of a few. @param {string} label @param {[any, string][]} options */
export function choice(label, options, value, onChange) {
  const name = `choice-${++ids}`;
  return h('fieldset.choice', h('legend', label), h('div.segments', options.map(([v, text]) => h('label',
    h('input', { type: 'radio', name, value: String(v), checked: v === value, onchange: () => { play('tap'); onChange(v); } }), h('span', text)))));
}
export function toggle(label, checked, onChange, hint) {
  return h('label.toggle', h('span', label, hint && h('small', hint)),
    h('input', { type: 'checkbox', role: 'switch', checked, onchange: (event) => { play('tap'); onChange(event.target.checked); } }));
}
export function confirmDialog(title, text, yes, action) {
  openDialog({ title, body: (close) => [h('p', text), formError(), h('div.actions',
    h('button.button.quiet', { type: 'button', onclick: close }, 'Cancel'), actionButton(yes, 'danger', async () => { await action(); close(); }))] });
}
export const loading = (text) => h('div.state', { role: 'status' }, h('span.loader', { 'aria-hidden': 'true' }, [1, 2, 3, 4].map(() => h('i'))), h('p', text));
/** A full-screen message with a way forward. */
export const message = (title, text, ...actions) => h('div.state.panel', h('h1', title), text && h('p', text), h('div.actions', actions));
