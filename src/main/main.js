import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from 'electron';
import { Git } from './git.js';
import { Library, LibraryError } from './library.js';
import { getLanguage, setLanguage, t } from '../shared/i18n.js';
import { resolveDirection, resolveTheme } from '../shared/themes.js';
import { AppOrigin, createHandler, Scheme } from './protocol.js';

const SystemErrors = {
  ENOENT: 'The file or folder no longer exists',
  ENOTDIR: 'This path is not a folder',
  EACCES: 'No permission to access the file or folder',
  EPERM: 'The file is locked, or you have no permission to change it',
  EBUSY: 'The file is open in another program',
  EROFS: 'The folder is read-only',
  ENOSPC: 'Not enough disk space',
  EEXIST: 'A file or folder with this name already exists',
  ENAMETOOLONG: 'The path is too long',
};
const settingsPath = () => join(app.getPath('userData'), 'settings.json');

let mainWindow = null;
let library = null;
let git = null;
let settings = {};
let isDirty = false;
let canClose = false;

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');

protocol.registerSchemesAsPrivileged([
  { scheme: Scheme, privileges: { standard: true, secure: true } },
]);

async function readSettings() {
  try {
    const saved = JSON.parse(await readFile(settingsPath(), 'utf8'));
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}

async function saveSettings(changes) {
  settings = { ...settings, ...changes };
  try {
    await mkdir(dirname(settingsPath()), { recursive: true });
    await writeFile(settingsPath(), JSON.stringify(settings), 'utf8');
  } catch (error) {
    console.error(error);
  }
}

async function trash(path) {
  try {
    await shell.trashItem(path);
  } catch (error) {
    console.error(error);
    throw new LibraryError('TRASH', t('Could not move to the Recycle Bin, so nothing was deleted'));
  }
}

async function openLibrary(root) {
  library = await new Library(root, { trash }).open();
  git = new Git(library, { trash });
  const listing = await library.list();
  await saveSettings({ lastRoot: root });
  updateTitle();
  return listing;
}

function getTitle() {
  const name = t('Pitzuach – Skill Editor');
  return library ? `${basename(library.root) || library.root} – ${name}` : name;
}

function updateTitle() {
  mainWindow.setTitle(getTitle());
}

function getThemeIcon({ logo }) {
  return fileURLToPath(new URL(`../../logos/${logo}`, import.meta.url));
}

function requireLibrary() {
  if (!library) throw new LibraryError('NO_LIBRARY', t('Open a folder first'));
  return library;
}

function requireGit() {
  requireLibrary();
  return git;
}

function handle(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!event.senderFrame?.url.startsWith(`${AppOrigin}/ui/`)) {
      return { ok: false, code: 'DENIED', message: t('The request was blocked') };
    }
    try {
      return { ok: true, value: await handler(...args) };
    } catch (error) {
      if (!(error instanceof LibraryError)) console.error(error);
      const message =
        error instanceof LibraryError
          ? error.message
          : t(SystemErrors[error.code] ?? 'Something went wrong');
      return { ok: false, code: error.code ?? 'UNKNOWN', message };
    }
  });
}

function registerHandlers() {
  handle('library:restore', async () => {
    const { lastRoot } = settings;
    if (typeof lastRoot !== 'string') return null;
    try {
      return await openLibrary(lastRoot);
    } catch {
      library = null;
      return null;
    }
  });
  handle('library:choose', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: t('Open a skills folder'),
      defaultPath: library?.root,
      properties: ['openDirectory', 'createDirectory'],
    });
    return canceled ? null : openLibrary(filePaths[0]);
  });
  handle('library:list', () => requireLibrary().list());
  handle('skill:read', (id) => requireLibrary().read(id));
  handle('skill:create', (options) => requireLibrary().create(options));
  handle('skill:duplicate', (id, name) => requireLibrary().duplicate(id, name));
  handle('skill:rename', (id, name) => requireLibrary().renameFolder(id, name));
  handle('skill:remove', (id) => requireLibrary().remove(id));
  handle('skill:export', async (id) => {
    const source = requireLibrary();
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: t('Export zip'),
      defaultPath: `${source.folderNameOf(id)}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    });
    if (canceled) return null;
    await source.exportZip(id, filePath);
    return filePath;
  });
  handle('file:list', (id) => requireLibrary().files(id));
  handle('file:read', (id, path) => requireLibrary().readText(id, path));
  handle('file:write', (id, path, text, version) =>
    requireLibrary().writeText(id, path, text, version),
  );
  handle('file:create', (id, path) => requireLibrary().createFile(id, path));
  handle('file:remove', (id, path) => requireLibrary().removeFile(id, path));
  handle('file:import', async (id, folder) => {
    const target = requireLibrary();
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: t('Add files'),
      properties: ['openFile', 'multiSelections'],
    });
    return canceled ? 0 : target.importFiles(id, folder, filePaths);
  });
  handle('git:status', () => requireGit().status());
  handle('git:diff', (path, isStaged) => requireGit().diff(path, isStaged));
  handle('git:history', (path) => requireGit().history(path));
  handle('git:show', (id, path, from) => requireGit().show(id, path, from));
  handle('git:stage', (paths) => requireGit().stage(paths));
  handle('git:unstage', (paths) => requireGit().unstage(paths));
  handle('git:discard', (path) => requireGit().discard(path));
  handle('git:identity', () => requireGit().identity());
  handle('git:set-identity', (identity) => requireGit().setIdentity(identity));
  handle('git:commit', (message) => requireGit().commit(message));
  handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
  }));
  handle('theme:set', async (id) => {
    const theme = resolveTheme(id);
    mainWindow.setIcon(getThemeIcon(theme));
    await saveSettings({ theme: theme.id });
  });
  handle('language:set', (language) => {
    setLanguage(language);
    updateTitle();
    return saveSettings({ language: getLanguage() });
  });
  handle('direction:set', (direction) => saveSettings({ direction: resolveDirection(direction) }));
  handle('window:dirty', (dirty) => {
    isDirty = Boolean(dirty);
  });
  handle('window:close', () => {
    canClose = true;
    mainWindow.close();
  });
}

function lockDownSession() {
  const current = session.defaultSession;
  current.setSpellCheckerEnabled(false);
  current.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  current.setPermissionCheckHandler(() => false);
  current.on('will-download', (event) => event.preventDefault());
  current.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !url.startsWith(`${AppOrigin}/`) && !url.startsWith('data:image/') });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: getTitle(),
    icon: getThemeIcon(resolveTheme(settings.theme)),
    backgroundColor: '#fbf6f1',
    webPreferences: {
      preload: fileURLToPath(new URL('../preload/preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  const { webContents } = mainWindow;
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (event) => event.preventDefault());
  webContents.on('page-title-updated', (event) => event.preventDefault());
  webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit') return;
    canClose = true;
    dialog.showErrorBox(getTitle(), t('The window crashed. Please start the app again.'));
    app.quit();
  });
  webContents.on('context-menu', (_event, { isEditable, editFlags, selectionText }) => {
    if (!isEditable && !selectionText) return;
    Menu.buildFromTemplate([
      { label: t('Undo'), role: 'undo', visible: isEditable, enabled: editFlags.canUndo },
      { type: 'separator', visible: isEditable },
      { label: t('Cut'), role: 'cut', visible: isEditable, enabled: editFlags.canCut },
      { label: t('Copy'), role: 'copy', enabled: editFlags.canCopy },
      { label: t('Paste'), role: 'paste', visible: isEditable, enabled: editFlags.canPaste },
      { label: t('Select all'), role: 'selectAll' },
    ]).popup({ window: mainWindow });
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (event) => {
    if (canClose || !isDirty) return;
    event.preventDefault();
    webContents.send('window:close-requested');
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.loadURL(`${AppOrigin}/ui/index.html`);
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    settings = await readSettings();
    setLanguage(settings.language);
    app.setAppUserModelId('com.pitzuach.skill-editor');
    Menu.setApplicationMenu(null);
    lockDownSession();
    protocol.handle(
      Scheme,
      createHandler({
        getLibrary: () => library,
        getDirection: () => resolveDirection(settings.direction),
        getLanguage,
        getTheme: () => resolveTheme(settings.theme),
      }),
    );
    registerHandlers();
    createWindow();
  });
} else {
  app.quit();
}
