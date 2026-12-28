import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { _electron } from 'playwright-core';

const executablePath = createRequire(import.meta.url)('electron');
const project = fileURLToPath(new URL('..', import.meta.url));
const shots = process.env.SCREENSHOTS;
const errors = [];
let work;
let root;
let app;
let page;

const shot = (name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });
const toast = async (text) => {
  await page.locator('#toast', { hasText: text }).waitFor();
  await page.locator('#toast').evaluate((node) => node.replaceChildren());
};
const click = (name) => page.getByRole('button', { name, exact: true }).click();
const dialogClick = (name) =>
  page.locator('#dialog').getByRole('button', { name, exact: true }).click();

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'editor-'));
  root = join(work, 'skills');
  await mkdir(join(root, 'broken-skill'), { recursive: true });
  await writeFile(join(root, 'broken-skill/SKILL.md'), '---\nname: [oops\n---\n\nטקסט\n');
  await mkdir(join(root, 'shared/deep'), { recursive: true });
  await writeFile(join(root, 'shared/run.py'), 'print(1)\n');
  await writeFile(join(root, 'README.md'), '# קרא אותי\n');
  await writeFile(join(root, 'shared/style.md'), '# סגנון\n\n[עוד](deep/more.md) `../README.md`\n');
  await writeFile(join(root, 'shared/deep/more.md'), '# עוד\n');
  app = await _electron.launch({
    executablePath,
    args: [project, `--user-data-dir=${join(work, 'profile')}`, '--no-sandbox'],
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await app.evaluate(
    ({ dialog, shell }, { root, work }) => {
      dialog.showOpenDialog = async (_window, options) => ({
        canceled: false,
        filePaths: options.properties.includes('openDirectory') ? [root] : [`${work}/extra.txt`],
      });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${work}/out.zip` });
      const { rmSync } = process.getBuiltinModule('node:fs');
      shell.trashItem = async (path) => rmSync(path, { recursive: true });
    },
    { root, work },
  );
  await writeFile(join(work, 'extra.txt'), 'extra');
});

after(async () => {
  app?.process().kill('SIGKILL');
  await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('opens a folder and lists its skills', async () => {
  await shot('1-welcome');
  await page.locator('#welcome-action').click();
  await page.locator('.skill-item').waitFor();
  assert.equal(await page.locator('html').getAttribute('dir'), 'ltr');
  assert.match(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()),
    /Pitzuach/,
  );
});

test('locks the form for broken frontmatter and recovers', async () => {
  await page.locator('.skill-item', { hasText: 'broken-skill' }).click();
  await page.locator('#locked').waitFor();
  assert.ok(await page.locator('#body').isDisabled());
  await shot('2-broken');
  await page.locator('#tab-source').click();
  await page.locator('#source').fill('---\nname: broken-skill\ndescription: תוקן\n---\n\nטקסט\n');
  await page.locator('#tab-edit').click();
  assert.equal(await page.locator('#field-description').inputValue(), 'תוקן');
  await page.keyboard.press('Control+s');
  await toast('Saved');
  assert.equal(await page.locator('#checks-title').textContent(), 'Structure is valid');
});

test('creates from a template, edits, previews and saves', async () => {
  await click('New skill');
  const dialog = page.locator('#dialog');
  await dialog.locator('input[dir=ltr]').fill('Bad Name');
  await dialogClick('Create');
  assert.notEqual(await dialog.locator('.note.error').textContent(), '');
  await dialog.locator('input[dir=ltr]').fill('my-skill');
  await dialog.locator('textarea').fill('בודק מסמכים. להשתמש כשמבקשים סקירה');
  await dialog.getByText('עם קבצים נלווים').click();
  await shot('3-new');
  await dialogClick('Create');
  await toast('Skill created');
  const text =
    '# בדיקה\n\nטקסט **מודגש** עם `npm test`\n\n<script>window.hacked=1</script><img src="https://example.com/x.png" onerror="window.hacked=1">\n\n```\nconst a = 1;\n```\n\n[חסר](references/missing.md)\n';
  await page.locator('#body').fill(text);
  await page.locator('#preview strong', { hasText: 'מודגש' }).waitFor();
  await page.locator('#preview .blocked').waitFor();
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  await page.locator('#checks-list', { hasText: 'references/missing.md' }).waitFor();
  await shot('4-edit');
  await click('Save');
  await toast('Saved');
  const saved = await readFile(join(root, 'my-skill/SKILL.md'), 'utf8');
  assert.ok(saved.startsWith('---\nname: my-skill\n') && saved.endsWith(text));
});

test('switches and remembers themes', async () => {
  const html = page.locator('html');
  assert.equal(await html.getAttribute('data-theme'), 'original');
  await click('Theme');
  assert.equal(await page.locator('.theme-card').count(), 8);
  await shot('7-themes');
  for (const [label, id] of [
    ['Cobalt', 'cobalt'],
    ['Liel Mode', 'dusty-pink'],
  ]) {
    await page.locator('.theme-card', { hasText: label }).click();
    assert.equal(await html.getAttribute('data-theme'), id);
  }
  await dialogClick('Close');
  await shot('8-liel');
  assert.match(await page.locator('.topbar .logo').getAttribute('src'), /dusty-pink/);
  const settings = JSON.parse(await readFile(join(work, 'profile/settings.json'), 'utf8'));
  assert.deepEqual(settings, { lastRoot: root, theme: 'dusty-pink' });
  const served = await app.evaluate(async ({ net }) => {
    const response = await net.fetch('app://editor/ui/index.html');
    return response.text();
  });
  assert.match(served, /data-theme="dusty-pink"/);
});

test('handles mixed Hebrew and English text', async () => {
  const body = page.locator('#body');
  const original = await body.inputValue();
  const directions = () =>
    page.locator('#preview').evaluate((node) => [...node.children].map((child) => child.dir));
  await body.fill('Skill לניתוח מסמכים\n\nEnglish only.\n\n- `npm test` מריץ בדיקות\n- Second');
  await page.locator('#preview li').first().waitFor();
  assert.deepEqual(await directions(), ['rtl', 'ltr', 'rtl']);
  assert.equal(await body.evaluate((node) => getComputedStyle(node).unicodeBidi), 'plaintext');
  await click('RTL');
  assert.deepEqual(await directions(), ['rtl', 'rtl', 'rtl']);
  assert.equal(await body.evaluate((node) => getComputedStyle(node).direction), 'rtl');
  await shot('9-rtl');
  await click('LTR');
  assert.equal(await body.evaluate((node) => getComputedStyle(node).direction), 'ltr');
  const settings = JSON.parse(await readFile(join(work, 'profile/settings.json'), 'utf8'));
  assert.equal(settings.direction, 'ltr');
  await click('Auto');
  await body.fill(original);
  assert.equal(
    await page.locator('.credit').textContent(),
    'Created by Ori Cohen · Built on Electron',
  );
  await click('Info');
  assert.match(await page.locator('.info').textContent(), /Ori Cohen.*1\.2\.0.*Electron 45/);
  await shot('10-info');
  await dialogClick('Close');
});

test('switches the whole interface between English and Hebrew', async () => {
  const visibleText = () => page.locator('body').innerText();
  await click('עברית');
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
  const hebrew = (await visibleText()).replace(/English|Electron|Skills?|SKILL\.md|RTL|LTR/gi, '');
  assert.doesNotMatch(
    hebrew,
    /\b(Open|Save|Delete|Files|Theme|Info|Text|Live|Structure|Created)\b/,
  );
  assert.match(hebrew, /אורי כהן/);
  const title = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  assert.match(await title(), /פיצוח/);
  await shot('11-hebrew');
  await click('English');
  assert.equal(await page.locator('html').getAttribute('dir'), 'ltr');
  assert.match(await visibleText(), /Created by Ori Cohen/);
  assert.match(await title(), /Pitzuach/);
});

test('formats the selection and keeps undo', async () => {
  const body = page.locator('#body');
  const original = await body.inputValue();
  await body.evaluate((node) => {
    node.focus();
    node.setSelectionRange(2, 7);
  });
  await click('Bold');
  assert.match(await body.inputValue(), /^# \*\*בדיקה\*\*/);
  await body.press('Control+z');
  assert.equal(await body.inputValue(), original);
});

test('renames the folder to match the name', async () => {
  await page.locator('#field-name').fill('renamed-skill');
  await click('Rename folder to match');
  await toast('Folder renamed');
  await page.keyboard.press('Control+s');
  await toast('Saved');
  await access(join(root, 'renamed-skill/SKILL.md'));
});

test('edits and imports companion files, then exports', async () => {
  await page.locator('#tab-files').click();
  await page.locator('#file-list').getByRole('button', { name: 'guide.md' }).click();
  await page.locator('#file-text').fill('# מדריך חדש\n');
  await shot('5-files');
  await click('Add from computer');
  await toast('1 file added');
  assert.equal(await page.locator('#file-text').inputValue(), '# מדריך חדש\n');
  await click('Export zip');
  await dialogClick('Save');
  await toast('Zip exported');
  const contents = unzipSync(new Uint8Array(await readFile(join(work, 'out.zip'))));
  assert.equal(
    Buffer.from(contents['renamed-skill/references/guide.md']).toString(),
    '# מדריך חדש\n',
  );
  assert.ok(contents['renamed-skill/references/extra.txt']);
});

test('warns about unsaved changes and outside changes', async () => {
  await page.locator('#tab-edit').click();
  await page.locator('#body').fill('הגרסה שלי');
  await page.locator('.skill-item', { hasText: 'broken-skill' }).click();
  await dialogClick('Cancel');
  assert.equal(await page.locator('#body').inputValue(), 'הגרסה שלי');
  await writeFile(join(root, 'renamed-skill/SKILL.md'), 'outside');
  await click('Save');
  await dialogClick('Overwrite');
  await toast('Saved');
  assert.match(await readFile(join(root, 'renamed-skill/SKILL.md'), 'utf8'), /הגרסה שלי/);
});

test('browses every file in the folder and edits the Markdown ones', async () => {
  const item = (path) => page.locator(`.tree-item[title="${path}"]`);
  await item('shared').click();
  await item('shared/run.py').click();
  await page.locator('#file-message', { hasText: 'not supported' }).waitFor();
  assert.equal(await page.locator('#file-text').isVisible(), false);
  await shot('13-unsupported');
  await item('renamed-skill/SKILL.md').click();
  await page.locator('#body').fill('לפי [הסגנון](../shared/style.md) ולפי `references/guide.md`');
  await click('Save');
  await toast('Saved');
  await page.locator('#preview a', { hasText: 'guide.md' }).click();
  await page.locator('#file-preview h1', { hasText: 'מדריך חדש' }).waitFor();
  await page.locator('#tab-edit').click();
  await page.locator('#preview a', { hasText: 'הסגנון' }).click();
  await page.locator('#file-preview h1', { hasText: 'סגנון' }).waitFor();
  assert.equal(await page.locator('#skill-title').textContent(), 'shared/style.md');
  assert.equal(await page.locator('#tabs').isVisible(), false);
  await shot('12-document');
  await page.locator('#file-preview a', { hasText: 'README.md' }).click();
  await page.locator('#file-preview h1', { hasText: 'קרא אותי' }).waitFor();
  await item('shared/style.md').click();
  await page.locator('#file-preview a', { hasText: 'עוד' }).click();
  await page.locator('#file-text').fill('# גרסה חדשה\n');
  await page.locator('#file-preview h1', { hasText: 'גרסה חדשה' }).waitFor();
  await item('README.md').click();
  await dialogClick('Cancel');
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await page.keyboard.press('Control+s');
  await toast('Saved');
  assert.equal(await readFile(join(root, 'shared/deep/more.md'), 'utf8'), '# גרסה חדשה\n');
  await page.locator('#search').fill('more');
  assert.equal(await page.locator('.tree-item').count(), 1);
  await page.locator('#search').fill('');
  await click('Delete file');
  await dialogClick('Delete');
  await toast('File moved');
  await assert.rejects(access(join(root, 'shared/deep/more.md')));
  await click('עברית');
  await item('README.md').click();
  await page.locator('#file-text').fill('# חדש\n');
  await click('שמירה');
  await toast('נשמר');
  await click('English');
  await page.locator('.skill-item', { hasText: 'renamed-skill' }).click();
  await item('renamed-skill/references/guide.md').click();
  await page.locator('#file-preview h1', { hasText: 'מדריך חדש' }).waitFor();
});

test('opens a referenced file with Ctrl+click in the text', async () => {
  const title = page.locator('#file-title');
  const clickText = async (selector, text, modifiers) => {
    const editor = page.locator(selector);
    const point = await editor.evaluate((node, text) => {
      const box = node.getBoundingClientRect();
      const target = node.value.indexOf(text) + 2;
      for (let y = box.top + 4; y < box.bottom; y += 6) {
        for (let x = box.left + 4; x < box.right; x += 3) {
          if (document.caretPositionFromPoint(x, y)?.offset === target) {
            return { x: x - box.left, y: y - box.top };
          }
        }
      }
    }, text);
    await editor.click({ position: point, modifiers });
  };
  await page.locator('#tab-edit').click();
  await page.locator('#body').fill("לקרוא את 'guide.md' ואז style.md וגם nope.md");
  await page.locator('#preview p[dir=rtl]').waitFor();
  await clickText('#body', 'guide.md', []);
  assert.equal(await page.locator('#body').isVisible(), true);
  await clickText('#body', 'nope.md', ['Control']);
  await toast('not in the folder');
  await clickText('#body', 'guide.md', ['Control']);
  await title.filter({ hasText: 'references/guide.md' }).waitFor();
  await page.locator('#tab-source').click();
  await clickText('#source', 'guide.md', ['Control']);
  await title.filter({ hasText: 'references/guide.md' }).waitFor();
  await page.locator('#tab-edit').click();
  await clickText('#body', 'style.md', ['Control']);
  await dialogClick('Save');
  await title.filter({ hasText: 'shared/style.md' }).waitFor();
  await clickText('#file-text', 'README.md', ['Control']);
  await title.filter({ hasText: 'README.md' }).waitFor();
  await page.locator('.skill-item', { hasText: 'renamed-skill' }).click();
  await shot('14-hint');
});

test('duplicates, searches and removes only after approval', async () => {
  await click('Duplicate');
  await dialogClick('Duplicate');
  await toast('Copy created');
  await page.locator('#search').fill('copy');
  assert.equal(await page.locator('.skill-item').count(), 1);
  await click('Delete');
  await shot('6-delete');
  await dialogClick('Cancel');
  await access(join(root, 'renamed-skill-copy'));
  await click('Delete');
  await dialogClick('Delete');
  await toast('Recycle Bin');
  await assert.rejects(access(join(root, 'renamed-skill-copy')));
});

test('blocks the network and asks before closing with changes', async () => {
  const blocked = await app.evaluate(async ({ net }) => {
    try {
      await net.fetch('https://example.com');
      return false;
    } catch {
      return true;
    }
  });
  assert.ok(blocked);
  assert.equal(
    await page.evaluate(() => typeof window.require + typeof window.process),
    'undefinedundefined',
  );
  await page.locator('.skill-item', { hasText: 'broken-skill' }).click();
  await page.locator('#body').fill('לא נשמר');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await dialogClick('Cancel');
  assert.equal(await page.locator('#body').inputValue(), 'לא נשמר');
  await click('Save');
  await toast('Saved');
  assert.deepEqual(
    errors.filter((error) => !error.startsWith('Executing inline event handler')),
    [],
  );
});
