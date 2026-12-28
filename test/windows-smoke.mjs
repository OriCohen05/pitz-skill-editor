import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const executable = resolve(process.argv[2]);
const root = join(await mkdtemp(join(tmpdir(), 'smoke-')), 'ספרייה שלי');
const profile = join(process.env.APPDATA, 'pitzuach-skill-editor');
await mkdir(root, { recursive: true });
await mkdir(profile, { recursive: true });
await writeFile(join(profile, 'settings.json'), JSON.stringify({ lastRoot: root }));

await mkdir(join(root, 'shared'));
await writeFile(join(root, 'shared', 'style.md'), '# סגנון\r\n');

const started = Date.now();
const child = spawn(executable, ['--remote-debugging-port=9333'], { stdio: 'inherit' });
let exitCode;
child.on('exit', (code) => {
  exitCode = code;
});

let browser;
for (let attempt = 0; attempt < 90 && !browser; attempt += 1) {
  await delay(1000);
  browser = await chromium.connectOverCDP('http://127.0.0.1:9333').catch(() => undefined);
}
assert.ok(browser, `the app did not start (exit code ${exitCode})`);
const page = browser.contexts()[0].pages()[0];
await page.locator('#new-skill:enabled').waitFor();
console.log(`started in ${Date.now() - started}ms`);

const dialog = page.locator('#dialog');
const toast = (text) => page.locator('#toast', { hasText: text }).waitFor();
await page.locator('#new-skill').click();
await dialog.locator('input[dir=ltr]').fill('smoke-skill');
await dialog.locator('textarea').fill('בדיקת הפעלה');
await dialog.getByText('עם קבצים נלווים').click();
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await toast('Skill created');
await page.locator('#body').fill('# שלום\n\nטקסט **מודגש**\n');
await page.locator('#preview strong').waitFor();
await page.keyboard.press('Control+s');
await toast('Saved');
const saved = await readFile(join(root, 'smoke-skill', 'SKILL.md'), 'utf8');
assert.match(saved, /name: smoke-skill[\s\S]*# שלום/);
assert.equal(await page.locator('#checks-title').textContent(), 'Structure is valid');
await page.screenshot({ path: 'release/windows.png' });

const second = spawn(executable, [], { stdio: 'inherit' });
const secondExit = await Promise.race([
  new Promise((done) => second.on('exit', done)),
  delay(60000, 'timeout'),
]);
assert.equal(secondExit, 0);
assert.equal(exitCode, undefined);
await page.locator('#tab-files').click();
await page.locator('#file-list').getByRole('button', { name: 'guide.md' }).click();
await page.locator('#file-text').waitFor();

await page.locator('.tree-item[title="shared"]').click();
await page.locator('.tree-item[title="shared/style.md"]').click();
await page.locator('#file-preview h1').waitFor();
await page.locator('#file-text').fill('# חדש\n');
await page.keyboard.press('Control+s');
await page.locator('#save:disabled').waitFor();
assert.equal(await readFile(join(root, 'shared', 'style.md'), 'utf8'), '# חדש\r\n');
await page.locator('.skill-item').click();
await page.locator('#body').fill('style.md');
await page.locator('#body').click({ position: { x: 30, y: 18 }, modifiers: ['Control'] });
await dialog.getByRole('button', { name: 'Continue without saving', exact: true }).click();
await page.locator('#file-title', { hasText: 'shared/style.md' }).waitFor();
await page.locator('.skill-item').click();

const connections = execFileSync(
  'powershell',
  [
    '-NoProfile',
    '-Command',
    '$ids = (Get-Process pitzuach-skill-editor).Id; Get-NetTCPConnection | Where-Object { $ids -contains $_.OwningProcess -and $_.State -ne \'Bound\' } | ForEach-Object { "$($_.RemoteAddress) $($_.State)" }',
  ],
  { encoding: 'utf8' },
)
  .split(/\r?\n/)
  .filter(Boolean);
console.log('connections:', connections);
assert.ok(connections.length > 0);
assert.ok(connections.every((line) => /^(127\.0\.0\.1|0\.0\.0\.0|::1?) /.test(line)));

await page.locator('#remove').click();
await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
await toast('Recycle Bin');
await assert.rejects(access(join(root, 'smoke-skill')));

await page.evaluate(() => window.editor.closeWindow()).catch(() => undefined);
for (let attempt = 0; attempt < 30 && exitCode === undefined; attempt += 1) await delay(1000);
assert.equal(exitCode, 0);
console.log('smoke test passed');
process.exit(0);
