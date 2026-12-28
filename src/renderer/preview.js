import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { toLocalPath } from '../shared/skill-format.js';
import { element } from './dom.js';

const SanitizeOptions = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'dialog', 'video', 'audio'],
  FORBID_ATTR: ['id', 'name', 'class', 'style', 'srcset'],
  ALLOW_DATA_ATTR: false,
  RETURN_DOM_FRAGMENT: true,
};

export function renderPreview(target, body, skillId) {
  const fragment = DOMPurify.sanitize(marked.parse(body, { gfm: true }), SanitizeOptions);
  for (const image of fragment.querySelectorAll('img')) {
    const source = image.getAttribute('src') ?? '';
    const path = toLocalPath(source);
    if (path) {
      image.src = `/asset/${encodeURIComponent(skillId)}/${encodeURIComponent(path)}`;
    } else if (!source.startsWith('data:image/')) {
      image.replaceWith(
        element('span', { className: 'blocked', textContent: `תמונה חיצונית לא נטענת: ${source}` }),
      );
    }
  }
  for (const input of fragment.querySelectorAll('input')) input.disabled = true;
  for (const block of fragment.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,blockquote,th,td')) {
    block.dir = 'auto';
  }
  for (const code of fragment.querySelectorAll('pre,code')) code.dir = 'ltr';
  target.replaceChildren(fragment);
}
