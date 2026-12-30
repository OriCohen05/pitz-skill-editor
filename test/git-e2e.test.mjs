import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const executablePath = createRequire(import.meta.url)('electron');
const project = fileURLToPath(new URL('..', import.meta.url));
const shots = process.env.SCREENSHOTS;
const errors = [];
let work;
let root;
let app;
let page;

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
const shot = (name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });
const click = (name) => page.getByRole('button', { name, exact: true }).click();
const dialogClick = (name) =>
  page.locator('#dialog').getByRole('button', { name, exact: true }).click();
const toast = async (text) => {
  await page.locator('#toast', { hasText: text }).waitFor();
  await page.locator('#toast').evaluate((node) => node.replaceChildren());
};
const selection = (id) =>
  page
    .locator(id)
    .evaluate((node) => [
      node.value.slice(node.selectionStart, node.selectionEnd),
      node.selectionStart,
      node.scrollTop,
    ]);
const count = (text) => page.locator('#find-count', { hasText: text }).waitFor();
const refocus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));

const Skill = (description, body) =>
  `---\nname: my-skill\ndescription: ${description}\n---\n\n${body}`;
const Lines = Array.from({ length: 60 }, (_, index) => `שורה ${index + 1} עם skill`).join('\n');

before(async () => {
  for (const role of ['AUTHOR', 'COMMITTER']) {
    delete process.env[`GIT_${role}_NAME`];
    delete process.env[`GIT_${role}_EMAIL`];
  }
  work = await mkdtemp(join(tmpdir(), 'editor-git-'));
  root = join(work, 'skills');
  await writeFile(join(work, 'gitconfig'), '[init]\ndefaultBranch = main\n');
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: join(work, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: work,
  });
  await mkdir(join(root, 'my-skill'), { recursive: true });
  await mkdir(join(root, 'notes'), { recursive: true });
  await writeFile(
    join(root, 'my-skill/SKILL.md'),
    Skill('מסכם ישיבות לרשימת החלטות ומשימות', `# כותרת\n\n${Lines}\n`),
  );
  await writeFile(join(root, 'notes/מדריך.md'), '# מדריך\n\nאמר שָׁלוֹם לכולם\n');
  await writeFile(join(root, 'gone.md'), 'bye\n');
  await writeFile(join(root, 'run.py'), 'print(1)\n');
  app = await _electron.launch({
    executablePath,
    args: [project, `--user-data-dir=${join(work, 'profile')}`, '--no-sandbox'],
    env: process.env,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await app.evaluate(({ dialog, shell }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    const { rmSync } = process.getBuiltinModule('node:fs');
    shell.trashItem = async (path) => rmSync(path, { recursive: true });
  }, root);
  await page.locator('#welcome-action').click();
  await page.locator('.skill-item').click();
  await page.locator('#body').waitFor();
});

after(async () => {
  app?.process().kill('SIGKILL');
  await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('works without a repository', async () => {
  await click('Changes');
  await page.locator('#changes-message', { hasText: 'not in a Git repository' }).waitFor();
  assert.ok(await page.locator('#open-diff').isHidden());
  await page.locator('#side-files').click();
});

test('finds text and keeps the match selected', async () => {
  const body = page.locator('#body');
  await body.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Control+f');
  await page.locator('#find-text').fill('SKILL');
  await count('1 of 60');
  await page.keyboard.press('Shift+Enter');
  await count('60 of 60');
  const [text, , top] = await selection('#body');
  assert.equal(text, 'skill');
  assert.ok(top > 100);
  await shot('g1-find');
  await page.keyboard.press('F3');
  await count('1 of 60');
  await page.locator('#find-text').fill('שורה 45');
  await count('1 of 1');
  const isInView = await page.evaluate(() => {
    const [range] = CSS.highlights.get('find-current');
    const mark = range.getBoundingClientRect();
    const box = document.getElementById('body').getBoundingClientRect();
    return mark.top >= box.top && mark.bottom <= box.bottom && mark.width > 0;
  });
  assert.ok(isInView);
  await page.locator('#find-text').fill('אין כזה');
  await count('No results');
  await page.locator('#find-text').fill('כותרת');
  await count('1 of 1');
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#find').isHidden());
  assert.equal(await page.evaluate(() => document.activeElement.id), 'body');
  assert.equal((await selection('#body'))[0], 'כותרת');
  await page.keyboard.press('Control+f');
  assert.equal(await page.locator('#find-text').inputValue(), 'כותרת');
  await count('1 of 1');
  await body.fill('כותרת כותרת');
  await count('of 2');
  await page.keyboard.press('Control+z');
  await page.locator('#tab-source').click();
  assert.ok(await page.locator('#find').isHidden());
  await page.locator('#tab-edit').click();
});

test('marks the exact place of a match in wrapped and mixed lines', async () => {
  const long = `${'טקסט ארוך with English words '.repeat(80)}מטרה\n`.repeat(8);
  await page.locator('#body').fill(long);
  await page.keyboard.press('Control+f');
  await page.locator('#find-text').fill('מטרה');
  await count('of 8');
  await page.keyboard.press('Shift+Enter');
  const heights = await page.evaluate(() => {
    const editor = document.getElementById('body');
    const overlay = document.querySelector('.find-overlay > div');
    return [editor.scrollHeight, overlay.scrollHeight];
  });
  assert.ok(Math.abs(heights[0] - heights[1]) <= 2, heights.join(' / '));
  await shot('g2-find-wrapped');
  await page.keyboard.press('Escape');
  await click('Refresh');
  await dialogClick('Continue without saving');
});

test('scrolls by line without moving the cursor', async () => {
  const body = page.locator('#body');
  await body.click();
  await page.keyboard.press('Control+Home');
  const before = await selection('#body');
  for (let index = 0; index < 3; index += 1) await page.keyboard.press('Control+ArrowDown');
  const down = await selection('#body');
  assert.deepEqual([down[0], down[1]], [before[0], before[1]]);
  assert.ok(down[2] > 60 && down[2] < 80, String(down[2]));
  await page.keyboard.press('Control+ArrowUp');
  assert.ok((await selection('#body'))[2] < down[2]);
  await page.keyboard.press('ArrowDown');
  assert.ok((await selection('#body'))[1] > before[1]);
});

test('handles a 2 MB file', async () => {
  await writeFile(join(root, 'big.md'), 'מילה ועוד word בשורה\n'.repeat(55_000));
  await click('Refresh');
  await page.locator('.tree-item[title="big.md"]').click();
  await page.locator('#file-text').waitFor({ timeout: 20_000 });
  await page.locator('#file-text').focus();
  await page.keyboard.press('Control+f');
  const started = Date.now();
  await page.locator('#find-text').fill('word', { timeout: 20_000 });
  await page.locator('#find-count', { hasText: 'of 55000' }).waitFor({ timeout: 20_000 });
  console.log(`# find in 2 MB: ${Date.now() - started}ms`);
  await page.keyboard.press('Escape');
  await rm(join(root, 'big.md'));
  await click('Refresh');
});

test('makes the first commit and asks who is committing', async () => {
  git('init', '-q');
  await click('Refresh');
  await page.locator('#branch', { hasText: 'main' }).waitFor();
  await click('Changes (4)');
  await click('Stage all');
  await page.locator('#staged-count', { hasText: 'Staged: 4' }).waitFor();
  await click('Commit');
  await toast('Write a commit message first');
  await page.locator('#commit-message').fill('# גרסה ראשונה');
  await click('Commit');
  await dialogClick('Save and commit');
  await page.locator('#dialog .note.error', { hasText: 'Enter a name' }).waitFor();
  await page.locator('#dialog input').nth(0).fill('אורי');
  await page.locator('#dialog input').nth(1).fill('ori@example.com');
  await shot('g3-identity');
  await dialogClick('Save and commit');
  await toast('Committed');
  await page.locator('#no-changes').waitFor();
  assert.equal(git('log', '--format=%an|%s').trim(), 'אורי|# גרסה ראשונה');
  assert.equal(await page.locator('#commit-message').inputValue(), '');
});

test('shows edits side by side with changed words', async () => {
  await page.locator('#side-files').click();
  await page.locator('.skill-item').click();
  await page.locator('#field-description').fill('מסכם פגישות לרשימת החלטות ומשימות');
  const text = await page.locator('#body').inputValue();
  await page.locator('#body').fill(text.replace('שורה 30 עם skill', 'שורה 30 with a new skill'));
  await page.keyboard.press('Control+s');
  await toast('Saved');
  await page.locator('.tree-item[title="my-skill/SKILL.md"] .mark', { hasText: 'M' }).waitFor();
  await page.locator('.tree-item[title="my-skill"] .mark').waitFor();
  await click('Diff');
  await page.locator('#diff-body').waitFor();
  assert.deepEqual(await page.locator('.diff-text mark').allTextContents(), [
    'ישיבות',
    'פגישות',
    'עם',
    'with a new',
  ]);
  await click('Changes (1)');
  await shot('g4-diff');
  const folds = page.locator('.diff-fold');
  const hidden = await folds.count();
  await folds.first().click();
  assert.equal(await folds.count(), hidden - 1);
  await page.locator('#diff-body').focus();
  await page.keyboard.press('Control+f');
  await page.locator('#find-text').fill('שורה 59');
  await count('1 of 2');
  assert.equal(await folds.count(), 0);
  await page.keyboard.press('Escape');
  const top = () => page.locator('#diff-body').evaluate((node) => node.scrollTop);
  const start = await top();
  await page.keyboard.press('Control+ArrowUp');
  assert.ok((await top()) < start);
});

test('keeps old on the left in Hebrew and follows the direction', async () => {
  await page.getByRole('button', { name: 'עברית', exact: true }).click();
  await page.getByRole('button', { name: 'השוואה', exact: true }).click();
  const box = (selector) => page.locator(selector).first().boundingBox();
  assert.ok((await box('.diff-text.removed')).x < (await box('.diff-text.added')).x);
  await shot('g5-diff-hebrew');
  await page.locator('#diff-view [data-direction="ltr"]').click();
  assert.equal(
    await page
      .locator('.diff-text')
      .first()
      .evaluate((node) => getComputedStyle(node).direction),
    'ltr',
  );
  await page.locator('#diff-view [data-direction="auto"]').click();
  await page.locator('#language [data-language="en"]').click();
});

test('sees outside changes, stages, unstages and discards', async () => {
  await rm(join(root, 'gone.md'));
  await writeFile(join(root, 'run.py'), 'print(2)\n');
  await writeFile(join(root, 'new.md'), 'new\n');
  await refocus();
  await page.locator('#side-changes', { hasText: '(4)' }).waitFor();
  const row = (name) => page.locator('.change', { hasText: name });
  await row('run.py').locator('.change-name').click();
  await page.locator('.diff-text', { hasText: 'print(2)' }).waitFor();
  assert.deepEqual(await page.locator('.diff-text').allTextContents(), ['print(1)', 'print(2)']);
  assert.ok(await page.locator('#diff-edit').isHidden());
  await row('run.py').getByRole('button', { name: 'Stage: run.py' }).click();
  await page.locator('#diff-note', { hasText: 'Staged' }).waitFor();
  await page.locator('#staged-count', { hasText: 'Staged: 1' }).waitFor();
  await row('run.py').getByRole('button', { name: 'Unstage: run.py' }).click();
  await page.locator('#staged').waitFor({ state: 'hidden' });

  await row('run.py').getByRole('button', { name: 'Discard: run.py' }).click();
  await dialogClick('Cancel');
  assert.equal(await readFile(join(root, 'run.py'), 'utf8'), 'print(2)\n');
  for (const [name, confirm] of [
    ['run.py', 'Discard'],
    ['gone.md', 'Discard'],
    ['new.md', 'Delete'],
  ]) {
    await row(name)
      .getByRole('button', { name: `Discard: ${name}` })
      .click();
    await dialogClick(confirm);
    await row(name).waitFor({ state: 'detached' });
  }
  assert.equal(await readFile(join(root, 'run.py'), 'utf8'), 'print(1)\n');
  assert.equal(await readFile(join(root, 'gone.md'), 'utf8'), 'bye\n');
  await assert.rejects(access(join(root, 'new.md')));
  await page.locator('#diff-view').waitFor({ state: 'hidden' });
});

test('keeps the message when a hook stops the commit', async () => {
  const hook = join(root, '.git/hooks/pre-commit');
  await writeFile(hook, '#!/bin/sh\necho "אסור היום" >&2\nexit 1\n');
  await chmod(hook, 0o755);
  await click('Stage all');
  await page.locator('#staged-count').waitFor();
  await page.locator('#commit-message').fill('עדכון תיאור');
  await click('Commit');
  await page.locator('#dialog .output', { hasText: 'אסור היום' }).waitFor();
  await dialogClick('Close');
  assert.equal(await page.locator('#commit-message').inputValue(), 'עדכון תיאור');
  await rm(hook);
  await click('Commit');
  await toast('Committed');
  assert.equal(git('status', '--porcelain'), '');
});

test('shows the history of the open file', async () => {
  await page.locator('#side-files').click();
  await page.locator('.skill-item').click();
  await click('History');
  await page.locator('.diff-text mark').first().waitFor();
  assert.equal(await page.locator('.commit-item').count(), 2);
  await shot('g6-history');
  await page.locator('.commit-item').nth(1).click();
  await page.locator('.commit-item[aria-current="true"]', { hasText: 'גרסה ראשונה' }).waitFor();
  assert.equal(await page.locator('.diff-text.removed').count(), 0);
  await click('Edit');
  await page.locator('#body').waitFor();
});

test('discarding the open file brings back the committed text', async () => {
  const committed = await page.locator('#body').inputValue();
  await page.locator('#body').fill('טעות');
  await click('Diff');
  await dialogClick('Save');
  await page.locator('.diff-text.added', { hasText: 'טעות' }).waitFor();
  await click('Changes (1)');
  await page.getByRole('button', { name: 'Discard: my-skill/SKILL.md' }).click();
  await dialogClick('Discard');
  await toast('Changes discarded');
  assert.equal(await page.locator('#body').inputValue(), committed);
});

test('never replaces unsaved text when the window gets focus', async () => {
  await page.locator('#body').fill('עוד לא נשמר');
  await writeFile(join(root, 'other.md'), 'x\n');
  await refocus();
  await page.locator('#side-changes', { hasText: '(1)' }).waitFor();
  assert.equal(await page.locator('#body').inputValue(), 'עוד לא נשמר');
  assert.deepEqual(errors, []);
});
