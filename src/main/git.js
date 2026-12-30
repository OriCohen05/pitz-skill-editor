import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { buildAddedRows, isOnlyLineEndings, parsePatch } from '../shared/diff.js';
import { t } from '../shared/i18n.js';
import { joinPath, normalizeRelativePath } from '../shared/skill-format.js';
import { isInside, LibraryError } from './library.js';

const ReadTimeout = 30_000;
const WriteTimeout = 5 * 60_000;
const MaxOutput = 64 * 1024 * 1024;
const MaxPatch = 8 * 1024 * 1024;
const MaxCommits = 100;
const MaxMessage = 600;
const MinVersion = [2, 25];
const FullContext = '-U1000000';
const CommitId = /^[0-9a-f]{40,64}$/;
const ConflictMarker = /^(?:<{7}|>{7})(?: |$)/m;
const FixedConfig = [
  'core.fsmonitor=false',
  'diff.relative=false',
  'diff.suppressBlankEmpty=false',
  'i18n.commitEncoding=UTF-8',
  'log.showRoot=true',
].flatMap((setting) => ['-c', setting]);
const PatchOptions = [
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--ignore-submodules=all',
  '--find-renames',
  FullContext,
];
const ListedPaths = ['--pathspec-from-file=-', '--pathspec-file-nul'];
const DroppedVariables = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_EXTERNAL_DIFF',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
];

export async function findGit(root, { env = process.env, platform = process.platform } = {}) {
  const isWindows = platform === 'win32';
  const path = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '';
  const folders = path.split(delimiter).map((folder) => folder.replace(/^"(.*)"$/, '$1'));
  if (isWindows) {
    for (const name of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
      if (env[name]) folders.push(join(env[name], 'Git', 'cmd'));
    }
    if (env.LOCALAPPDATA) folders.push(join(env.LOCALAPPDATA, 'Programs', 'Git', 'cmd'));
  }
  for (const folder of folders) {
    if (!isAbsolute(folder) || isInside(root, folder)) continue;
    const candidate = join(folder, isWindows ? 'git.exe' : 'git');
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

function getEnvironment({ isWrite, runsHooks }) {
  const env = { ...process.env };
  for (const name of DroppedVariables) delete env[name];
  return {
    ...env,
    LC_ALL: 'C.UTF-8',
    LANGUAGE: 'C',
    GIT_NO_LAZY_FETCH: '1',
    GIT_PAGER: '',
    GIT_TERMINAL_PROMPT: '0',
    ...(isWrite ? {} : { GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '' }),
    ...(runsHooks ? {} : { GIT_LITERAL_PATHSPECS: '1' }),
  };
}

function toEntries(records, prefix) {
  const staged = [];
  const changes = [];
  const getLocal = (path) => (path.startsWith(prefix) ? path.slice(prefix.length) : null);
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const [kind, state] = record.split(' ', 2);
    if (kind === '?') {
      const path = getLocal(record.slice(2));
      if (path) changes.push({ path, status: 'U' });
      continue;
    }
    const position = { 1: 8, 2: 9, u: 10 }[kind];
    if (!position) continue;
    const from = kind === '2' ? getLocal(records[(index += 1)]) : null;
    const path = getLocal(record.split(' ').slice(position).join(' '));
    if (!path) continue;
    if (kind === 'u') {
      changes.push({ path, status: '!' });
      continue;
    }
    const letter = (value) => (value === 'T' ? 'M' : value);
    if (state[0] !== '.') {
      staged.push({ path, status: letter(state[0]), ...(state[0] === 'R' && from && { from }) });
    }
    if (state[1] !== '.') {
      changes.push({ path, status: letter(state[1]), ...(state[1] === 'R' && from && { from }) });
    }
  }
  return { staged, changes };
}

export class Git {
  constructor(library, { trash, executable }) {
    this.library = library;
    this.trash = trash;
    this.executable = executable;
    this.queue = Promise.resolve();
  }

  async run(args, options = {}) {
    const { input, isWrite = false, runsHooks = false } = options;
    const { cwd = this.library.root, limit = MaxOutput } = options;
    this.executable ??= await findGit(this.library.root);
    if (!this.executable) throw new LibraryError('NO_GIT', t('Git was not found on this computer'));
    const { code, stdout, stderr } = await new Promise((resolve, reject) => {
      const child = spawn(this.executable, [...FixedConfig, ...args], {
        cwd,
        env: getEnvironment({ isWrite, runsHooks }),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const output = { stdout: [], stderr: [] };
      let size = 0;
      const stop = (error) => {
        child.kill();
        reject(error);
      };
      const timer = setTimeout(
        () => stop(new LibraryError('TIMEOUT', t('Git took too long and was stopped'))),
        isWrite ? WriteTimeout : ReadTimeout,
      );
      for (const name of ['stdout', 'stderr']) {
        child[name].on('data', (chunk) => {
          size += chunk.length;
          if (size > limit) stop(new LibraryError('TOO_LARGE', t('This is too large to show')));
          else output[name].push(chunk);
        });
      }
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        resolve({
          code: exitCode,
          stdout: Buffer.concat(output.stdout).toString('utf8'),
          stderr: Buffer.concat(output.stderr).toString('utf8'),
        });
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(input ?? '');
    });
    if (code === 0) return stdout;
    const message = (stderr.trim() || stdout.trim()).slice(-MaxMessage);
    const error = new LibraryError('GIT', message || t('Git could not finish the action'));
    error.exitCode = code;
    error.output = stderr;
    throw error;
  }

  write(task) {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  async status() {
    try {
      const [, major, minor] = (await this.run(['--version'])).match(/(\d+)\.(\d+)/) ?? [];
      if (major * 1000 + Number(minor) < MinVersion[0] * 1000 + MinVersion[1]) {
        return { state: 'old' };
      }
      const [top, prefix = ''] = (
        await this.run(['rev-parse', '--show-toplevel', '--show-prefix'])
      ).split('\n');
      if (!top) return { state: 'no-repo' };
      this.top = top;
      this.prefix = prefix;
    } catch (error) {
      if (error.code === 'NO_GIT') return { state: 'no-git' };
      const [command, path] =
        error.output?.match(/git config --global --add safe\.directory (.+)/) ?? [];
      if (command) {
        return {
          state: 'unsafe',
          command: command.replace(path, `"${path.trim().replace(/^'(.*)'$/, '$1')}"`),
        };
      }
      if (/not a git repository|must be run in a work tree/.test(error.output)) {
        return { state: 'no-repo' };
      }
      throw error;
    }
    const [output, stagedNames] = await Promise.all([
      this.run([
        'status',
        '--porcelain=v2',
        '-z',
        '--branch',
        '--untracked-files=all',
        '--ignore-submodules=all',
        '--',
        '.',
      ]),
      this.prefix
        ? this.run([
            'diff',
            '--cached',
            '--name-only',
            '--no-renames',
            '--no-ext-diff',
            '--ignore-submodules=all',
            '-z',
          ])
        : '',
    ]);
    const records = output.split('\0').filter(Boolean);
    const getHeader = (name) =>
      records.find((record) => record.startsWith(`# ${name} `))?.slice(name.length + 3);
    return {
      state: 'ok',
      branch: getHeader('branch.head') ?? '',
      isInitial: getHeader('branch.oid') === '(initial)',
      ...toEntries(records, this.prefix),
      outside: stagedNames.split('\0').filter((path) => path && !path.startsWith(this.prefix)),
    };
  }

  async getStatus() {
    const status = await this.status();
    if (status.state !== 'ok') {
      throw new LibraryError('NO_REPO', t('This folder is not in a Git repository'));
    }
    return status;
  }

  async findEntry(path, { isStaged = false } = {}) {
    const status = await this.getStatus();
    const entry = status[isStaged ? 'staged' : 'changes'].find((item) => item.path === path);
    if (!entry) throw new LibraryError('NO_CHANGE', t('This file has no changes any more'));
    return entry;
  }

  async diff(path, isStaged) {
    const entry = await this.findEntry(path, { isStaged });
    if (entry.status === '!') return { kind: 'conflict' };
    if (entry.status === 'U') {
      const file = await this.library.readText('.', path);
      if (file.kind !== 'text') return { kind: file.kind };
      return { kind: 'text', rows: buildAddedRows(file.text) };
    }
    const patch = await this.run(
      [
        'diff',
        ...PatchOptions,
        ...(isStaged ? ['--cached'] : []),
        '--',
        ...(entry.from ? [entry.from] : []),
        path,
      ],
      { limit: MaxPatch },
    );
    return this.describe(patch);
  }

  describe(patch) {
    const { rows, isBinary } = parsePatch(patch);
    if (isBinary) return { kind: 'binary' };
    if (rows.length === 0) return { kind: 'empty' };
    return { kind: isOnlyLineEndings(rows) ? 'endings' : 'text', rows };
  }

  async history(path) {
    await this.library.locate('.', path);
    const status = await this.getStatus();
    if (status.isInitial) return [];
    const output = await this.run([
      'log',
      '--follow',
      '--no-show-signature',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--encoding=UTF-8',
      '--name-status',
      '-z',
      `--max-count=${MaxCommits}`,
      '--format=%x1e%H%x1f%an%x1f%aI%x1f%s%x1f',
      '--',
      path,
    ]);
    let current = joinPath(this.prefix.replace(/\/$/, ''), path);
    return output
      .split('\x1e')
      .slice(1)
      .map((record) => {
        const [id, author, date, subject, rest] = record.split('\x1f');
        const names = rest
          .split('\0')
          .map((name) => name.replace(/^\n/, ''))
          .filter(Boolean);
        const commit = { id, author, date, subject, path: names.at(-1) ?? current };
        if (names.length === 3) commit.from = names[1];
        current = commit.from ?? commit.path;
        return commit;
      });
  }

  async show(id, path, from) {
    const paths = [from, path].filter(Boolean);
    if (!CommitId.test(id) || paths.some((name) => normalizeRelativePath(name) !== name)) {
      throw new LibraryError('BAD_NAME', t('The request was blocked'));
    }
    await this.getStatus();
    const patch = await this.run(
      [
        'show',
        '--format=',
        '--no-show-signature',
        '-m',
        '--first-parent',
        ...PatchOptions,
        id,
        '--',
        ...paths,
      ],
      { cwd: this.top, limit: MaxPatch },
    );
    return this.describe(patch);
  }

  async listPaths(paths, isStaged) {
    const status = await this.getStatus();
    const entries = new Map(
      status[isStaged ? 'staged' : 'changes'].map((item) => [item.path, item]),
    );
    const known = paths.filter((path) => entries.has(path));
    if (known.length === 0) {
      throw new LibraryError('NO_CHANGE', t('This file has no changes any more'));
    }
    await Promise.all(known.map((path) => this.library.locate('.', path)));
    return known.map((path) => entries.get(path));
  }

  stage(paths) {
    return this.write(async () => {
      const entries = await this.listPaths(paths, false);
      for (const { path, status } of entries) {
        if (status !== '!') continue;
        const text = await readFile(await this.library.locate('.', path), 'utf8').catch(() => '');
        if (ConflictMarker.test(text)) {
          throw new LibraryError(
            'CONFLICT',
            t('{path} still has conflict marks (<<<<<<< or >>>>>>>)', { path }),
          );
        }
      }
      await this.run(['add', '--all', ...ListedPaths], {
        input: entries.flatMap(({ path, from }) => [path, from].filter(Boolean)).join('\0'),
        isWrite: true,
      });
    });
  }

  unstage(paths) {
    return this.write(async () => {
      const entries = await this.listPaths(paths, true);
      await this.run(['reset', '--quiet', ...ListedPaths], {
        input: entries.flatMap(({ path, from }) => [path, from].filter(Boolean)).join('\0'),
        isWrite: true,
      });
    });
  }

  discard(path) {
    return this.write(async () => {
      const { status, from } = await this.findEntry(path);
      if (status === '!') {
        throw new LibraryError('CONFLICT', t('Resolve the conflict in this file first'));
      }
      const target = await this.library.locate('.', path);
      if (status !== 'D') await this.trash(target);
      if (status === 'U') return;
      const isIntended = status === 'A' || status === 'R';
      if (isIntended) {
        await this.run(['reset', '--quiet', ...ListedPaths], { input: path, isWrite: true });
      }
      const restored = isIntended ? from : path;
      if (!restored) return;
      const options = { input: `${restored}\0`, isWrite: true };
      const restore = ['checkout-index', '--force', '--stdin', '-z'];
      try {
        await this.run([...restore, '--index'], options);
      } catch {
        await this.run(restore, options);
      }
    });
  }

  async identity() {
    const read = async (name) => {
      try {
        return (await this.run(['config', '--get', name])).trim();
      } catch (error) {
        if (error.exitCode === 1) return '';
        throw error;
      }
    };
    return { name: await read('user.name'), email: await read('user.email') };
  }

  setIdentity({ name, email }) {
    return this.write(async () => {
      await this.getStatus();
      for (const [key, value] of [
        ['user.name', name],
        ['user.email', email],
      ]) {
        if (
          typeof value !== 'string' ||
          !value.trim() ||
          ['\r', '\n', '\0'].some((mark) => value.includes(mark))
        ) {
          throw new LibraryError('BAD_NAME', t('Enter a name and an email'));
        }
        await this.run(['config', '--local', key, value.trim()], { isWrite: true });
      }
    });
  }

  commit(message) {
    return this.write(async () => {
      if (typeof message !== 'string' || !message.trim()) {
        throw new LibraryError('NO_MESSAGE', t('Write a commit message first'));
      }
      const status = await this.getStatus();
      if (status.changes.some((entry) => entry.status === '!')) {
        throw new LibraryError('CONFLICT', t('Resolve the conflicts and stage the files first'));
      }
      await this.run(['commit', '--file=-'], { input: message, isWrite: true, runsHooks: true });
    });
  }
}
