import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
await dialog.getByRole('button', { name: 'יצירה', exact: true }).click();
await toast('ה-skill נוצר');
await page.locator('#body').fill('# שלום\n\nטקסט **מודגש**\n');
await page.locator('#preview strong').waitFor();
await page.keyboard.press('Control+s');
await toast('נשמר');
const saved = await readFile(join(root, 'smoke-skill', 'SKILL.md'), 'utf8');
assert.match(saved, /name: smoke-skill[\s\S]*# שלום/);
assert.equal(await page.locator('#checks-title').textContent(), 'המבנה תקין');
await page.screenshot({ path: 'release/windows.png' });

await page.locator('#remove').click();
await dialog.getByRole('button', { name: 'מחיקה', exact: true }).click();
await toast('סל המיחזור');
await assert.rejects(access(join(root, 'smoke-skill')));

await page.evaluate(() => window.editor.closeWindow()).catch(() => undefined);
for (let attempt = 0; attempt < 30 && exitCode === undefined; attempt += 1) await delay(1000);
assert.equal(exitCode, 0);
console.log('smoke test passed');
process.exit(0);
