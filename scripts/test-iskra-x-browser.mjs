import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [output, fixturePath] = process.argv.slice(2);
assert.ok(output && fixturePath, 'Pass the local Iskra X build and synthetic fixture');
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const origin = 'http://127.0.0.1';
const code = ['index.mjs', 'iskra_x_core.js', 'workspace.js', 'account-storage.mjs'];
const binary = 'iskra_x_core_bg.wasm';
const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_PATH,
  args: ['--disable-background-networking'],
});
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.search) return route.abort();
    if (url.pathname === '/') {
      return route.fulfill({
        contentType: 'text/html',
        headers: {
          'content-security-policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; frame-ancestors 'none'",
        },
        body: '<!doctype html>',
      });
    }
    const name = url.pathname.slice(1);
    if (name !== binary && !code.includes(name)) return route.abort();
    return route.fulfill({
      contentType: name === binary ? 'application/wasm' : 'text/javascript',
      path: resolve(output, name),
    });
  });
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(async (fixture) => {
    const { activateOfflineWorkspace } = await import('/index.mjs');
    const workspace = await activateOfflineWorkspace();
    const confirmedRoot = fixture.root.map((byte) => byte.toString(16).padStart(2, '0')).join('');
    await workspace.acceptLedger(confirmedRoot, new TextEncoder().encode(JSON.stringify(fixture.extended)));
    workspace.close();
  }, fixture);
  await page.reload();
  const restored = await page.evaluate(async (fixture) => {
    const { activateOfflineWorkspace } = await import('/index.mjs');
    const workspace = await activateOfflineWorkspace();
    const confirmedRoot = fixture.root.map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const encode = (text) => new TextEncoder().encode(text);
    try {
      return await workspace.withArchive(
        confirmedRoot, Uint8Array.from(fixture.kit), encode(fixture.password), encode(fixture.code),
        (archive) => new TextDecoder().decode(archive.readSegment(Uint8Array.from(fixture.segment), Uint8Array.from(fixture.segmentHash))),
      );
    } finally {
      workspace.close();
    }
  }, fixture);
  assert.equal(restored, fixture.plaintext);
  console.log(`Chromium ${browser.version()} passed isolated Iskra X archive and real IndexedDB reopen under CSP`);
} finally {
  await browser.close();
}
