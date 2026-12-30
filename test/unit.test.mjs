import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { Library } from '../src/main/library.js';
import {
  findReferencedFile,
  getReferencesAt,
  readSkill,
  setSkillBody,
  setSkillField,
  resolveLink,
  validateSkill,
} from '../src/shared/skill-format.js';
import { Templates } from '../src/shared/templates.js';
import { Hebrew } from '../src/shared/i18n.js';
import { Themes } from '../src/shared/themes.js';

const Valid = '---\nname: my-skill\ndescription: בודק דברים\n---\n\n# כותרת\n';
const fieldsWithErrors = (raw, options = {}) =>
  validateSkill({ raw, folderName: 'my-skill', ...options })
    .filter((issue) => issue.level === 'error')
    .map((issue) => issue.field);

describe('format', () => {
  test('accepts a valid skill', () => {
    assert.deepEqual(validateSkill({ raw: Valid, folderName: 'my-skill', files: [] }), []);
  });

  test('reports broken frontmatter', () => {
    assert.deepEqual(fieldsWithErrors('# x'), ['frontmatter']);
    assert.deepEqual(fieldsWithErrors('---\nname: a\n'), ['frontmatter']);
    assert.deepEqual(fieldsWithErrors('---\nname: [a\n---\nx'), ['frontmatter']);
    assert.deepEqual(fieldsWithErrors('---\n- a\n---\nx'), ['frontmatter']);
    assert.deepEqual(fieldsWithErrors('---\nname: a\nname: b\n---\nx'), ['frontmatter']);
    assert.deepEqual(fieldsWithErrors('---\n---\nx'), ['name', 'description']);
  });

  test('reports invalid names', () => {
    for (const name of [
      'My-Skill',
      'a--b',
      '-a',
      'a-',
      'a_b',
      'שלום',
      '123',
      'con',
      'a'.repeat(65),
    ]) {
      assert.deepEqual(fieldsWithErrors(`---\nname: ${name}\ndescription: d\n---\nx`), ['name']);
    }
    assert.deepEqual(fieldsWithErrors(Valid, { folderName: 'other' }), ['folder']);
  });

  test('keeps comments and unknown fields when editing', () => {
    const raw =
      '---\n# note\nname: a # inline\ndescription: b\ncustom:\n  x: [1, 2]\n---\n\nbody\n';
    const next = setSkillField(raw, 'description', 'ערך: עם "גרשיים" #1');
    assert.equal(readSkill(next).fields.description, 'ערך: עם "גרשיים" #1');
    assert.match(next, /# note\nname: a # inline/);
    assert.deepEqual(readSkill(next).fields.custom, { x: [1, 2] });
    assert.match(next, /---\n\nbody\n$/);
  });

  test('round-trips multiline and body edits', () => {
    const multiline = setSkillField(Valid, 'description', 'שורה\nשנייה\n---\nסוף');
    assert.equal(readSkill(multiline).status, 'ok');
    assert.equal(readSkill(multiline).fields.description, 'שורה\nשנייה\n---\nסוף');
    const once = setSkillBody(Valid, '\n\nabc');
    assert.equal(setSkillBody(once, '\n\nabc'), once);
    assert.equal(readSkill(setSkillField('# only body', 'name', 'x')).body, '# only body');
  });

  test('finds missing local links only', () => {
    const raw = `${Valid}[a](references/a.md) [b](https://x.test) [c](#d) \`[e](f.md)\` ![i](i.png)`;
    const links = validateSkill({ raw, folderName: 'my-skill', files: ['i.png'] });
    assert.deepEqual(
      links.map((issue) => issue.field),
      ['link'],
    );
    assert.equal(resolveLink('', '../x.md'), null);
    assert.equal(resolveLink('skills/a', '../../shared/x.md'), 'shared/x.md');
    assert.equal(resolveLink('', './a%20b.md#x'), 'a b.md');
  });
});

function contrast(first, second) {
  const [a, b] = [first, second].map((color) => {
    const [red, green, blue] = color
      .match(/[0-9a-f]{2}/gi)
      .map((part) => parseInt(part, 16) / 255)
      .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05;
  });
  return Math.max(a, b) / Math.min(a, b);
}

test('every interface text has a Hebrew translation', async () => {
  const paths = ['main/main.js', 'main/library.js', 'main/git.js', 'shared/skill-format.js'];
  paths.push('renderer/app.js', 'renderer/dom.js', 'renderer/preview.js');
  paths.push('renderer/find.js', 'renderer/git-view.js');
  const keys = Themes.map((theme) => theme.label);
  for (const path of paths) {
    const code = await readFile(new URL(`../src/${path}`, import.meta.url), 'utf8');
    keys.push(...[...code.matchAll(/\bt\(\s*'([^']+)'/g)].map((match) => match[1]));
  }
  const main = await readFile(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const errors = main.match(/const SystemErrors = \{([\s\S]*?)\};/)[1];
  keys.push(...[...errors.matchAll(/'([^']+)'/g)].map((match) => match[1]));
  const page = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  for (const [, , text] of page.matchAll(/\b(title|placeholder|aria-label)="([^"]+)"/g)) {
    if (!/^(?:SKILL\.md|Ctrl\+S)$/.test(text)) keys.push(text);
  }
  for (const [, text] of page.matchAll(/<(?:button|span|h2|label|p)\b[^>]*>([A-Z][^<]+)<\//g)) {
    if (!/^(?:English|RTL|LTR)$/.test(text)) keys.push(text.trim());
  }
  assert.ok(keys.length > 200);
  assert.deepEqual(
    keys.filter((key) => !Hebrew[key]),
    [],
  );
  const names = (text) => (text.match(/\{\w+\}/g) ?? []).sort();
  for (const [key, text] of Object.entries(Hebrew)) assert.deepEqual(names(text), names(key));
});

test('finds the file that is referenced at the cursor', () => {
  const paths = ['a/SKILL.md', 'a/references/file.md', 'b/file.md', 'shared/my style.md', 'x.py'];
  const open = (text, at, folder = 'a') =>
    getReferencesAt(text, text.indexOf(at) + 1)
      .map((reference) => findReferencedFile(reference, [folder, 'a'], paths))
      .find(Boolean);
  assert.equal(open("לקרוא את 'file.md' עכשיו", 'file'), 'a/references/file.md');
  assert.equal(open('ראו file.md.', 'file'), 'a/references/file.md');
  assert.equal(open('ראו ב-file.md', 'file'), 'a/references/file.md');
  assert.equal(open('ראו "file.md"', 'file', 'b'), 'b/file.md');
  assert.equal(open('[מדריך](references/file.md)', 'מדריך'), 'a/references/file.md');
  assert.equal(open('`../shared/my style.md`', 'style'), 'shared/my style.md');
  assert.equal(open('references\\FILE.md', 'FILE'), 'a/references/file.md');
  assert.equal(open('שורה\nfile.md\nשורה', 'file'), 'a/references/file.md');
  assert.equal(open('missing.md', 'missing'), undefined);
  assert.equal(open('לקרוא file.md', 'לקרוא'), undefined);
  assert.equal(open('https://example.com/file.md', 'example'), undefined);
});

test('every theme has a logo and readable colors', async () => {
  const css = await readFile(new URL('../src/renderer/themes.css', import.meta.url), 'utf8');
  for (const { id, logo } of Themes) {
    await access(new URL(`../logos/${logo}`, import.meta.url));
    const [, block] = css.match(new RegExp(`\\[data-theme='${id}'\\] \\{([^}]*)\\}`));
    const colors = Object.fromEntries(
      [...block.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map((match) => match.slice(1)),
    );
    assert.deepEqual(Object.keys(colors).sort(), ['brand', 'brand-strong', 'ink', 'shell']);
    assert.ok(contrast(colors['brand-strong'], '#ffffff') >= 5, `${id} brand-strong`);
    assert.ok(contrast(colors.ink, colors.shell) >= 4.5, `${id} ink`);
  }
});

describe('library', () => {
  let root;
  let library;
  let trashed;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skills-'));
    trashed = [];
    library = await new Library(root, {
      trash: async (path) => {
        trashed.push(path);
        await rm(path, { recursive: true });
      },
    }).open();
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const create = (name, templateId = 'blank', parent = '.') =>
    library.create({ name, description: 'תיאור', templateId, parent });

  test('creates every template without issues', async () => {
    for (const { id } of Templates) await create(`skill-${id}`, id);
    const { skills } = await library.list();
    assert.equal(skills.length, Templates.length);
    assert.ok(
      skills.every(
        (skill) =>
          skill.errors === 0 && skill.warnings === (skill.id === 'skill-best-practices' ? 1 : 0),
      ),
    );
    await assert.rejects(create('skill-blank'), { code: 'EEXIST' });
    await assert.rejects(create('../x'), { code: 'BAD_NAME' });
  });

  test('finds nested skills and one broken skill does not hide others', async () => {
    await mkdir(join(root, '.claude/skills'), { recursive: true });
    assert.equal(await create('nested', 'blank', '.claude/skills'), '.claude/skills/nested');
    await mkdir(join(root, 'broken'));
    await writeFile(join(root, 'broken/SKILL.md'), Buffer.from([0xff, 0xfe, 0x00]));
    const { skills } = await library.list();
    assert.deepEqual(
      skills.map((skill) => [skill.id, skill.errors]),
      [
        ['broken', 1],
        ['.claude/skills/nested', 0],
      ],
    );
    await assert.rejects(library.read('broken'), { code: 'NOT_TEXT' });
  });

  test('preserves CRLF and BOM and detects outside changes', async () => {
    await mkdir(join(root, 'my-skill'));
    const path = join(root, 'my-skill/SKILL.md');
    await writeFile(path, `\uFEFF${Valid.replaceAll('\n', '\r\n')}`);
    const skill = await library.read('my-skill');
    assert.equal(skill.raw, Valid);
    const saved = await library.writeText('my-skill', 'SKILL.md', `${Valid}x\n`, skill.version);
    assert.equal(saved.conflict, false);
    assert.equal(await readFile(path, 'utf8'), `\uFEFF${`${Valid}x\n`.replaceAll('\n', '\r\n')}`);
    await writeFile(path, 'changed');
    const stale = await library.writeText('my-skill', 'SKILL.md', 'mine', saved.version);
    assert.equal(stale.conflict, true);
    assert.equal(await readFile(path, 'utf8'), 'changed');
  });

  test('duplicates, renames and removes', async () => {
    await create('one', 'with-files');
    const copy = await library.duplicate('one', 'two');
    assert.equal(readSkill((await library.read(copy)).raw).fields.name, 'two');
    await access(join(root, 'two/references/guide.md'));
    assert.equal(await library.renameFolder('two', 'three'), 'three');
    await assert.rejects(library.renameFolder('three', 'one'), { code: 'EEXIST' });
    await library.remove('three');
    assert.deepEqual(trashed, [join(root, 'three')]);
    await assert.rejects(library.remove('.'), { code: 'ROOT' });
    await assert.rejects(library.removeFile('one', 'SKILL.md'), { code: 'PROTECTED' });
  });

  test('blocks paths outside the library', async () => {
    await create('one');
    const outside = await mkdtemp(join(tmpdir(), 'outside-'));
    await writeFile(join(outside, 'secret.txt'), 'secret');
    await symlink(outside, join(root, 'one/link'), 'junction');
    for (const path of ['../../etc/passwd', '..', 'link/secret.txt', '..\\x', 'a//b']) {
      await assert.rejects(library.readText('one', path), { code: 'OUTSIDE' });
    }
    await assert.rejects(library.writeText('one', 'link/new.txt', 'x', null), { code: 'OUTSIDE' });
    assert.ok((await library.files('one')).every((file) => !file.path.startsWith('link')));
    await rm(outside, { recursive: true });
  });

  test('exports the whole folder to zip', async () => {
    await create('one', 'with-files');
    const binary = Buffer.from([0, 1, 2, 255]);
    await writeFile(join(root, 'one/assets/תמונה.bin'), binary);
    await library.exportZip('one', join(root, 'one.zip'));
    const contents = unzipSync(new Uint8Array(await readFile(join(root, 'one.zip'))));
    assert.deepEqual(Buffer.from(contents['one/assets/תמונה.bin']), binary);
    assert.match(strFromU8(contents['one/SKILL.md']), /^---\nname: one/);
    assert.ok(contents['one/references/guide.md']);
  });
});
