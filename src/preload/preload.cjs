const { contextBridge, ipcRenderer } = require('electron');

const call =
  (channel) =>
  (...args) =>
    ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('editor', {
  restoreLibrary: call('library:restore'),
  chooseLibrary: call('library:choose'),
  listSkills: call('library:list'),
  readSkill: call('skill:read'),
  createSkill: call('skill:create'),
  duplicateSkill: call('skill:duplicate'),
  renameSkill: call('skill:rename'),
  removeSkill: call('skill:remove'),
  exportSkill: call('skill:export'),
  listFiles: call('file:list'),
  readFile: call('file:read'),
  writeFile: call('file:write'),
  createFile: call('file:create'),
  removeFile: call('file:remove'),
  importFiles: call('file:import'),
  gitStatus: call('git:status'),
  gitDiff: call('git:diff'),
  gitHistory: call('git:history'),
  gitShow: call('git:show'),
  gitStage: call('git:stage'),
  gitUnstage: call('git:unstage'),
  gitDiscard: call('git:discard'),
  gitIdentity: call('git:identity'),
  gitSetIdentity: call('git:set-identity'),
  gitCommit: call('git:commit'),
  getInfo: call('app:info'),
  setTheme: call('theme:set'),
  setLanguage: call('language:set'),
  setDirection: call('direction:set'),
  setDirty: call('window:dirty'),
  closeWindow: call('window:close'),
  onCloseRequested: (listener) => {
    ipcRenderer.on('window:close-requested', () => listener());
  },
});
