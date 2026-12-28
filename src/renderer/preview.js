import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { t } from '../shared/i18n.js';
import { resolveLink } from '../shared/skill-format.js';
import { element } from './dom.js';

const SanitizeOptions = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'dialog', 'video', 'audio'],
  FORBID_ATTR: ['id', 'name', 'class', 'style', 'srcset'],
  ALLOW_DATA_ATTR: false,
  RETURN_DOM_FRAGMENT: true,
};

function detectDirection(node, fallback) {
  const copy = node.cloneNode(true);
  for (const code of copy.querySelectorAll('pre,code')) code.remove();
  const text = copy.textContent.replace(/\S*\w[./\\]\w\S*/g, '');
  const rtl = text.match(/[\u0590-\u08ff]/g)?.length ?? 0;
  const ltr = text.match(/[a-z\u00c0-\u024f]/gi)?.length ?? 0;
  if (rtl === ltr) return fallback;
  return rtl > ltr ? 'rtl' : 'ltr';
}

export function renderPreview(target, body, { base, direction, isLinked }) {
  const fragment = DOMPurify.sanitize(marked.parse(body, { gfm: true }), SanitizeOptions);
  for (const image of fragment.querySelectorAll('img')) {
    const source = image.getAttribute('src') ?? '';
    const path = resolveLink(base, source);
    if (path) {
      image.src = `/asset/${encodeURIComponent('.')}/${encodeURIComponent(path)}`;
    } else if (!source.startsWith('data:image/')) {
      image.replaceWith(
        element('span', {
          className: 'blocked',
          textContent: t('External image not loaded: {source}', { source }),
        }),
      );
    }
  }
  for (const input of fragment.querySelectorAll('input')) input.disabled = true;
  const isAuto = direction === 'auto';
  const page = isAuto
    ? detectDirection(element('div', {}, fragment.cloneNode(true)), 'ltr')
    : direction;
  for (const block of fragment.children) {
    block.dir = isAuto ? detectDirection(block, page) : direction;
  }
  for (const code of fragment.querySelectorAll('pre,code')) code.dir = 'ltr';
  for (const code of fragment.querySelectorAll('code')) {
    const href = code.textContent.trim();
    if (code.closest('pre,a') || !isLinked(href)) continue;
    const link = element('a', { href });
    code.replaceWith(link);
    link.append(code);
  }
  target.replaceChildren(fragment);
}
