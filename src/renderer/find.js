import { findMatches } from '../shared/find.js';
import { t } from '../shared/i18n.js';
import { byId, element } from './dom.js';

const RefreshDelay = 120;
const MaxHighlights = 1000;
const MaxPrefill = 200;
const MirrorStyles = [
  'font',
  'padding',
  'direction',
  'unicodeBidi',
  'letterSpacing',
  'tabSize',
  'textAlign',
];

let getTarget;
let session = null;
let refreshTimer;

function createEditorTarget(editor) {
  const text = document.createTextNode('');
  const content = element('div', {}, text);
  const overlay = element('div', { className: 'find-overlay', 'aria-hidden': 'true' }, content);
  const layout = () => {
    const styles = getComputedStyle(editor);
    for (const name of MirrorStyles) content.style[name] = styles[name];
    overlay.style.top = `${editor.offsetTop + editor.clientTop}px`;
    overlay.style.left = `${editor.offsetLeft + editor.clientLeft}px`;
    overlay.style.width = `${editor.clientWidth}px`;
    overlay.style.height = `${editor.clientHeight}px`;
  };
  const scroll = () => {
    content.style.transform = `translateY(${-editor.scrollTop}px)`;
  };
  const observer = new ResizeObserver(layout);
  editor.after(overlay);
  editor.addEventListener('scroll', scroll);
  observer.observe(editor);
  return {
    element: editor,
    getSelected: () => editor.value.slice(editor.selectionStart, editor.selectionEnd),
    find(query) {
      const { value } = editor;
      if (text.data !== `${value}\n`) text.data = `${value}\n`;
      layout();
      scroll();
      return findMatches(value, query).map((match) => ({ ...match, node: text }));
    },
    getStart: (matches) => matches.findIndex(({ start }) => start >= editor.selectionStart),
    getRange: toRange,
    reveal(match, range) {
      editor.setSelectionRange(match.start, match.end);
      const top = range.getBoundingClientRect().top - content.getBoundingClientRect().top;
      const isVisible =
        top >= editor.scrollTop &&
        top + getLineHeight(editor) * 2 <= editor.scrollTop + editor.clientHeight;
      if (!isVisible) editor.scrollTop = top - editor.clientHeight / 2;
      scroll();
    },
    close() {
      observer.disconnect();
      editor.removeEventListener('scroll', scroll);
      overlay.remove();
    },
  };
}

function createDiffTarget(container, prepare) {
  return {
    element: container,
    getSelected: () => String(getSelection()),
    find(query) {
      prepare();
      return [...container.querySelectorAll('.diff-text')].flatMap((node) =>
        findMatches(node.textContent, query).map((match) => ({ ...match, node })),
      );
    },
    getStart: (matches) => {
      const { top } = container.getBoundingClientRect();
      return matches.findIndex(({ node }) => node.getBoundingClientRect().bottom > top);
    },
    getRange: toRange,
    reveal: (match) => match.node.scrollIntoView({ block: 'center' }),
    close: () => undefined,
  };
}

function toRange({ node, start, end }) {
  const range = document.createRange();
  if (node.nodeType === Node.TEXT_NODE) {
    range.setStart(node, start);
    range.setEnd(node, end);
    return range;
  }
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let isStarted = false;
  while (walker.nextNode()) {
    const { currentNode } = walker;
    const limit = offset + currentNode.data.length;
    if (!isStarted && start < limit) {
      range.setStart(currentNode, start - offset);
      isStarted = true;
    }
    if (end <= limit) {
      range.setEnd(currentNode, end - offset);
      break;
    }
    offset = limit;
  }
  return range;
}

function getLineHeight(node) {
  return Number.parseFloat(getComputedStyle(node).lineHeight) || 22;
}

function show({ isRevealed }) {
  const { target, matches, index } = session;
  const query = byId('find-text').value;
  byId('find-count').textContent =
    query === ''
      ? ''
      : matches.length === 0
        ? t('No results')
        : t('{index} of {total}', { index: index + 1, total: matches.length });
  byId('find-previous').disabled = matches.length === 0;
  byId('find-next').disabled = matches.length === 0;
  CSS.highlights.clear();
  if (matches.length === 0) return;
  const start = Math.max(0, index - MaxHighlights / 2);
  const current = target.getRange(matches[index]);
  CSS.highlights.set(
    'find',
    new Highlight(...matches.slice(start, start + MaxHighlights).map(target.getRange)),
  );
  const active = new Highlight(current);
  active.priority = 1;
  CSS.highlights.set('find-current', active);
  if (isRevealed) target.reveal(matches[index], current);
}

function search({ isRevealed = true } = {}) {
  clearTimeout(refreshTimer);
  const { target, index } = session;
  session.matches = target.find(byId('find-text').value);
  const start = isRevealed ? target.getStart(session.matches) : index;
  session.index = Math.max(0, Math.min(start, session.matches.length - 1));
  show({ isRevealed });
}

function move(step) {
  const { length } = session.matches;
  if (length === 0) return;
  session.index = (session.index + step + length) % length;
  show({ isRevealed: true });
}

function openFind() {
  const node = getTarget();
  if (!node) return;
  if (session?.target.element !== node.element) {
    closeFind();
    const target = node.prepare
      ? createDiffTarget(node.element, node.prepare)
      : createEditorTarget(node.element);
    session = { target, matches: [], index: 0 };
    node.element.before(byId('find'));
    byId('find').hidden = false;
  }
  const input = byId('find-text');
  if (document.activeElement !== input) {
    const selected = session.target.getSelected();
    if (selected && selected.length <= MaxPrefill && !selected.includes('\n')) {
      input.value = selected;
    }
  }
  search();
  input.focus();
  input.select();
}

export function closeFind({ isFocused = false } = {}) {
  if (!session) return;
  clearTimeout(refreshTimer);
  const { target } = session;
  session = null;
  target.close();
  CSS.highlights.clear();
  byId('find').hidden = true;
  if (isFocused) target.element.focus({ preventScroll: true });
}

export function syncFind() {
  if (!session) return;
  if (getTarget()?.element !== session.target.element) closeFind();
  else search({ isRevealed: false });
}

function scrollLine(direction) {
  const active = document.activeElement;
  const isEditor = active?.matches('textarea');
  if (!isEditor && active?.matches('input:not(#find-text), select')) return false;
  const node = isEditor ? active : getTarget()?.element;
  if (!node) return false;
  node.scrollTop += direction * getLineHeight(node);
  return true;
}

export function bindFind(findTarget) {
  getTarget = findTarget;
  byId('find-text').oninput = () => search();
  byId('find-next').onclick = () => move(1);
  byId('find-previous').onclick = () => move(-1);
  byId('find-close').onclick = () => closeFind({ isFocused: true });
  byId('find').onkeydown = (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') closeFind({ isFocused: true });
    else if (event.key === 'Enter' && event.target === byId('find-text')) {
      move(event.shiftKey ? -1 : 1);
    } else return;
    event.preventDefault();
  };
  document.addEventListener('input', ({ target }) => {
    if (!session || target !== session.target.element) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => search({ isRevealed: false }), RefreshDelay);
  });
  document.addEventListener('keydown', (event) => {
    if (byId('dialog').open || event.altKey) return;
    const isControl = event.ctrlKey || event.metaKey;
    if (isControl && !event.shiftKey && event.code === 'KeyF') {
      event.preventDefault();
      openFind();
    } else if (!isControl && event.code === 'F3') {
      event.preventDefault();
      if (session) move(event.shiftKey ? -1 : 1);
      else openFind();
    } else if (event.ctrlKey && !event.shiftKey && /^Arrow(?:Up|Down)$/.test(event.code)) {
      if (scrollLine(event.code === 'ArrowUp' ? -1 : 1)) event.preventDefault();
    }
  });
}
