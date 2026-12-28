import { t } from '../shared/i18n.js';

export function byId(id) {
  return document.getElementById(id);
}

export function element(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

let toastTimer;

export function showToast(message, kind = 'info') {
  const toast = byId('toast');
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.dataset.kind = kind;
  toast.classList.add('visible');
  toastTimer = setTimeout(() => toast.classList.remove('visible'), kind === 'error' ? 8000 : 3500);
}

export function openDialog({ title, content = [], actions, onSubmit }) {
  const dialog = byId('dialog');
  return new Promise((resolve) => {
    let result = null;
    const finish = (value) => {
      result = value;
      dialog.close();
    };
    const buttons = actions.map(({ label, value, kind = '' }) =>
      element('button', {
        type: 'button',
        className: `button ${kind}`,
        textContent: label,
        value: String(value),
        onclick: async () => {
          if (value !== 'submit' || !onSubmit) return finish(value);
          const submitted = await onSubmit();
          if (submitted) finish(submitted);
        },
      }),
    );
    dialog.replaceChildren(
      element('h2', { id: 'dialog-title', textContent: title }),
      ...content,
      element('div', { className: 'dialog-actions' }, ...buttons),
    );
    dialog.setAttribute('aria-labelledby', 'dialog-title');
    dialog.onkeydown = (event) => {
      if (event.key === 'Enter' && event.target.matches('input') && !event.isComposing) {
        event.preventDefault();
        buttons.find((button) => button.value === 'submit')?.click();
      }
    };
    dialog.onclose = () => resolve(result);
    dialog.showModal();
  });
}

export function confirmDialog({ title, text, confirm, kind = 'primary' }) {
  return openDialog({
    title,
    content: [element('p', { textContent: text })],
    actions: [
      { label: t('Cancel'), value: 'cancel' },
      { label: confirm, value: 'confirm', kind },
    ],
  }).then((value) => value === 'confirm');
}

export function promptDialog({ title, label, value = '', confirm, check }) {
  const input = element('input', { dir: 'ltr', value, autocomplete: 'off' });
  const note = element('small', { className: 'note error', role: 'alert' });
  return openDialog({
    title,
    content: [element('label', { className: 'field' }, element('span', {}, label), input, note)],
    actions: [
      { label: t('Cancel'), value: 'cancel' },
      { label: confirm, value: 'submit', kind: 'primary' },
    ],
    onSubmit: async () => {
      const problem = await check(input.value.trim());
      note.textContent = problem ?? '';
      return problem ? null : { value: input.value.trim() };
    },
  }).then((result) => result?.value ?? null);
}
