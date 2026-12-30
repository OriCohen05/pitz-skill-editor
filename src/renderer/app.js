import {
  DescriptionMaxLength,
  findReferencedFile,
  getDescriptionProblem,
  getNameProblem,
  getReferencesAt,
  NameMaxLength,
  isExternalLink,
  isMarkdownPath,
  joinPath,
  normalizeRelativePath,
  readSkill,
  setSkillBody,
  setSkillField,
  validateSkill,
} from '../shared/skill-format.js';
import { Templates } from '../shared/templates.js';
import { getLanguage, setLanguage, t } from '../shared/i18n.js';
import { resolveTheme, Themes } from '../shared/themes.js';
import { byId, confirmDialog, element, openDialog, promptDialog, showToast } from './dom.js';
import { bindFind, closeFind, syncFind } from './find.js';
import {
  bindGit,
  closeView,
  getDiffTarget,
  isViewOpen,
  refreshGit,
  renderDocumentActions,
  renderFolderMark,
  renderGit,
  renderMark,
  resetGit,
  showSide,
} from './git-view.js';
import { renderPreview } from './preview.js';

const PreviewDelay = 120;
const FocusDelay = 300;
const MaxResults = 500;
const FormatActions = {
  heading: (text) => `## ${text || 'כותרת'}`,
  bold: (text) => `**${text || 'טקסט'}**`,
  list: (text) =>
    (text || 'פריט')
      .split('\n')
      .map((line) => `- ${line}`)
      .join('\n'),
  code: (text) => (text.includes('\n') ? `\`\`\`\n${text}\n\`\`\`` : `\`${text || 'code'}\``),
  link: (text) => `[${text || 'טקסט'}](references/file.md)`,
};

const state = { library: null, skill: null, file: null, tab: 'edit', expanded: new Set() };
const staticTexts = collectStaticTexts();
let previewTimer;
let focusTimer;
let isBusy = false;

class RequestError extends Error {}

async function request(method, ...args) {
  const result = await window.editor[method](...args);
  if (!result.ok) throw new RequestError(result.message);
  return result.value;
}

function action(handler) {
  return async (...args) => {
    if (isBusy) return;
    isBusy = true;
    try {
      await handler(...args);
    } catch (error) {
      if (!(error instanceof RequestError)) console.error(error);
      showToast(error instanceof RequestError ? error.message : t('Something went wrong'), 'error');
    } finally {
      isBusy = false;
    }
  };
}

const getOwner = () => state.skill?.id ?? '.';
const isSkillDirty = () => state.skill !== null && state.skill.raw !== state.skill.savedRaw;
const isFileDirty = () => state.file?.kind === 'text' && state.file.text !== state.file.savedText;
const isDirty = () => isSkillDirty() || isFileDirty();

function renderDirty() {
  const dirty = isDirty();
  byId('dirty').textContent = dirty ? t('Unsaved changes') : '';
  byId('save').disabled = !dirty;
  renderDocumentActions();
  window.editor.setDirty(dirty);
}

function renderLibrary() {
  const { library } = state;
  byId('root-path').textContent = library?.root ?? '';
  byId('root-path').title = library?.root ?? '';
  byId('refresh').hidden = !library;
  byId('new-skill').disabled = !library;
  byId('search').disabled = !library;
  const query = byId('search').value.trim().toLowerCase();
  const matches = (text) => text.toLowerCase().includes(query);
  const all = library?.skills ?? [];
  const skills = all.filter((skill) =>
    [skill.name, skill.folderName, skill.description].some(matches),
  );
  byId('library').hidden = !library;
  byId('library-count').textContent = query
    ? t('Skills: {count} of {total}', { count: skills.length, total: all.length })
    : t('Skills: {count}', { count: all.length });
  byId('skill-list').replaceChildren(
    ...(skills.length > 0 ? skills.map(renderSkillItem) : [renderEmpty()]),
  );
  renderTree(query);
}

function renderEmpty() {
  return element('li', { className: 'empty', textContent: t('No results') });
}

function renderTree(query) {
  const { library } = state;
  if (!library) return;
  const current = getOpenPath();
  const files = library.entries.filter(({ type }) => type === 'file');
  byId('tree-count').textContent = t('Files: {count}', { count: files.length });
  byId('tree-partial').hidden = !library.isPartial;
  if (query) {
    const found = files.filter(({ path }) => path.toLowerCase().includes(query));
    byId('tree').replaceChildren(
      ...found.slice(0, MaxResults).map(({ path }) => renderTreeFile(path, path, current)),
      ...(found.length === 0 ? [renderEmpty()] : []),
    );
    return;
  }
  const children = Map.groupBy(library.entries, ({ path }) =>
    path.split('/').slice(0, -1).join('/'),
  );
  const renderFolder = (folder) =>
    (children.get(folder) ?? [])
      .toSorted(
        (a, b) =>
          Number(a.type === 'file') - Number(b.type === 'file') ||
          a.path.localeCompare(b.path, 'en', { numeric: true }),
      )
      .map(({ path, type }) => {
        const name = path.split('/').at(-1);
        if (type === 'file') return renderTreeFile(path, name, current);
        const isExpanded = state.expanded.has(path);
        return element(
          'li',
          {},
          element(
            'button',
            {
              type: 'button',
              className: 'tree-item tree-folder',
              title: path,
              'aria-expanded': String(isExpanded),
              onclick: () => {
                if (isExpanded) state.expanded.delete(path);
                else state.expanded.add(path);
                renderTree('');
                byId('tree')
                  .querySelector(`[title="${CSS.escape(path)}"]`)
                  ?.focus();
              },
            },
            element('bdi', { textContent: name }),
            renderFolderMark(path) ?? '',
          ),
          ...(isExpanded ? [element('ul', {}, ...renderFolder(path))] : []),
        );
      });
  byId('tree').replaceChildren(...renderFolder(''));
}

function renderTreeFile(path, label, current) {
  return element(
    'li',
    {},
    element(
      'button',
      {
        type: 'button',
        className: `tree-item ${isMarkdownPath(path) ? '' : 'unsupported'}`,
        title: path,
        'aria-current': String(path === current),
        onclick: action(() => openPath(path)),
      },
      element('bdi', { textContent: label }),
      renderMark(path) ?? '',
    ),
  );
}

function getOpenPath() {
  const { skill, file, tab } = state;
  if (skill && tab !== 'files') return joinPath(skill.id, skill.fileName);
  return file ? joinPath(getOwner(), file.path) : null;
}

function revealOpenFile() {
  const segments = getOpenPath()?.split('/').slice(0, -1) ?? [];
  for (const index of segments.keys()) {
    state.expanded.add(segments.slice(0, index + 1).join('/'));
  }
}

function renderSkillItem(skill) {
  const status = skill.errors ? 'error' : skill.warnings ? 'warning' : 'ok';
  const label = { error: t('Has errors'), warning: t('Has warnings'), ok: t('Valid') }[status];
  return element(
    'li',
    {},
    element(
      'button',
      {
        type: 'button',
        className: 'skill-item',
        title: skill.id,
        'aria-current': String(skill.id === state.skill?.id),
        onclick: action(() => selectSkill(skill.id)),
      },
      element('span', { className: `status ${status}`, role: 'img', 'aria-label': label }),
      element('bdi', { className: 'skill-name', dir: 'ltr', textContent: skill.name }),
      element('span', {
        className: 'skill-description',
        dir: 'auto',
        textContent: skill.description || t('No description'),
      }),
    ),
  );
}

function renderWorkspace() {
  const { library, skill } = state;
  const isOpen = skill !== null || state.file !== null;
  byId('welcome').hidden = isOpen;
  byId('workspace').hidden = !isOpen;
  if (isOpen) {
    byId('skill-title').textContent = skill?.folderName ?? state.file.path;
    renderTab();
    return;
  }
  const isEmpty = library?.skills.length === 0 && library.entries.length === 0;
  byId('welcome-title').textContent = !library
    ? t('Open a folder to get started')
    : isEmpty
      ? t('This folder has no skills yet')
      : t('Select a skill or a file from the list');
  byId('welcome-text').textContent = !library
    ? t('Choose a folder and everything in it will appear here.')
    : isEmpty
      ? t('Create the first one from a template.')
      : t('Or create a new skill from a template.');
  byId('welcome-action').textContent = library ? t('New skill') : t('Open folder');
}

function renderTab() {
  const isDocument = state.skill === null;
  const active = isDocument ? 'files' : state.tab;
  for (const id of ['tabs', 'file-side', 'checks', 'duplicate', 'export', 'remove']) {
    byId(id).hidden = isDocument;
  }
  for (const tab of document.querySelectorAll('[role="tab"]')) {
    const selected = tab.dataset.tab === active;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    byId(`panel-${tab.dataset.tab}`).hidden = !selected;
  }
  if (active === 'edit') loadForm();
  if (active === 'source') byId('source').value = state.skill.raw;
  if (active === 'files') renderFiles();
  if (!isDocument) renderChecks();
  revealOpenFile();
  renderLibrary();
  renderDirty();
  syncFind();
}

function toFieldText(value) {
  return value === undefined || value === null || typeof value === 'object' ? '' : String(value);
}

function loadForm() {
  const { status, fields, body } = readSkill(state.skill.raw);
  const locked = status !== 'ok' && status !== 'missing';
  byId('locked').hidden = !locked;
  for (const id of ['field-name', 'field-description', 'body']) byId(id).disabled = locked;
  for (const button of byId('format-bar').children) button.disabled = locked;
  byId('field-name').value = toFieldText(fields.name);
  byId('field-description').value = toFieldText(fields.description);
  byId('body').value = body;
  showPreviews();
}

function renderNotes(issues) {
  for (const [field, limit] of [
    ['name', NameMaxLength],
    ['description', DescriptionMaxLength],
  ]) {
    const issue = issues.find((item) => item.field === field);
    const note = byId(`${field}-note`);
    const input = byId(`field-${field}`);
    note.textContent =
      issue?.message ?? t('{count} of {limit} characters', { count: input.value.length, limit });
    note.classList.toggle('error', Boolean(issue));
    input.setAttribute('aria-invalid', String(Boolean(issue)));
  }
}

function renderChecks() {
  const { skill } = state;
  const issues = validateSkill({
    raw: skill.raw,
    folderName: skill.folderName,
    fileName: skill.fileName,
    files: skill.files.map((file) => file.path),
  });
  const errors = issues.filter((issue) => issue.level === 'error').length;
  const warnings = issues.length - errors;
  byId('checks-title').textContent =
    issues.length === 0
      ? t('Structure is valid')
      : t('Structure check – errors: {errors}, warnings: {warnings}', { errors, warnings });
  byId('checks-title').className = errors ? 'error' : warnings ? 'warning' : 'ok';
  byId('checks-list').replaceChildren(
    ...issues.map((issue) => {
      const item = element(
        'li',
        {},
        element('span', { className: `status ${issue.level}`, 'aria-hidden': 'true' }),
        element('span', { textContent: issue.message }),
        element('bdi', { className: 'muted', dir: 'ltr', textContent: issue.detail }),
      );
      if (issue.field === 'folder') {
        item.append(
          element('button', {
            type: 'button',
            className: 'button small',
            textContent: t('Rename folder to match'),
            onclick: action(renameFolder),
          }),
        );
      }
      return item;
    }),
  );
  renderNotes(issues);
}

function updateRaw(raw) {
  state.skill.raw = raw;
  renderChecks();
  renderDirty();
}

function renderFiles() {
  byId('file-list').replaceChildren(
    ...(state.skill?.files ?? []).map((entry) => {
      const depth = Math.min(entry.path.split('/').length - 1, 6);
      const name = entry.path.split('/').at(-1);
      if (entry.type === 'folder') {
        return element('li', { className: `folder depth-${depth}`, textContent: `${name}/` });
      }
      return element(
        'li',
        { className: `depth-${depth}` },
        element('button', {
          type: 'button',
          textContent: name,
          title: entry.path,
          'aria-current': String(entry.path === state.file?.path),
          onclick: action(() => selectFile(entry.path)),
        }),
      );
    }),
  );
  const { file } = state;
  const isText = file?.kind === 'text';
  byId('file-bar').hidden = !file;
  byId('file-title').textContent = file?.path ?? '';
  const isMarkdown = isText && isMarkdownPath(file.path);
  byId('file-editor').hidden = !isText;
  byId('file-format-bar').hidden = !isMarkdown;
  byId('file-preview-pane').hidden = !isMarkdown;
  byId('file-message').hidden = isText;
  if (isText) byId('file-text').value = file.text;
  if (isMarkdown) showPreviews();
  byId('file-message').textContent = !file
    ? t('Select a file from the list.')
    : {
        unsupported: t('This file type is not supported. Only .md files can be edited here.'),
        large: t('This file is too large to edit here.'),
        binary: t('This file is not UTF-8 text, so it cannot be edited here.'),
      }[file.kind];
}

async function refreshLibrary() {
  state.library = await request('listSkills');
  renderLibrary();
  void refreshGit();
}

async function refreshFiles() {
  state.skill.files = await request('listFiles', state.skill.id);
  renderTab();
}

async function loadSkill(id) {
  const skill = await request('readSkill', id);
  state.skill = { ...skill, savedRaw: skill.raw };
  state.file = null;
  renderLibrary();
  renderWorkspace();
}

async function writeWithConflictCheck(path, text, version) {
  const saved = await request('writeFile', getOwner(), path, text, version);
  if (!saved.conflict) return saved.version;
  const overwrite = await confirmDialog({
    title: t('File changed outside the editor'),
    text: t(
      '{path} was changed or deleted since you opened it. Saving will overwrite what is on disk now.',
      { path },
    ),
    confirm: t('Overwrite'),
    kind: 'danger',
  });
  if (!overwrite) return null;
  return (await request('writeFile', getOwner(), path, text, null)).version;
}

async function saveAll() {
  if (isSkillDirty()) {
    const { skill } = state;
    const { raw } = skill;
    const version = await writeWithConflictCheck(skill.fileName, raw, skill.version);
    if (!version) return false;
    Object.assign(skill, { savedRaw: raw, version });
    renderDirty();
  }
  if (isFileDirty()) {
    const { file } = state;
    const { text } = file;
    const version = await writeWithConflictCheck(file.path, text, file.version);
    if (!version) return false;
    Object.assign(file, { savedText: text, version });
    renderDirty();
  }
  await refreshLibrary();
  return true;
}

async function settleChanges() {
  if (!isDirty()) return true;
  const choice = await openDialog({
    title: t('Unsaved changes'),
    content: [element('p', { textContent: t('Save them before continuing?') })],
    actions: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Continue without saving'), value: 'discard', kind: 'danger' },
      { label: t('Save'), value: 'save', kind: 'primary' },
    ],
  });
  if (choice === 'save') return saveAll();
  return choice === 'discard';
}

async function selectSkill(id) {
  closeView();
  if (id === state.skill?.id) {
    state.tab = 'edit';
    renderTab();
    return;
  }
  if (!(await settleChanges())) return;
  state.tab = 'edit';
  await loadSkill(id);
}

async function readFile(owner, path) {
  if (!isMarkdownPath(path)) return { kind: 'unsupported' };
  return request('readFile', owner, path);
}

async function selectFile(path) {
  if (path === state.skill.fileName) {
    state.tab = 'edit';
    renderTab();
    return;
  }
  if (path === state.file?.path) {
    state.tab = 'files';
    renderTab();
    return;
  }
  if (isFileDirty() && !(await settleChanges())) return;
  const file = await readFile(state.skill.id, path);
  state.file = { ...file, path, savedText: file.text };
  state.tab = 'files';
  renderTab();
}

async function openPath(path) {
  closeView();
  const [skill] = state.library.skills
    .filter(({ id }) => id === '.' || path.startsWith(`${id}/`))
    .sort((a, b) => b.id.length - a.id.length);
  if (!skill) return openDocument(path);
  if (skill.id !== state.skill?.id) {
    if (!(await settleChanges())) return;
    state.tab = 'edit';
    await loadSkill(skill.id);
  }
  await selectFile(skill.id === '.' ? path : path.slice(skill.id.length + 1));
}

async function openDocument(path) {
  if (!state.skill && path === state.file?.path) return;
  if (!(await settleChanges())) return;
  const file = await readFile('.', path);
  state.skill = null;
  state.file = { ...file, path, savedText: file.text };
  renderWorkspace();
}

function findLinkedFile(href, base) {
  const { library, skill } = state;
  const files = new Set(
    [
      ...library.entries,
      ...(skill?.files ?? []).map(({ path, type }) => ({ path: joinPath(skill.id, path), type })),
    ]
      .filter(({ type }) => type === 'file')
      .map(({ path }) => path),
  );
  return findReferencedFile(href, [base, getOwner()], [...files]);
}

function getFileFolder() {
  return joinPath(getOwner(), state.file.path.split('/').slice(0, -1).join('/'));
}

function bindReferences(editor, getBase) {
  const find = (offset) => {
    const references = getReferencesAt(editor.value, offset);
    for (const reference of references) {
      const path = findLinkedFile(reference, getBase());
      if (path) return { path };
    }
    return { isMissing: references.some(isMarkdownPath) };
  };
  editor.onclick = (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    const { path, isMissing } = find(editor.selectionStart);
    if (path) action(() => openPath(path))();
    else if (isMissing) showToast(t('This file is not in the folder you opened'), 'error');
  };
  editor.onmousemove = (event) => {
    const isActive = event.ctrlKey || event.metaKey;
    const position = isActive && document.caretPositionFromPoint(event.clientX, event.clientY);
    const isLink = position?.offsetNode === editor && Boolean(find(position.offset).path);
    editor.classList.toggle('linked', isLink);
  };
}

function showLibrary(library) {
  if (library?.root !== state.library?.root) {
    state.expanded.clear();
    resetGit();
    showSide('files');
  }
  closeView();
  closeFind();
  state.library = library;
  state.skill = null;
  state.file = null;
  byId('search').value = '';
  renderLibrary();
  renderWorkspace();
  renderDirty();
  if (library) void refreshGit();
}

async function openLibrary() {
  if (!(await settleChanges())) return;
  const library = await request('chooseLibrary');
  if (library) showLibrary(library);
}

async function reload() {
  if (await settleChanges()) await reloadOpen();
}

async function reloadOpen() {
  await refreshLibrary();
  const { skill, file } = state;
  if (!skill && file && state.library.entries.some(({ path }) => path === file.path)) {
    state.file = null;
    await openDocument(file.path);
  } else if (skill && state.library.skills.some((item) => item.id === skill.id))
    await loadSkill(skill.id);
  else showLibrary(state.library);
}

async function reloadPath(path) {
  const { skill, file } = state;
  const open = [
    skill && joinPath(skill.id, skill.fileName),
    file && joinPath(getOwner(), file.path),
  ];
  if (open.includes(path)) await reloadOpen();
  else await refreshLibrary();
}

async function refreshInBackground() {
  if (isBusy || !state.library || byId('dialog').open) return;
  const before = state.library;
  const { ok, value } = await window.editor.listSkills();
  if (!ok || isBusy || state.library !== before) return;
  if (JSON.stringify(value) !== JSON.stringify(before)) {
    state.library = value;
    renderLibrary();
  }
  await refreshGit();
}

function getFindTarget() {
  if (isViewOpen()) return getDiffTarget();
  if (byId('workspace').hidden) return null;
  const id =
    !state.skill || state.tab === 'files'
      ? 'file-text'
      : { edit: 'body', source: 'source' }[state.tab];
  if (id === 'file-text' && state.file?.kind !== 'text') return null;
  return { element: byId(id) };
}

function getParents() {
  const parents = state.library.skills
    .filter((skill) => skill.id !== '.')
    .map((skill) => skill.id.split('/').slice(0, -1).join('/') || '.');
  const counts = new Map([['.', 0]]);
  for (const parent of parents) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([parent]) => parent);
}

async function createSkill() {
  if (!(await settleChanges())) return;
  const name = element('input', { dir: 'ltr', autocomplete: 'off', placeholder: 'my-skill' });
  const description = element('textarea', {
    rows: 4,
    className: 'prose',
    placeholder:
      'לדוגמה: מסכם פרוטוקולים של ישיבות לרשימת החלטות ומשימות. להשתמש כשמבקשים סיכום ישיבה, החלטות או משימות מפגישה, גם בלי המילה "פרוטוקול".',
  });
  const parent = element(
    'select',
    { dir: 'ltr' },
    ...getParents().map((path) =>
      element('option', {
        value: path,
        textContent: path === '.' ? state.library.rootName : `${state.library.rootName}/${path}`,
      }),
    ),
  );
  const templates = element(
    'fieldset',
    { className: 'templates' },
    element('legend', { textContent: t('Template') }),
    ...Templates.map((template, index) =>
      element(
        'label',
        { dir: 'rtl' },
        element('input', {
          type: 'radio',
          name: 'template',
          value: template.id,
          checked: index === 0,
        }),
        element('strong', { textContent: template.label }),
        element('span', { className: 'muted', textContent: template.hint }),
      ),
    ),
  );
  const note = element('p', { className: 'note error', role: 'alert' });
  const created = await openDialog({
    title: t('New skill'),
    content: [
      element(
        'label',
        { className: 'field' },
        element('span', {}, t('Name (lowercase letters, digits, hyphens)')),
        name,
      ),
      element(
        'label',
        { className: 'field' },
        element(
          'span',
          {},
          t('Description: what the skill does and which requests should trigger it'),
        ),
        description,
      ),
      element(
        'label',
        { className: 'field', hidden: parent.options.length === 1 },
        element('span', {}, t('Location')),
        parent,
      ),
      templates,
      note,
    ],
    actions: [
      { label: t('Cancel'), value: 'cancel' },
      { label: t('Create'), value: 'submit', kind: 'primary' },
    ],
    onSubmit: async () => {
      const values = { name: name.value.trim(), description: description.value.trim() };
      const problem = getNameProblem(values.name) ?? getDescriptionProblem(values.description);
      note.textContent = problem ?? '';
      if (problem) return null;
      try {
        const templateId = templates.querySelector('input:checked').value;
        return {
          id: await request('createSkill', { ...values, parent: parent.value, templateId }),
        };
      } catch (error) {
        note.textContent = error instanceof RequestError ? error.message : t('Could not create it');
        return null;
      }
    },
  });
  if (!created?.id) return;
  byId('search').value = '';
  await refreshLibrary();
  state.tab = 'edit';
  await loadSkill(created.id);
  showToast(t('Skill created'));
}

async function duplicateSkill() {
  if (!(await settleChanges())) return;
  let copyId;
  const name = await promptDialog({
    title: t('Duplicate skill'),
    label: t('Name for the copy'),
    value: `${state.skill.folderName}-copy`,
    confirm: t('Duplicate'),
    check: async (value) => {
      const problem = getNameProblem(value);
      if (problem) return problem;
      try {
        copyId = await request('duplicateSkill', state.skill.id, value);
        return null;
      } catch (error) {
        return error instanceof RequestError ? error.message : t('Could not duplicate it');
      }
    },
  });
  if (!name) return;
  await refreshLibrary();
  await loadSkill(copyId);
  showToast(t('Copy created'));
}

async function removeSkill() {
  const { skill } = state;
  const files = skill.files.filter((file) => file.type === 'file').length;
  const confirmed = await confirmDialog({
    title: t('Delete {folderName}?', { folderName: skill.folderName }),
    text: t('The whole folder will move to the Recycle Bin. Files: {files}', { files }),
    confirm: t('Delete'),
    kind: 'danger',
  });
  if (!confirmed) return;
  await request('removeSkill', skill.id);
  showLibrary(await request('listSkills'));
  showToast(t('Skill moved to the Recycle Bin'));
}

async function exportSkill() {
  if (!(await settleChanges())) return;
  const path = await request('exportSkill', state.skill.id);
  if (path) showToast(t('Zip exported'));
  if (isDirty()) await loadSkill(state.skill.id);
}

async function renameFolder() {
  const { name } = readSkill(state.skill.raw).fields;
  const id = await request('renameSkill', state.skill.id, name);
  state.skill.id = id;
  state.skill.folderName = name;
  await refreshLibrary();
  renderWorkspace();
  showToast(t('Folder renamed'));
}

async function createFile() {
  if (isFileDirty() && !(await settleChanges())) return;
  const path = await promptDialog({
    title: t('New file'),
    label: t('Path inside the skill'),
    value: 'references/new-file.md',
    confirm: t('Create'),
    check: async (value) => {
      const normalized = normalizeRelativePath(value);
      if (!normalized) return t('Enter a path inside the skill');
      if (!isMarkdownPath(normalized)) return t('The file name must end with .md');
      try {
        await request('createFile', state.skill.id, normalized);
        return null;
      } catch (error) {
        return error instanceof RequestError ? error.message : t('Could not create it');
      }
    },
  });
  if (!path) return;
  state.file = null;
  await refreshFiles();
  await selectFile(normalizeRelativePath(path));
  await refreshLibrary();
}

async function importFiles() {
  const folder = state.file?.path.split('/').slice(0, -1).join('/') ?? '';
  const count = await request('importFiles', state.skill.id, folder);
  if (!count) return;
  await refreshFiles();
  await refreshLibrary();
  showToast(count === 1 ? t('1 file added') : t('{count} files added', { count }));
}

async function removeFile() {
  const { path } = state.file;
  const confirmed = await confirmDialog({
    title: t('Delete {path}?', { path }),
    text: t('The file will move to the Recycle Bin.'),
    confirm: t('Delete'),
    kind: 'danger',
  });
  if (!confirmed) return;
  await request('removeFile', getOwner(), path);
  state.file = null;
  if (state.skill) {
    await refreshFiles();
    await refreshLibrary();
  } else {
    showLibrary(await request('listSkills'));
  }
  showToast(t('File moved to the Recycle Bin'));
}

function collectStaticTexts() {
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const source = node.data.trim().replace(/\s+/g, ' ');
    if (source) texts.push(() => (node.data = node.data.replace(node.data.trim(), t(source))));
  }
  for (const name of ['title', 'placeholder', 'aria-label']) {
    for (const node of document.querySelectorAll(`[${name}]`)) {
      const source = node.getAttribute(name);
      texts.push(() => node.setAttribute(name, t(source)));
    }
  }
  return texts;
}

function showLanguage() {
  const language = getLanguage();
  document.documentElement.lang = language;
  document.dir = language === 'he' ? 'rtl' : 'ltr';
  for (const translate of staticTexts) translate();
  for (const button of byId('language').children) {
    button.setAttribute('aria-pressed', String(button.dataset.language === language));
  }
  renderLibrary();
  renderWorkspace();
  renderGit();
}

async function chooseLanguage(language) {
  closeView();
  setLanguage(language);
  showLanguage();
  await request('setLanguage', language);
}

function getDirection() {
  return document.documentElement.dataset.direction;
}

function showDirection() {
  for (const button of document.querySelectorAll('[data-direction]:is(button)')) {
    button.setAttribute('aria-pressed', String(button.dataset.direction === getDirection()));
  }
}

async function setDirection(direction) {
  document.documentElement.dataset.direction = direction;
  showDirection();
  showPreviews();
  syncFind();
  await request('setDirection', direction);
}

function showPreview(target, body, base) {
  renderPreview(target, body, {
    base,
    direction: getDirection(),
    isLinked: (href) => Boolean(findLinkedFile(href, base)),
  });
  target.onclick = (event) => {
    const link = event.target.closest('a');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href') ?? '';
    if (href === '' || href.startsWith('#')) return;
    const path = findLinkedFile(href, base);
    if (path) action(() => openPath(path))();
    else if (isExternalLink(href)) showToast(t('External links do not open from the editor'));
    else showToast(t('This file is not in the folder you opened'), 'error');
  };
}

function showPreviews() {
  const { skill, file, tab } = state;
  if (skill && tab === 'edit') showPreview(byId('preview'), byId('body').value, skill.id);
  if (file?.kind === 'text' && isMarkdownPath(file.path) && (!skill || tab === 'files')) {
    const { status, body } = readSkill(file.text);
    showPreview(byId('file-preview'), status === 'ok' ? body : file.text, getFileFolder());
  }
}

function schedulePreviews() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(showPreviews, PreviewDelay);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme.id;
  for (const image of document.querySelectorAll('[data-logo]')) image.src = `/logos/${theme.logo}`;
}

async function chooseTheme() {
  const cards = Themes.map((theme) =>
    element(
      'button',
      {
        type: 'button',
        className: 'theme-card',
        'aria-pressed': String(theme.id === document.documentElement.dataset.theme),
        onclick: async () => {
          applyTheme(theme);
          for (const [index, card] of cards.entries()) {
            card.setAttribute('aria-pressed', String(Themes[index] === theme));
          }
          try {
            await request('setTheme', theme.id);
          } catch {
            showToast(t('Your choice was not saved'), 'error');
          }
        },
      },
      element('img', { src: `/logos/${theme.logo}`, alt: '' }),
      element('span', { textContent: t(theme.label) }),
    ),
  );
  await openDialog({
    title: t('Theme'),
    content: [element('div', { className: 'theme-grid' }, ...cards)],
    actions: [{ label: t('Close'), value: 'close', kind: 'primary' }],
  });
}

async function showInfo() {
  const info = await request('getInfo');
  const { logo } = resolveTheme(document.documentElement.dataset.theme);
  const rows = [
    [t('Created by'), t('Ori Cohen')],
    [t('Version'), info.version],
    [t('Built on'), `Electron ${info.electron}`],
    [t('Runtime'), `Chromium ${info.chromium}, Node.js ${info.node}`],
    [t('Libraries'), 'marked, DOMPurify, yaml, fflate'],
    [t('Privacy'), t('Works fully offline. Nothing leaves this computer.')],
    [t('Save'), 'Ctrl+S'],
    [t('Find'), 'Ctrl+F, F3'],
    [t('Scroll without moving the cursor'), 'Ctrl+↑ / Ctrl+↓'],
    [t('Open a referenced file'), t('Ctrl+click its name in the text')],
  ];
  await openDialog({
    title: t('Pitzuach Skill Editor'),
    content: [
      element('img', { className: 'info-logo', src: `/logos/${logo}`, alt: '' }),
      element(
        'dl',
        { className: 'info' },
        ...rows.flatMap(([term, text]) => [
          element('dt', { textContent: term }),
          element('dd', { textContent: text }),
        ]),
      ),
    ],
    actions: [{ label: t('Close'), value: 'close', kind: 'primary' }],
  });
}

function applyFormat(editor, name) {
  const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd);
  editor.focus();
  document.execCommand('insertText', false, FormatActions[name](selected));
}

function bindEvents() {
  bindGit({
    action,
    request,
    settleChanges,
    refreshLibrary,
    renderLibrary,
    reloadPath,
    openPath,
    getOpenPath,
    isDirty,
  });
  const save = action(async () => {
    if (isDirty() && (await saveAll())) showToast(t('Saved'));
  });
  byId('open-library').onclick = action(openLibrary);
  byId('themes').hidden = Themes.length < 2;
  byId('info').onclick = action(showInfo);
  byId('themes').onclick = action(chooseTheme);
  byId('refresh').onclick = action(reload);
  byId('new-skill').onclick = action(createSkill);
  byId('welcome-action').onclick = action(() => (state.library ? createSkill() : openLibrary()));
  byId('search').oninput = renderLibrary;
  byId('save').onclick = save;
  byId('duplicate').onclick = action(duplicateSkill);
  byId('export').onclick = action(exportSkill);
  byId('remove').onclick = action(removeSkill);
  byId('file-new').onclick = action(createFile);
  byId('file-import').onclick = action(importFiles);
  byId('file-remove').onclick = action(removeFile);

  byId('field-name').oninput = ({ target }) =>
    updateRaw(setSkillField(state.skill.raw, 'name', target.value));
  byId('field-description').oninput = ({ target }) =>
    updateRaw(setSkillField(state.skill.raw, 'description', target.value));
  byId('body').oninput = ({ target }) => {
    updateRaw(setSkillBody(state.skill.raw, target.value));
    schedulePreviews();
  };
  byId('source').oninput = ({ target }) => updateRaw(target.value);
  byId('file-text').oninput = ({ target }) => {
    state.file.text = target.value;
    renderDirty();
    schedulePreviews();
  };
  bindReferences(byId('body'), getOwner);
  bindReferences(byId('source'), getOwner);
  bindReferences(byId('file-text'), getFileFolder);
  byId('language').onclick = ({ target }) => {
    if (target.dataset.language) action(() => chooseLanguage(target.dataset.language))();
  };
  for (const button of document.querySelectorAll('[data-direction]:is(button)')) {
    button.onclick = action(() => setDirection(button.dataset.direction));
  }
  for (const [bar, editor] of [
    ['format-bar', 'body'],
    ['file-format-bar', 'file-text'],
  ]) {
    byId(bar).onclick = ({ target }) => {
      if (target.dataset.format) applyFormat(byId(editor), target.dataset.format);
    };
  }

  const tabs = [...document.querySelectorAll('[role="tab"]')];
  for (const [index, tab] of tabs.entries()) {
    tab.onclick = () => {
      state.tab = tab.dataset.tab;
      renderTab();
    };
    tab.onkeydown = ({ key }) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[key] * (document.dir === 'rtl' ? -1 : 1);
      if (!step) return;
      const next = tabs[(index + step + tabs.length) % tabs.length];
      next.click();
      next.focus();
    };
  }

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyS') {
      event.preventDefault();
      if (!byId('dialog').open) save();
    }
  });
  bindFind(getFindTarget);
  window.addEventListener('focus', () => {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(refreshInBackground, FocusDelay);
  });
  for (const type of ['dragover', 'drop']) {
    document.addEventListener(type, (event) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    });
  }
  window.editor.onCloseRequested(
    action(async () => {
      if (byId('dialog').open) return;
      if (await settleChanges()) await request('closeWindow');
    }),
  );
}

bindEvents();
setLanguage(document.documentElement.lang);
showLanguage();
showDirection();
showLibrary(null);
action(async () => {
  const buttons = [byId('open-library'), byId('welcome-action')];
  for (const button of buttons) button.disabled = true;
  try {
    const library = await request('restoreLibrary');
    if (library) showLibrary(library);
  } finally {
    for (const button of buttons) button.disabled = false;
  }
})();
