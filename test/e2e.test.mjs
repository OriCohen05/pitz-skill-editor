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
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
  assert.match(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()),
    /פיצוח/,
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
  await toast('נשמר');
  assert.equal(await page.locator('#checks-title').textContent(), 'המבנה תקין');
});

test('creates from a template, edits, previews and saves', async () => {
  await click('skill חדש');
  const dialog = page.locator('#dialog');
  await dialog.locator('input[dir=ltr]').fill('Bad Name');
  await dialogClick('יצירה');
  assert.notEqual(await dialog.locator('.note.error').textContent(), '');
  await dialog.locator('input[dir=ltr]').fill('my-skill');
  await dialog.locator('textarea').fill('בודק מסמכים. להשתמש כשמבקשים סקירה');
  await dialog.getByText('עם קבצים נלווים').click();
  await shot('3-new');
  await dialogClick('יצירה');
  await toast('ה-skill נוצר');
  const text =
    '# בדיקה\n\nטקסט **מודגש** עם `npm test`\n\n<script>window.hacked=1</script><img src="https://example.com/x.png" onerror="window.hacked=1">\n\n```\nconst a = 1;\n```\n\n[חסר](references/missing.md)\n';
  await page.locator('#body').fill(text);
  await page.locator('#preview strong', { hasText: 'מודגש' }).waitFor();
  await page.locator('#preview .blocked').waitFor();
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  await page.locator('#checks-list', { hasText: 'references/missing.md' }).waitFor();
  await shot('4-edit');
  await click('שמירה');
  await toast('נשמר');
  const saved = await readFile(join(root, 'my-skill/SKILL.md'), 'utf8');
  assert.ok(saved.startsWith('---\nname: my-skill\n') && saved.endsWith(text));
});

test('switches and remembers themes', async () => {
  const html = page.locator('html');
  assert.equal(await html.getAttribute('data-theme'), 'original');
  await click('ערכת צבעים');
  assert.equal(await page.locator('.theme-card').count(), 8);
  await shot('7-themes');
  for (const [label, id] of [
    ['קובלט', 'cobalt'],
    ['ליאל מוד', 'dusty-pink'],
  ]) {
    await page.locator('.theme-card', { hasText: label }).click();
    assert.equal(await html.getAttribute('data-theme'), id);
  }
  await dialogClick('סגירה');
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

test('formats the selection and keeps undo', async () => {
  const body = page.locator('#body');
  const original = await body.inputValue();
  await body.evaluate((node) => {
    node.focus();
    node.setSelectionRange(2, 7);
  });
  await click('מודגש');
  assert.match(await body.inputValue(), /^# \*\*בדיקה\*\*/);
  await body.press('Control+z');
  assert.equal(await body.inputValue(), original);
});

test('renames the folder to match the name', async () => {
  await page.locator('#field-name').fill('renamed-skill');
  await click('שינוי שם התיקייה בהתאם');
  await toast('שם התיקייה עודכן');
  await page.keyboard.press('Control+s');
  await toast('נשמר');
  await access(join(root, 'renamed-skill/SKILL.md'));
});

test('edits and imports companion files, then exports', async () => {
  await page.locator('#tab-files').click();
  await page.locator('#file-list').getByRole('button', { name: 'guide.md' }).click();
  await page.locator('#file-text').fill('# מדריך חדש\n');
  await shot('5-files');
  await click('הוספה מהמחשב');
  await toast('נוסף קובץ אחד');
  assert.equal(await page.locator('#file-text').inputValue(), '# מדריך חדש\n');
  await click('ייצוא ל-zip');
  await dialogClick('שמירה');
  await toast('קובץ ה-zip נשמר');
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
  await dialogClick('ביטול');
  assert.equal(await page.locator('#body').inputValue(), 'הגרסה שלי');
  await writeFile(join(root, 'renamed-skill/SKILL.md'), 'outside');
  await click('שמירה');
  await dialogClick('לדרוס ולשמור');
  await toast('נשמר');
  assert.match(await readFile(join(root, 'renamed-skill/SKILL.md'), 'utf8'), /הגרסה שלי/);
});

test('duplicates, searches and removes only after approval', async () => {
  await click('שכפול');
  await dialogClick('שכפול');
  await toast('נוצר עותק');
  await page.locator('#search').fill('copy');
  assert.equal(await page.locator('.skill-item').count(), 1);
  await click('מחיקה');
  await shot('6-delete');
  await dialogClick('ביטול');
  await access(join(root, 'renamed-skill-copy'));
  await click('מחיקה');
  await dialogClick('מחיקה');
  await toast('סל המיחזור');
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
  await dialogClick('ביטול');
  assert.equal(await page.locator('#body').inputValue(), 'לא נשמר');
  await click('שמירה');
  await toast('נשמר');
  assert.deepEqual(
    errors.filter((error) => !error.startsWith('Executing inline event handler')),
    [],
  );
});
