import { diffWords, foldRows } from '../shared/diff.js';
import { getLanguage, t } from '../shared/i18n.js';
import { isMarkdownPath } from '../shared/skill-format.js';
import { byId, confirmDialog, element, openDialog, showToast } from './dom.js';
import { closeFind, syncFind } from './find.js';

const MaxListed = 500;
const MaxRows = 3000;
const MaxOutside = 20;

let app;
let status = { state: 'none' };
let marks = { files: new Map(), folders: new Set() };
let view = null;
let shown = null;
let refreshId = 0;
let running = null;
let queued = null;

const isReady = () => status.state === 'ok';

function getStatusLabel(letter) {
  return {
    M: t('Modified'),
    A: t('Added'),
    U: t('Untracked'),
    D: t('Deleted'),
    R: t('Renamed'),
    '!': t('Conflict'),
  }[letter];
}

function findEntry(path, isStaged) {
  return status[isStaged ? 'staged' : 'changes']?.find((entry) => entry.path === path);
}

export function renderMark(path) {
  const letter = marks.files.get(path);
  if (!letter) return null;
  return element('span', {
    className: 'mark',
    'data-status': letter,
    title: getStatusLabel(letter),
    textContent: letter,
  });
}

export function renderFolderMark(path) {
  if (!marks.folders.has(path)) return null;
  return element('span', { className: 'mark', title: t('Contains changes'), textContent: '●' });
}

function buildMarks() {
  marks = { files: new Map(), folders: new Set() };
  if (!isReady()) return;
  for (const { path, status: letter } of [...status.staged, ...status.changes]) {
    marks.files.set(path, letter);
    const segments = path.split('/');
    for (let depth = segments.length - 1; depth > 0; depth -= 1) {
      const folder = segments.slice(0, depth).join('/');
      if (marks.folders.has(folder)) break;
      marks.folders.add(folder);
    }
  }
}

function renderEntry(entry, isStaged) {
  const { path, status: letter } = entry;
  const segments = path.split('/');
  const name = segments.pop();
  const isCurrent = view?.type === 'diff' && view.path === path && view.isStaged === isStaged;
  const button = (label, symbol, handler) =>
    element(
      'button',
      {
        type: 'button',
        className: 'icon-button',
        title: label,
        'aria-label': `${label}: ${path}`,
        onclick: app.action(handler),
      },
      symbol,
    );
  return element(
    'li',
    { className: 'change', dir: 'ltr' },
    element(
      'button',
      {
        type: 'button',
        className: 'change-name',
        title: entry.from ? `${entry.from} → ${path}` : path,
        'aria-current': String(isCurrent),
        onclick: app.action(() => openDiff(path, isStaged)),
      },
      element('bdi', { textContent: name }),
      element('bdi', { className: 'muted', textContent: segments.join('/') }),
    ),
    ...(isStaged || letter === '!' ? [] : [button(t('Discard'), '↺', () => discard(entry))]),
    isStaged
      ? button(t('Unstage'), '−', () => changeStage('gitUnstage', [path]))
      : button(t('Stage'), '+', () => changeStage('gitStage', [path])),
    element('span', {
      className: 'mark',
      'data-status': letter,
      title: getStatusLabel(letter),
      textContent: letter,
    }),
  );
}

function renderEntries(id, entries, isStaged) {
  byId(id).replaceChildren(
    ...entries.slice(0, MaxListed).map((entry) => renderEntry(entry, isStaged)),
    ...(entries.length > MaxListed
      ? [
          element('li', {
            className: 'muted',
            textContent: t('And {count} more', { count: entries.length - MaxListed }),
          }),
        ]
      : []),
  );
}

function getStateMessage() {
  return {
    none: '',
    'no-git': t('Git was not found on this computer'),
    old: t('The Git on this computer is too old. Version 2.25 or newer is needed.'),
    'no-repo': t('This folder is not in a Git repository'),
    failed: status.message,
    unsafe: t(
      'Git does not trust this folder because it belongs to another user. If you trust it, run this command and click Refresh:',
    ),
  }[status.state];
}

export function renderGit() {
  const count = isReady()
    ? new Set([...status.staged, ...status.changes].map((e) => e.path)).size
    : 0;
  byId('side-changes').textContent = count > 0 ? t('Changes ({count})', { count }) : t('Changes');
  const branch = isReady() ? status.branch : '';
  byId('branch').hidden = !branch;
  byId('branch').textContent = branch === '(detached)' ? t('No branch') : branch;
  byId('changes-body').hidden = !isReady();
  byId('changes-message').hidden = isReady();
  byId('changes-message').replaceChildren(
    getStateMessage() ?? '',
    ...(status.command ? [element('code', { dir: 'ltr', textContent: status.command })] : []),
  );
  renderDocumentActions();
  if (!isReady()) return;
  byId('staged-count').textContent = t('Staged: {count}', { count: status.staged.length });
  byId('unstaged-count').textContent = t('Not staged: {count}', { count: status.changes.length });
  byId('staged').hidden = status.staged.length === 0;
  byId('unstaged').hidden = status.changes.length === 0;
  byId('no-changes').hidden = count > 0;
  byId('commit').disabled = status.staged.length === 0;
  renderEntries('staged-list', status.staged, true);
  renderEntries('unstaged-list', status.changes, false);
}

export function renderDocumentActions() {
  const path = app.getOpenPath();
  byId('open-diff').hidden = !isReady() || !path || !(marks.files.has(path) || app.isDirty());
  byId('open-history').hidden = !isReady() || !path;
}

export function showSide(side) {
  const isChanges = side === 'changes';
  byId('files-side').hidden = isChanges;
  byId('changes').hidden = !isChanges;
  byId('side-files').setAttribute('aria-pressed', String(!isChanges));
  byId('side-changes').setAttribute('aria-pressed', String(isChanges));
}

export function refreshGit() {
  if (running) {
    queued ??= running.then(() => {
      queued = null;
      return refreshGit();
    });
    return queued;
  }
  const current = loadStatus().finally(() => {
    if (running === current) running = null;
  });
  running = current;
  return current;
}

async function loadStatus() {
  const id = (refreshId += 1);
  let next;
  try {
    next = await app.request('gitStatus');
  } catch (error) {
    next = { state: 'failed', message: error.message };
  }
  if (id !== refreshId) return;
  if (JSON.stringify(next) !== JSON.stringify(status)) {
    status = next;
    buildMarks();
    app.renderLibrary();
    renderGit();
  }
  await syncView();
}

export function resetGit() {
  refreshId += 1;
  running = null;
  queued = null;
  status = { state: 'none' };
  buildMarks();
  byId('commit-message').value = '';
  closeView();
  renderGit();
}

async function syncView() {
  if (view?.type !== 'diff') return;
  if (!findEntry(view.path, view.isStaged)) {
    if (!findEntry(view.path, !view.isStaged)) {
      closeView();
      return;
    }
    view = { ...view, isStaged: !view.isStaged };
    renderGit();
  }
  renderHeader();
  const current = view;
  try {
    const result = await app.request('gitDiff', current.path, current.isStaged);
    if (view === current) showDiff(result);
  } catch {
    if (view === current) closeView();
  }
}

export const isViewOpen = () => view !== null;

export function closeView() {
  if (!view) return;
  closeFind();
  view = null;
  shown = null;
  byId('diff-body').replaceChildren();
  byId('diff-view').hidden = true;
  byId('layout').removeAttribute('data-view');
  renderGit();
}

function renderHeader() {
  const { type, path, isStaged } = view;
  byId('diff-title').textContent = path;
  const letter = type === 'diff' ? findEntry(path, isStaged)?.status : null;
  byId('diff-note').textContent =
    type === 'history' ? t('History') : isStaged ? t('Staged') : getStatusLabel(letter);
  byId('diff-edit').hidden = letter === 'D' || !isMarkdownPath(path);
  byId('diff-history').hidden = type === 'history' || letter === 'U';
}

function openView(next) {
  closeFind();
  view = next;
  shown = null;
  byId('layout').dataset.view = 'git';
  byId('diff-view').hidden = false;
  byId('history').hidden = next.type !== 'history';
  byId('diff-body').replaceChildren();
  renderHeader();
  renderGit();
}

async function openDiff(path, isStaged) {
  if (!(await app.settleChanges())) return;
  const result = await app.request('gitDiff', path, isStaged);
  openView({ type: 'diff', path, isStaged });
  showDiff(result);
  byId('diff-body').focus();
}

async function openDocumentDiff() {
  const path = app.getOpenPath();
  if (!(await app.settleChanges())) return;
  await refreshGit();
  if (findEntry(path, false)) await openDiff(path, false);
  else if (findEntry(path, true)) await openDiff(path, true);
  else showToast(t('This file has no changes'));
}

async function openHistory(path) {
  if (!(await app.settleChanges())) return;
  const commits = await app.request('gitHistory', path);
  if (commits.length === 0) {
    showToast(t('This file has no commits yet'));
    return;
  }
  openView({ type: 'history', path });
  const dates = new Intl.DateTimeFormat(getLanguage() === 'he' ? 'he-IL' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const items = commits.map((commit, index) =>
    element(
      'button',
      {
        type: 'button',
        className: 'commit-item',
        title: commit.id,
        onclick: app.action(() => select(index)),
      },
      element('strong', { dir: 'auto', textContent: commit.subject }),
      element(
        'span',
        { className: 'muted' },
        element('bdi', { textContent: commit.author }),
        ` · ${dates.format(new Date(commit.date))}`,
      ),
    ),
  );
  const select = async (index) => {
    const { id, path: name, from } = commits[index];
    const result = await app.request('gitShow', id, name, from);
    for (const [position, item] of items.entries()) {
      item.setAttribute('aria-current', String(position === index));
    }
    byId('diff-title').textContent = from ? `${from} → ${name}` : name;
    showDiff(result);
  };
  byId('history').replaceChildren(...items.map((item) => element('li', {}, item)));
  await select(0);
}

function renderSide(line, parts, kind, sign) {
  if (!line) return [element('span', { className: 'diff-gap' })];
  return [
    element('span', {
      className: `diff-number ${kind}`,
      'data-sign': kind ? sign : '',
      textContent: String(line.number),
    }),
    element(
      'div',
      { className: `diff-text ${kind}` },
      ...(parts
        ? parts.map(({ text, isChanged }) =>
            isChanged ? element('mark', { textContent: text }) : text,
          )
        : [line.text]),
    ),
  ];
}

function renderRow({ type, left, right }) {
  const isChange = type === 'change';
  const [before, after] = isChange && left && right ? diffWords(left.text, right.text) : [];
  return element(
    'div',
    { className: 'diff-row' },
    ...renderSide(left, before, isChange ? 'removed' : '', '−'),
    ...renderSide(right, after, isChange ? 'added' : '', '+'),
  );
}

function renderHidden(rows, label) {
  const button = element('button', {
    type: 'button',
    className: 'diff-fold',
    dir: 'auto',
    textContent: label,
    onclick: () => {
      const isFocused = document.activeElement === button;
      button.replaceWith(...renderRows(rows));
      if (isFocused) byId('diff-body').focus({ preventScroll: true });
      syncFind();
    },
  });
  button.expand = () => button.replaceWith(...rows.map(renderRow));
  return button;
}

function renderRows(rows) {
  const nodes = rows.slice(0, MaxRows).map(renderRow);
  const rest = rows.slice(MaxRows);
  if (rest.length > 0) {
    nodes.push(renderHidden(rest, t('Show {count} more lines', { count: rest.length })));
  }
  return nodes;
}

function expandAll() {
  for (const button of byId('diff-body').querySelectorAll('.diff-fold')) button.expand();
}

function renderParts(rows) {
  const nodes = [];
  let budget = MaxRows;
  const parts = foldRows(rows);
  for (const [index, part] of parts.entries()) {
    if (part.isFolded) {
      nodes.push(
        renderHidden(part.rows, t('{count} unchanged lines', { count: part.rows.length })),
      );
      continue;
    }
    if (budget < part.rows.length) {
      const rest = parts.slice(index).flatMap((item) => item.rows);
      nodes.push(...renderRows(rest.slice(0, budget)));
      const left = rest.slice(budget);
      nodes.push(renderHidden(left, t('Show {count} more lines', { count: left.length })));
      break;
    }
    nodes.push(...part.rows.map(renderRow));
    budget -= part.rows.length;
  }
  return nodes;
}

function showDiff(result) {
  const key = JSON.stringify(result);
  if (key === shown) return;
  shown = key;
  const { kind, rows = [] } = result;
  const message = {
    text: rows.length === 0 ? t('The file is empty') : '',
    empty: t('The content did not change'),
    endings: t('Only the line endings changed (Windows or Unix)'),
    binary: t('This is not a text file, so there is no diff to show'),
    large: t('This is too large to show'),
    conflict: t(
      'This file has a merge conflict. Open it, keep the right text, delete the lines with <<<<<<<, ======= and >>>>>>>, save, and stage it.',
    ),
  }[kind];
  byId('diff-message').textContent = message;
  byId('diff-message').hidden = !message;
  const isText = kind === 'text' && rows.length > 0;
  byId('diff-heads').hidden = !isText;
  byId('diff-body').hidden = !isText;
  byId('diff-body').replaceChildren(...(isText ? renderParts(rows) : []));
  byId('diff-body').scrollTop = 0;
  syncFind();
}

export function getDiffTarget() {
  const body = byId('diff-body');
  return body.hidden ? null : { element: body, prepare: expandAll };
}

async function changeStage(method, paths) {
  if (!(await app.settleChanges())) return;
  try {
    await app.request(method, paths);
  } finally {
    await refreshGit();
  }
}

async function discard({ path, status: letter }) {
  if (!(await app.settleChanges())) return;
  const isUntracked = letter === 'U';
  const confirmed = await confirmDialog({
    title: isUntracked ? t('Delete {path}?', { path }) : t('Discard changes in {path}?', { path }),
    text: isUntracked
      ? t('This file was never committed. It will move to the Recycle Bin.')
      : letter === 'D'
        ? t('The deleted file will come back.')
        : t(
            'The file will go back to its last staged or committed version. Your current version will move to the Recycle Bin.',
          ),
    confirm: isUntracked ? t('Delete') : t('Discard'),
    kind: 'danger',
  });
  if (!confirmed) return;
  try {
    await app.request('gitDiscard', path);
    showToast(t('Changes discarded'));
  } finally {
    await app.reloadPath(path);
    await refreshGit();
  }
}

async function askIdentity(current) {
  const name = element('input', { value: current.name, dir: 'auto', autocomplete: 'off' });
  const email = element('input', { value: current.email, dir: 'ltr', autocomplete: 'off' });
  const note = element('p', { className: 'note error', role: 'alert' });
  const field = (label, input) =>
    element('label', { className: 'field' }, element('span', {}, label), input);
  return openDialog({
    title: t('Who is committing?'),
    content: [
      element('p', {
        textContent: t('Git needs a name and an email. They are saved for this repository only.'),
      }),
      field(t('Name'), name),
      field(t('Email'), email),
      note,
    ],
    actions: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Save and commit'), value: 'submit', kind: 'primary' },
    ],
    onSubmit: async () => {
      try {
        await app.request('gitSetIdentity', { name: name.value, email: email.value });
        return { isSaved: true };
      } catch (error) {
        note.textContent = error.message;
        return null;
      }
    },
  }).then((result) => Boolean(result?.isSaved));
}

function confirmOutside(paths) {
  return openDialog({
    title: t('Files outside this folder are staged too'),
    content: [
      element('p', {
        textContent: t('This folder is part of a bigger repository. The commit will also include:'),
      }),
      element(
        'ul',
        { dir: 'ltr' },
        ...paths.slice(0, MaxOutside).map((path) => element('li', { textContent: path })),
      ),
      ...(paths.length > MaxOutside
        ? [
            element('p', {
              textContent: t('And {count} more', { count: paths.length - MaxOutside }),
            }),
          ]
        : []),
    ],
    actions: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Commit everything'), value: 'confirm', kind: 'primary' },
    ],
  }).then((value) => value === 'confirm');
}

async function commit() {
  const message = byId('commit-message').value;
  if (!message.trim()) {
    showToast(t('Write a commit message first'), 'error');
    byId('commit-message').focus();
    return;
  }
  if (!(await app.settleChanges())) return;
  await refreshGit();
  if (!isReady() || status.staged.length === 0) return;
  if (status.outside.length > 0 && !(await confirmOutside(status.outside))) return;
  const identity = await app.request('gitIdentity');
  if (!(identity.name && identity.email) && !(await askIdentity(identity))) return;
  const button = byId('commit');
  button.disabled = true;
  button.textContent = t('Committing…');
  try {
    await app.request('gitCommit', message);
    byId('commit-message').value = '';
    showToast(t('Committed'));
  } catch (error) {
    await openDialog({
      title: t('The commit did not go through'),
      content: [element('pre', { className: 'output', dir: 'auto', textContent: error.message })],
      actions: [{ label: t('Close'), value: 'close', kind: 'primary' }],
    });
  } finally {
    button.textContent = t('Commit');
    button.disabled = status.staged.length === 0;
    await app.refreshLibrary();
    await refreshGit();
  }
}

export function bindGit(options) {
  app = options;
  byId('side-files').onclick = () => showSide('files');
  byId('side-changes').onclick = () => showSide('changes');
  byId('open-diff').onclick = app.action(openDocumentDiff);
  byId('open-history').onclick = app.action(() => openHistory(app.getOpenPath()));
  byId('diff-history').onclick = app.action(() => openHistory(view.path));
  byId('diff-edit').onclick = app.action(() => app.openPath(view.path));
  byId('diff-close').onclick = closeView;
  byId('commit').onclick = app.action(commit);
  byId('stage-all').onclick = app.action(() =>
    changeStage(
      'gitStage',
      status.changes.map(({ path }) => path),
    ),
  );
  byId('unstage-all').onclick = app.action(() =>
    changeStage(
      'gitUnstage',
      status.staged.map(({ path }) => path),
    ),
  );
}
