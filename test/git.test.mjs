import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { findGit, Git } from '../src/main/git.js';
import { Library } from '../src/main/library.js';
import { diffWords, foldRows, parsePatch } from '../src/shared/diff.js';
import { findMatches } from '../src/shared/find.js';

const IsWindows = process.platform === 'win32';
const saved = { ...process.env };
let base;
let root;
let trashed;
let git;

const run = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
const put = async (path, text) => {
  await mkdir(join(root, path, '..'), { recursive: true });
  await writeFile(join(root, path), text);
};
const commitAll = (message) => {
  run('add', '-A');
  run('commit', '-q', '-m', message);
};
const open = async (folder) => {
  const trash = async (path) => {
    trashed.push(await readFile(path, 'utf8'));
    await rm(path);
  };
  const library = await new Library(folder, { trash }).open();
  return new Git(library, { trash });
};
const texts = (rows) => rows.map(({ left, right }) => [left?.text, right?.text]);

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'git-test-'));
  await writeFile(
    join(base, 'config'),
    `[user]\nname = Tester\nemail = t@example.com\n[init]\ndefaultBranch = main\n[core]\nautocrlf = ${IsWindows}\n`,
  );
  process.env.GIT_CONFIG_GLOBAL = join(base, 'config');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.GIT_CEILING_DIRECTORIES = base;
});

after(async () => {
  process.env = saved;
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

beforeEach(async () => {
  root = await mkdtemp(join(base, 'ריפו שלי '));
  trashed = [];
  run('init', '-q');
  git = await open(root);
});

describe('find', () => {
  const found = (text, query) =>
    findMatches(text, query).map(({ start, end }) => text.slice(start, end));

  test('ignores case and vowel marks and keeps positions', () => {
    assert.deepEqual(found('Skill skill SKILL', 'skill'), ['Skill', 'skill', 'SKILL']);
    assert.deepEqual(found('אמר שָׁלוֹם לכולם', 'שלום'), ['שָׁלוֹם']);
    assert.deepEqual(found('אמר שלום', 'שָׁלוֹם'), ['שלום']);
    assert.deepEqual(found('İx skill', 'SKILL'), ['skill']);
    assert.deepEqual(found('a.b axb', 'a.b'), ['a.b']);
    assert.deepEqual(found('aaaa', 'aa'), ['aa', 'aa']);
    assert.deepEqual(found('בית־ספר', 'ת־ס'), ['ת־ס']);
    assert.deepEqual(found('text', ''), []);
    assert.deepEqual(found('text', '\u05b8'), []);
  });
});

describe('diff', () => {
  test('reads lines that look like headers', () => {
    const { rows } = parsePatch(
      'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n same\n--- old\n+++ new\n-@@ -1 +1 @@\n+x\r\n\\ No newline at end of file\n',
    );
    assert.deepEqual(texts(rows), [
      ['same', 'same'],
      ['-- old', '++ new'],
      ['@@ -1 +1 @@', 'x'],
    ]);
  });

  test('marks changed words and folds unchanged parts', () => {
    const changed = (parts) => parts.filter((part) => part.isChanged).map((part) => part.text);
    const [before, after] = diffWords('מסכם ישיבות לרשימת החלטות', 'מסכם פגישות לרשימת החלטות');
    assert.deepEqual([changed(before), changed(after)], [['ישיבות'], ['פגישות']]);
    assert.deepEqual(diffWords('abc', 'xyz').map(changed), [[], []]);
    assert.equal(
      diffWords('a b c', 'a b d')[1]
        .map((part) => part.text)
        .join(''),
      'a b d',
    );
    const same = Array.from({ length: 20 }, () => ({ type: 'same' }));
    const parts = foldRows([...same, { type: 'change' }, ...same]);
    assert.deepEqual(
      parts.map((part) => [part.isFolded, part.rows.length]),
      [
        [true, 17],
        [false, 3],
        [false, 1],
        [false, 3],
        [true, 17],
      ],
    );
  });
});

describe('git', () => {
  afterEach(() => rm(join(root, '.git', 'index.lock'), { force: true }));

  test('works before the first commit', async () => {
    await put('הוראות עבודה.md', '# שלום\nשורה\n');
    let status = await git.status();
    assert.deepEqual(
      [status.state, status.branch, status.isInitial, status.changes],
      ['ok', 'main', true, [{ path: 'הוראות עבודה.md', status: 'U' }]],
    );
    const { rows } = await git.diff('הוראות עבודה.md', false);
    assert.deepEqual(texts(rows), [
      [undefined, '# שלום'],
      [undefined, 'שורה'],
    ]);
    assert.deepEqual(await git.history('הוראות עבודה.md'), []);
    await git.stage(['הוראות עבודה.md']);
    assert.equal((await git.status()).staged[0].status, 'A');
    assert.equal((await git.diff('הוראות עבודה.md', true)).rows.length, 2);
    await git.unstage(['הוראות עבודה.md']);
    assert.equal((await git.status()).staged.length, 0);
    await git.stage(['הוראות עבודה.md']);
    await git.commit('# גרסה ראשונה\n\nפירוט');
    status = await git.status();
    assert.deepEqual([status.staged, status.changes, status.isInitial], [[], [], false]);
    assert.equal(run('log', '-1', '--format=%B').trim(), '# גרסה ראשונה\n\nפירוט');
  });

  test('shows, stages and discards each kind of change', async () => {
    await put('a.md', 'one\ntwo\nthree\n');
    await put('gone.md', 'bye\n');
    await put('old name.md', 'a long text\nthat is moved\nto a new name\n');
    commitAll('base');
    await put('a.md', 'one\n2\nthree\n');
    await rm(join(root, 'gone.md'));
    await rename(join(root, 'old name.md'), join(root, 'שם חדש.md'));
    await git.stage(['old name.md', 'שם חדש.md']);
    const status = await git.status();
    assert.deepEqual(status.staged, [{ path: 'שם חדש.md', status: 'R', from: 'old name.md' }]);
    assert.deepEqual(status.changes, [
      { path: 'a.md', status: 'M' },
      { path: 'gone.md', status: 'D' },
    ]);
    assert.equal((await git.diff('שם חדש.md', true)).kind, 'empty');
    assert.deepEqual(texts((await git.diff('a.md', false)).rows)[1], ['two', '2']);
    assert.deepEqual(texts((await git.diff('gone.md', false)).rows), [['bye', undefined]]);
    await git.discard('a.md');
    await git.discard('gone.md');
    assert.deepEqual(trashed, ['one\n2\nthree\n']);
    assert.match(await readFile(join(root, 'a.md'), 'utf8'), /two/);
    assert.match(await readFile(join(root, 'gone.md'), 'utf8'), /bye/);
    await git.unstage(['שם חדש.md']);
    assert.deepEqual((await git.status()).staged, []);
    await git.discard('שם חדש.md');
    await assert.rejects(access(join(root, 'שם חדש.md')));
    await git.discard('old name.md');
    assert.deepEqual((await git.status()).changes, []);
    await assert.rejects(git.discard('a.md'), { code: 'NO_CHANGE' });
  });

  test('leaves no change behind when Git converts line endings', async () => {
    run('config', 'core.autocrlf', 'true');
    await put('a.md', 'one\ntwo\n');
    commitAll('base');
    await put('a.md', 'mine\n');
    await git.discard('a.md');
    assert.equal(await readFile(join(root, 'a.md'), 'utf8'), 'one\r\ntwo\r\n');
    assert.deepEqual((await git.status()).changes, []);
    await put('a.md', 'mine\n');
    await put('.git/index.lock', '');
    await git.discard('a.md');
    assert.equal(await readFile(join(root, 'a.md'), 'utf8'), 'one\r\ntwo\r\n');
  });

  test('keeps a file when it cannot go to the Recycle Bin', async () => {
    await put('a.md', 'one\n');
    commitAll('base');
    await put('a.md', 'mine\n');
    git.trash = async () => {
      throw new Error('no bin');
    };
    await assert.rejects(git.discard('a.md'), /no bin/);
    assert.equal(await readFile(join(root, 'a.md'), 'utf8'), 'mine\n');
  });

  test('treats special characters in names literally', { skip: IsWindows }, async () => {
    await put('*.md', 'star\n');
    await put('b.md', 'b\n');
    await put(':(top)x', 'magic\n');
    await put('-f', 'dash\n');
    await git.stage(['*.md', ':(top)x', '-f']);
    const status = await git.status();
    assert.deepEqual(status.staged.map(({ path }) => path).sort(), ['*.md', '-f', ':(top)x']);
    assert.deepEqual(status.changes, [{ path: 'b.md', status: 'U' }]);
    assert.equal((await git.diff('-f', true)).rows.length, 1);
  });

  test('stays inside the opened folder of a bigger repo', async () => {
    await put('skills/a.md', 'a\n');
    await put('other.md', 'o\n');
    commitAll('base');
    await put('skills/a.md', 'b\n');
    await put('other.md', 'p\n');
    run('add', 'other.md');
    git = await open(join(root, 'skills'));
    const status = await git.status();
    assert.deepEqual(status.changes, [{ path: 'a.md', status: 'M' }]);
    assert.deepEqual([status.staged, status.outside], [[], ['other.md']]);
    assert.equal((await git.diff('a.md', false)).rows.length, 1);
    const [commit] = await git.history('a.md');
    assert.equal(commit.path, 'skills/a.md');
    assert.equal((await git.show(commit.id, commit.path)).rows.length, 1);
    await git.discard('a.md');
    assert.match(await readFile(join(root, 'skills/a.md'), 'utf8'), /^a/);
    for (const path of ['../other.md', '/etc/passwd', '..\\other.md']) {
      await assert.rejects(git.stage([path]), { code: 'NO_CHANGE' });
      await assert.rejects(git.discard(path), { code: 'NO_CHANGE' });
      await assert.rejects(git.history(path), { code: 'OUTSIDE' });
    }
    await assert.rejects(git.show('--output=x', 'a.md'), { code: 'BAD_NAME' });
  });

  test('follows history through a rename', async () => {
    await put('first.md', 'one\ntwo\nthree\nfour\n');
    commitAll('נוצר');
    run('mv', 'first.md', 'second.md');
    commitAll('moved');
    await put('second.md', 'one\ntwo\n3\nfour\n');
    commitAll('changed');
    const history = await git.history('second.md');
    assert.deepEqual(
      history.map(({ subject, path, from }) => [subject, path, from]),
      [
        ['changed', 'second.md', undefined],
        ['moved', 'second.md', 'first.md'],
        ['נוצר', 'first.md', undefined],
      ],
    );
    const shown = await Promise.all(history.map(({ id, path, from }) => git.show(id, path, from)));
    assert.deepEqual(texts(shown[0].rows)[2], ['three', '3']);
    assert.equal(shown[1].kind, 'empty');
    assert.equal(shown[2].rows.length, 4);
  });

  test('explains binary files and line ending changes', async () => {
    run('config', 'core.autocrlf', 'false');
    await put('x.bin', Buffer.from([0, 1, 2]));
    await put('a.md', 'one\ntwo\n');
    commitAll('base');
    await put('x.bin', Buffer.from([0, 1, 3]));
    await put('a.md', 'one\r\ntwo\r\n');
    assert.equal((await git.diff('x.bin', false)).kind, 'binary');
    assert.equal((await git.diff('a.md', false)).kind, 'endings');
  });

  test('blocks a commit until conflicts are resolved', async () => {
    await put('a.md', 'base\n');
    commitAll('base');
    run('checkout', '-q', '-b', 'side');
    await put('a.md', 'side\n');
    commitAll('side');
    run('checkout', '-q', 'main');
    await put('a.md', 'main\n');
    commitAll('main');
    assert.throws(() => run('merge', 'side'));
    assert.deepEqual((await git.status()).changes, [{ path: 'a.md', status: '!' }]);
    assert.equal((await git.diff('a.md', false)).kind, 'conflict');
    await assert.rejects(git.stage(['a.md']), { code: 'CONFLICT' });
    await assert.rejects(git.commit('x'), { code: 'CONFLICT' });
    await assert.rejects(git.discard('a.md'), { code: 'CONFLICT' });
    await put('a.md', 'both\n');
    await git.stage(['a.md']);
    await git.commit('merged');
    const [merge] = await git.history('a.md');
    assert.equal(run('rev-list', '--parents', '-1', 'HEAD').trim().split(' ').length, 3);
    assert.ok(merge);
  });

  test('shows the message of a failed hook and of a lock', async () => {
    await put('a.md', 'a\n');
    await put('.git/hooks/pre-commit', '#!/bin/sh\necho "no commits today" >&2\nexit 1\n');
    await chmod(join(root, '.git/hooks/pre-commit'), 0o755);
    await git.stage(['a.md']);
    await assert.rejects(git.commit('x'), /no commits today/);
    await put('.git/index.lock', '');
    await assert.rejects(git.unstage(['a.md']), /index\.lock/);
    assert.equal((await git.status()).staged.length, 1);
  });

  test('saves a missing name for this repo only', async () => {
    const before = await readFile(join(base, 'config'), 'utf8');
    process.env.GIT_CONFIG_GLOBAL = join(base, 'missing');
    try {
      assert.deepEqual(await git.identity(), { name: '', email: '' });
      await assert.rejects(git.setIdentity({ name: 'a\nb', email: 'x' }), { code: 'BAD_NAME' });
      await git.setIdentity({ name: 'אורי', email: 'o@example.com' });
      assert.deepEqual(await git.identity(), { name: 'אורי', email: 'o@example.com' });
    } finally {
      process.env.GIT_CONFIG_GLOBAL = join(base, 'config');
    }
    assert.equal(await readFile(join(base, 'config'), 'utf8'), before);
  });

  test('reports a missing repo, a missing Git and an unsafe folder', async () => {
    const plain = await mkdtemp(join(base, 'plain-'));
    assert.deepEqual(await (await open(plain)).status(), { state: 'no-repo' });
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1';
    try {
      const status = await git.status();
      assert.equal(status.state, 'unsafe');
      assert.match(status.command, /^git config --global --add safe\.directory ".+"$/);
    } finally {
      delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
    }
    const { PATH } = process.env;
    if (IsWindows) return;
    process.env.PATH = '';
    git.executable = undefined;
    try {
      assert.deepEqual(await git.status(), { state: 'no-git' });
    } finally {
      process.env.PATH = PATH;
    }
  });

  test('never takes git from the opened folder', async () => {
    const name = IsWindows ? 'git.exe' : 'git';
    const real = await mkdtemp(join(base, 'bin-'));
    await put(`tools/${name}`, 'planted');
    await writeFile(join(real, name), 'real');
    const PATH = [join(root, 'tools'), '.', real].join(IsWindows ? ';' : ':');
    assert.equal(await findGit(root, { env: { PATH } }), join(real, name));
    assert.equal(await findGit(root, { env: { PATH: join(root, 'tools') } }), null);
  });

  test('starts no helper programs while looking at a repo', { skip: IsWindows }, async () => {
    const marker = join(base, 'ran');
    const script = join(base, 'helper.sh');
    await writeFile(script, `#!/bin/sh\necho "$0 $*" >> "${marker}"\ncat "$1" 2>/dev/null\n`);
    await chmod(script, 0o755);
    await put('.gitattributes', '*.md diff=evil\n');
    await put('a.md', 'a\n');
    commitAll('base');
    for (const key of [
      'core.fsmonitor',
      'core.pager',
      'diff.external',
      'diff.evil.command',
      'diff.evil.textconv',
      'pager.log',
      'pager.show',
      'gpg.program',
    ]) {
      run('config', key, script);
    }
    run('config', 'log.showSignature', 'true');
    run('config', 'diff.suppressBlankEmpty', 'true');
    await put('a.md', 'b\n');
    await git.status();
    await git.diff('a.md', false);
    const [commit] = await git.history('a.md');
    await git.show(commit.id, commit.path);
    await assert.rejects(access(marker));
  });
});
