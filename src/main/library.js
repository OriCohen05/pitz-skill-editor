import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { zipSync } from 'fflate';
import {
  buildSkill,
  getDescriptionProblem,
  getNameProblem,
  joinPath,
  readSkill,
  setSkillField,
  SkillFileName,
  validateSkill,
} from '../shared/skill-format.js';
import { t } from '../shared/i18n.js';
import { Templates } from '../shared/templates.js';

const MaxEntries = 20000;
const MaxFiles = 5000;
const MaxTextBytes = 2 * 1024 * 1024;
const MaxExportBytes = 500 * 1024 * 1024;
const IgnoredFolders = new Set(['.git', 'node_modules']);
const TransientErrors = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RootId = '.';

export class LibraryError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function hashOf(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function decodeText(buffer) {
  if (buffer.includes(0)) return null;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    const bom = decoded.startsWith('\uFEFF');
    const text = bom ? decoded.slice(1) : decoded;
    const eol = /\r\n/.test(text) ? '\r\n' : '\n';
    return { text: text.replace(/\r\n?/g, '\n'), format: { bom, eol } };
  } catch {
    return null;
  }
}

function encodeText(text, format) {
  const normalized = text.replace(/\r\n?/g, '\n');
  const content = format?.eol === '\r\n' ? normalized.replaceAll('\n', '\r\n') : normalized;
  return Buffer.from(`${format?.bom ? '\uFEFF' : ''}${content}`, 'utf8');
}

function toPosix(path) {
  return path.split(sep).join('/');
}

export function isInside(parent, child) {
  const path = relative(parent, child);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function hasControlCharacter(value) {
  return [...value].some((character) => character.charCodeAt(0) < 32);
}

function assertSegment(segment) {
  if (
    segment === '' ||
    segment === '.' ||
    segment === '..' ||
    segment.length > 200 ||
    /[<>:"/\\|?*]/.test(segment) ||
    hasControlCharacter(segment) ||
    /[. ]$/.test(segment) ||
    /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment)
  ) {
    throw new LibraryError('BAD_NAME', t('Invalid name: {name}', { name: segment }));
  }
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function writeAtomic(path, data) {
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, data, { flag: 'wx' });
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(temporary, path);
        return;
      } catch (error) {
        if (attempt === 4 || !TransientErrors.has(error.code)) throw error;
        await delay(60 * (attempt + 1));
      }
    }
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function walk(folder) {
  const entries = [];
  const visit = async (current, prefix) => {
    const children = await readdir(current, { withFileTypes: true });
    children.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const child of children) {
      if (entries.length >= MaxFiles) {
        throw new LibraryError(
          'TOO_MANY',
          t('The folder has more than {MaxFiles} files', { MaxFiles }),
        );
      }
      const path = `${prefix}${child.name}`;
      if (child.isDirectory()) {
        if (IgnoredFolders.has(child.name)) continue;
        entries.push({ path, type: 'folder', size: 0 });
        await visit(join(current, child.name), `${path}/`);
      } else if (child.isFile()) {
        const { size } = await stat(join(current, child.name));
        entries.push({ path, type: 'file', size });
      }
    }
  };
  await visit(folder, '');
  return entries;
}

export class Library {
  constructor(root, { trash }) {
    this.root = resolve(root);
    this.trash = trash;
  }

  async open() {
    const info = await stat(this.root);
    if (!info.isDirectory()) throw new LibraryError('ENOTDIR', t('This path is not a folder'));
    this.realRoot = await realpath(this.root);
    return this;
  }

  async locate(...parts) {
    const segments = parts
      .filter((part) => part !== '' && part !== RootId)
      .flatMap((part) => part.split('/'));
    segments.forEach((segment) => {
      if (
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment.includes('\\') ||
        segment.includes('\0')
      ) {
        throw new LibraryError('OUTSIDE', t('The path is outside the library'));
      }
    });
    const target = resolve(this.root, ...segments);
    if (!isInside(this.root, target))
      throw new LibraryError('OUTSIDE', t('The path is outside the library'));
    let ancestor = target;
    while (!(await exists(ancestor))) ancestor = dirname(ancestor);
    if (!isInside(this.realRoot, await realpath(ancestor))) {
      throw new LibraryError('OUTSIDE', t('The path is outside the library'));
    }
    return target;
  }

  folderNameOf(id) {
    return id === RootId ? basename(this.root) : id.split('/').at(-1);
  }

  async findSkillFile(folder) {
    const entries = await readdir(folder, { withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
    return files.includes(SkillFileName)
      ? SkillFileName
      : files.find((name) => name.toLowerCase() === SkillFileName.toLowerCase());
  }

  async scan() {
    const entries = [];
    const folders = [''];
    for (const folder of folders) {
      let children;
      try {
        children = await readdir(join(this.root, folder), { withFileTypes: true });
      } catch (error) {
        if (folder === '') throw error;
        continue;
      }
      for (const child of children) {
        const isFolder = child.isDirectory();
        if (!isFolder && !child.isFile()) continue;
        if (isFolder && IgnoredFolders.has(child.name)) continue;
        if (entries.length === MaxEntries) return { entries, isPartial: true };
        const path = joinPath(folder, child.name);
        entries.push({ path, type: isFolder ? 'folder' : 'file' });
        if (isFolder) folders.push(path);
      }
    }
    return { entries, isPartial: false };
  }

  async list() {
    const { entries, isPartial } = await this.scan();
    const skillFiles = new Map();
    for (const { path, type } of entries) {
      const name = path.split('/').at(-1);
      if (type !== 'file' || name.toLowerCase() !== SkillFileName.toLowerCase()) continue;
      const id = path.split('/').slice(0, -1).join('/') || RootId;
      if (!skillFiles.has(id) || name === SkillFileName) skillFiles.set(id, name);
    }
    const isNested = (id) =>
      id !== RootId &&
      (skillFiles.has(RootId) ||
        id.split('/').some((_, index, parts) => skillFiles.has(parts.slice(0, index).join('/'))));
    const skills = [];
    for (const [id, fileName] of skillFiles) {
      if (!isNested(id)) skills.push(await this.summarize(id, fileName));
    }
    skills.sort((a, b) => a.folderName.localeCompare(b.folderName, 'en'));
    return {
      root: this.root,
      rootName: basename(this.root) || this.root,
      skills,
      entries,
      isPartial,
    };
  }

  async summarize(id, fileName) {
    const folderName = this.folderNameOf(id);
    const summary = {
      id,
      folderName,
      name: folderName,
      description: '',
      errors: 0,
      warnings: 0,
    };
    try {
      const folder = await this.locate(id);
      const files = (await walk(folder)).map((entry) => entry.path);
      const decoded = decodeText(await readFile(join(folder, fileName)));
      if (!decoded) return { ...summary, errors: 1 };
      const { fields } = readSkill(decoded.text);
      const issues = validateSkill({ raw: decoded.text, folderName, fileName, files });
      return {
        ...summary,
        name: typeof fields.name === 'string' && fields.name ? fields.name : folderName,
        description: typeof fields.description === 'string' ? fields.description : '',
        errors: issues.filter((issue) => issue.level === 'error').length,
        warnings: issues.filter((issue) => issue.level === 'warning').length,
      };
    } catch {
      return { ...summary, errors: 1 };
    }
  }

  async read(id) {
    const folder = await this.locate(id);
    const fileName = await this.findSkillFile(folder);
    if (!fileName) throw new LibraryError('ENOENT', t('The folder has no SKILL.md file'));
    const file = await this.readText(id, fileName);
    if (file.kind !== 'text') {
      throw new LibraryError(
        'NOT_TEXT',
        t('SKILL.md is too large or is not UTF-8, so it was not opened'),
      );
    }
    return {
      id,
      folderName: this.folderNameOf(id),
      fileName,
      raw: file.text,
      version: file.version,
      files: await walk(folder),
    };
  }

  async files(id) {
    return walk(await this.locate(id));
  }

  async readText(id, path) {
    const target = await this.locate(id, path);
    const info = await stat(target);
    if (info.size > MaxTextBytes) return { kind: 'large', size: info.size };
    const buffer = await readFile(target);
    const decoded = decodeText(buffer);
    if (!decoded) return { kind: 'binary', size: info.size };
    return { kind: 'text', text: decoded.text, version: hashOf(buffer), size: info.size };
  }

  async writeText(id, path, text, version) {
    const target = await this.locate(id, path);
    let format;
    try {
      const current = await readFile(target);
      if (version !== null && hashOf(current) !== version) return { conflict: true };
      format = decodeText(current)?.format;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (version !== null) return { conflict: true };
      await mkdir(dirname(target), { recursive: true });
    }
    const data = encodeText(text, format);
    await writeAtomic(target, data);
    return { conflict: false, version: hashOf(data) };
  }

  async create({ parent, name, description, templateId }) {
    const problem = getNameProblem(name) ?? getDescriptionProblem(description);
    if (problem) throw new LibraryError('BAD_NAME', problem);
    const template = Templates.find((item) => item.id === templateId);
    if (!template) throw new LibraryError('BAD_TEMPLATE', t('Template not found'));
    const folder = await this.claimFolder(parent, name);
    const contents = {
      [SkillFileName]: buildSkill({ name, description, body: template.body }),
      ...template.files,
    };
    for (const [path, text] of Object.entries(contents)) {
      const target = join(folder, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, text, { encoding: 'utf8', flag: 'wx' });
    }
    return toPosix(relative(this.root, folder));
  }

  async claimFolder(parent, name) {
    assertSegment(name);
    if (await this.findSkillFile(await this.locate(parent))) {
      throw new LibraryError(
        'NESTED',
        t('A skill cannot be created inside another skill. Open the parent folder'),
      );
    }
    const folder = await this.locate(parent, name);
    try {
      await mkdir(folder);
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw new LibraryError('EEXIST', t('A folder named {name} already exists', { name }));
      }
      throw error;
    }
    return folder;
  }

  assertNotRoot(id) {
    if (id === RootId) {
      throw new LibraryError(
        'ROOT',
        t('This skill is the folder you opened. Open its parent folder'),
      );
    }
  }

  async duplicate(id, name) {
    this.assertNotRoot(id);
    const problem = getNameProblem(name);
    if (problem) throw new LibraryError('BAD_NAME', problem);
    const source = await this.locate(id);
    const entries = await walk(source);
    const parent = id.split('/').slice(0, -1).join('/') || RootId;
    const folder = await this.claimFolder(parent, name);
    for (const entry of entries) {
      const target = join(folder, ...entry.path.split('/'));
      if (entry.type === 'folder') await mkdir(target, { recursive: true });
      else await copyFile(join(source, ...entry.path.split('/')), target, constants.COPYFILE_EXCL);
    }
    const copyId = toPosix(relative(this.root, folder));
    const skill = await this.read(copyId);
    if (readSkill(skill.raw).status === 'ok') {
      const raw = setSkillField(skill.raw, 'name', name);
      await this.writeText(copyId, skill.fileName, raw, skill.version);
    }
    return copyId;
  }

  async renameFolder(id, name) {
    this.assertNotRoot(id);
    const problem = getNameProblem(name);
    if (problem) throw new LibraryError('BAD_NAME', problem);
    const source = await this.locate(id);
    const target = join(dirname(source), name);
    const isCaseChange = basename(source).toLowerCase() === name.toLowerCase();
    if (!isCaseChange && (await exists(target))) {
      throw new LibraryError('EEXIST', t('A folder named {name} already exists', { name }));
    }
    await rename(source, target);
    return toPosix(relative(this.root, target));
  }

  async remove(id) {
    this.assertNotRoot(id);
    await this.trash(await this.locate(id));
  }

  async createFile(id, path) {
    path.split('/').forEach(assertSegment);
    const target = await this.locate(id, path);
    if (await exists(target))
      throw new LibraryError('EEXIST', t('A file named {path} already exists', { path }));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, '', { flag: 'wx' });
  }

  async importFiles(id, folder, sources) {
    const target = await this.locate(id, folder);
    const names = sources.map((source) => basename(source));
    for (const name of names) {
      if (await exists(join(target, name))) {
        throw new LibraryError('EEXIST', t('A file named {name} already exists', { name }));
      }
    }
    await mkdir(target, { recursive: true });
    for (const [index, source] of sources.entries()) {
      await copyFile(source, join(target, names[index]), constants.COPYFILE_EXCL);
    }
    return names.length;
  }

  async removeFile(id, path) {
    const folder = await this.locate(id);
    if (path === '' || path === (await this.findSkillFile(folder))) {
      throw new LibraryError(
        'PROTECTED',
        t('SKILL.md cannot be deleted on its own. Delete the whole skill instead'),
      );
    }
    await this.trash(await this.locate(id, path));
  }

  async buildZip(id) {
    const folder = await this.locate(id);
    const folderName = this.folderNameOf(id);
    const entries = await walk(folder);
    const total = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (total > MaxExportBytes)
      throw new LibraryError('TOO_LARGE', t('The skill is larger than 500 MB'));
    const contents = {};
    for (const entry of entries) {
      const path = `${folderName}/${entry.path}`;
      contents[entry.type === 'folder' ? `${path}/` : path] =
        entry.type === 'folder'
          ? new Uint8Array(0)
          : new Uint8Array(await readFile(join(folder, ...entry.path.split('/'))));
    }
    return zipSync(contents, { level: 6 });
  }

  async exportZip(id, destination) {
    await writeAtomic(destination, await this.buildZip(id));
  }
}
