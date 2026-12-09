import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { openWitnessFixture } from './iskra-x-witness-fixture.mjs';

const [output, fixturePath, ...options] = process.argv.slice(2);
const archiveScreen = options.includes('--archive-screen');
const witnessExecutable = options.find((option) => option !== '--archive-screen');
assert.ok(output && fixturePath, 'Pass the local Iskra X build and synthetic fixture');
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const origin = 'http://127.0.0.1';
const archiveOrigin = 'http://127.0.0.1:43179';
const archiveCSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'";
const code = ['index.mjs', 'iskra_x_core.js', 'workspace.js', 'account-storage.mjs'];
const binary = 'iskra_x_core_bg.wasm';
const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_PATH,
  args: ['--disable-background-networking'],
});
let witness;

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const file = (name, buffer, mimeType = 'application/octet-stream') => ({ name, buffer, mimeType });
const dataFiles = {
  ledger: file('synthetic-ledger.json', Buffer.from(JSON.stringify(fixture.extended)), 'application/json'),
  kit: file('recovery.iskra', Buffer.from(fixture.kit)),
  vault: file('synthetic.iskravault', Buffer.from(fixture.portable.bytes)),
  previous: file('previous.iskravault', Buffer.from(fixture.portable.previous)),
};

async function openArchiveScreen(context, countRequests) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(archiveOrigin);
  const root = page.getByLabel('Отпечаток Root');
  const confirm = page.getByRole('button', { name: 'Подтвердить Root и реестр' });
  const status = page.getByRole('status');
  const checkpoint = page.getByLabel('Хеш архива');
  const password = page.getByLabel('Пароль Recovery Kit');
  const recoveryCode = page.getByLabel('Код восстановления');
  const vault = page.getByLabel('Файл архива');
  const show = page.getByRole('button', { name: 'Проверить и открыть' });
  const preview = page.getByRole('region', { name: 'Предпросмотр архива' });
  await expect(root).toBeEnabled();
  await expect(show).toBeHidden();
  const screenshots = process.env.ISKRA_ARCHIVE_SCREENSHOTS;
  if (screenshots) await page.screenshot({ path: resolve(screenshots, 'vault-trust-desktop.png') });
  const before = countRequests();
  await context.setOffline(true);
  await root.fill('ab'.repeat(32));
  await page.getByLabel('Подписанный реестр аккаунта').setInputFiles(dataFiles.ledger);
  await confirm.click();
  await expect(status).toHaveText('Реестр не прошёл проверку для этого Root.');
  await expect(show).toBeHidden();
  await root.fill(hex(fixture.root));
  await confirm.click();
  await expect(status).toHaveText('Root и подписанный реестр подтверждены.');

  await page.getByLabel('Файл Recovery Kit').setInputFiles(dataFiles.kit);
  await page.getByLabel('Ревизия архива').fill(String(fixture.portable.head.revision));
  const trustedHash = hex(fixture.portable.head.hash);
  async function submit(input, expectedHash) {
    await vault.setInputFiles(input);
    await password.fill(fixture.password);
    await recoveryCode.fill(fixture.code);
    await checkpoint.fill(expectedHash);
    await show.click();
  }
  await submit(dataFiles.vault, 'cd'.repeat(32));
  await expect(status).toContainText('Архив не прошёл проверку.');
  await expect(preview).toBeHidden();
  await submit(dataFiles.previous, trustedHash);
  await expect(status).toContainText('Архив не прошёл проверку.');
  await submit(dataFiles.vault, trustedHash);
  await expect(preview).toBeVisible();
  await expect(preview.getByText('verified portable text')).toBeVisible();
  await expect(preview.locator('li')).toHaveCount(50);
  await expect(preview.getByText('Текстовых записей в проверенной части: 52. Показано: 50.')).toBeVisible();
  await expect(password).toHaveValue('');
  await expect(recoveryCode).toHaveValue('');
  await expect(vault).toHaveValue('');
  await expect(show).toBeHidden();
  assert.equal(await preview.locator('li p').first().evaluate((element) => element.childElementCount), 0);
  if (screenshots) await page.screenshot({ path: resolve(screenshots, 'vault-preview-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (screenshots) await page.screenshot({ path: resolve(screenshots, 'vault-preview-mobile.png') });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await expect(preview).toBeHidden();
  await expect(page.locator('#messages')).toBeEmpty();
  await expect(vault).toHaveValue('');
  await expect(checkpoint).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Начать заново' })).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await page.getByRole('button', { name: 'Начать заново' }).click();
  await expect(root).toHaveValue('');
  await expect(confirm).toBeEnabled();
  await expect(show).toBeHidden();

  await root.fill(hex(fixture.root));
  await page.getByLabel('Подписанный реестр аккаунта').setInputFiles(dataFiles.ledger);
  await confirm.click();
  await expect(status).toHaveText('Root и подписанный реестр подтверждены.');
  await page.getByLabel('Файл Recovery Kit').setInputFiles(dataFiles.kit);
  await page.getByLabel('Ревизия архива').fill(String(fixture.portable.head.revision));
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    window.vaultReadStarted = new Promise((resolve) => {
      File.prototype.arrayBuffer = function () {
        if (!this.name.endsWith('.iskravault')) return read.call(this);
        return new Promise((finish) => {
          window.continueVaultRead = async () => finish(await read.call(this));
          resolve();
        });
      };
    });
  });
  await submit(dataFiles.vault, trustedHash);
  await page.evaluate(() => window.vaultReadStarted);
  await page.evaluate(async () => {
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    await window.continueVaultRead();
    await new Promise(requestAnimationFrame);
  });
  await expect(preview).toBeHidden();
  await expect(page.locator('#messages')).toBeEmpty();
  await expect(status).toContainText('Архив закрыт.');
  assert.equal(countRequests(), before);
  await context.setOffline(false);
  await page.close();
}

async function archiveTextRemainsInert(context) {
  const page = await context.newPage();
  const markup = '<img src="/probe-image" onerror="window.archiveInjected = true">';
  // The actual WASM path is exercised above. Here a hostile verified text value isolates the DOM sink.
  await page.route(`${archiveOrigin}/index.mjs`, (route) => route.fulfill({ contentType: 'text/javascript', body: `
    export async function activateOfflineWorkspace() {
      return {
        async acceptLedger() {},
        async withArchive(_root, _kit, _password, _code, use) {
          return use({ async previewVaultFile() { return {
            total: 1, missing: 0, messages: [{text: ${JSON.stringify(markup)}, truncated: false}]
          }; } });
        },
        close() {},
      };
    }
  ` }));
  await page.goto(archiveOrigin);
  await page.getByLabel('Отпечаток Root').fill(hex(fixture.root));
  await page.getByLabel('Подписанный реестр аккаунта').setInputFiles(dataFiles.ledger);
  await page.getByRole('button', { name: 'Подтвердить Root и реестр' }).click();
  await page.getByLabel('Файл Recovery Kit').setInputFiles(dataFiles.kit);
  await page.getByLabel('Файл архива').setInputFiles(dataFiles.vault);
  await page.getByLabel('Пароль Recovery Kit').fill(fixture.password);
  await page.getByLabel('Код восстановления').fill(fixture.code);
  await page.getByLabel('Ревизия архива').fill(String(fixture.portable.head.revision));
  await page.getByLabel('Хеш архива').fill(hex(fixture.portable.head.hash));
  await page.getByRole('button', { name: 'Проверить и открыть' }).click();
  await expect(page.locator('#messages p')).toHaveText(markup);
  await expect(page.locator('#messages img')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.archiveInjected), undefined);
  await page.close();
}

try {
  if (witnessExecutable) witness = await openWitnessFixture(witnessExecutable);
  const context = await browser.newContext({ serviceWorkers: 'block' });
  let requests = 0;
  await context.route('**/*', async (route) => {
    requests++;
    const url = new URL(route.request().url());
    if (archiveScreen && url.origin === archiveOrigin && !url.search && route.request().method() === 'GET') {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (![binary, ...code, 'index.html', 'archive-screen.mjs', 'archive-screen.css', 'tokens.css'].includes(name)) {
        return route.abort();
      }
      const type = name === binary ? 'application/wasm' : name.endsWith('.html') ? 'text/html; charset=utf-8'
        : name.endsWith('.css') ? 'text/css' : 'text/javascript';
      return route.fulfill({ contentType: type, headers: { 'content-security-policy': archiveCSP }, path: resolve(output, name) });
    }
    if (url.origin !== origin || url.search) return route.abort();
    if (witness && url.pathname === '/iskra-x/live-head' && route.request().method() === 'POST') {
      const request = route.request().postDataBuffer();
      assert.ok(request && request.length < 4096);
      const proof = await witness.answer(request);
      return route.fulfill({ contentType: 'application/json', body: Buffer.from(proof) });
    }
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
  await page.evaluate(async () => {
    const { activateOfflineWorkspace } = await import('/index.mjs');
    (await activateOfflineWorkspace()).close();
  });
  const requestsBeforePreview = requests;
  await context.setOffline(true);
  const restored = await page.evaluate(async (fixture) => {
    const { activateOfflineWorkspace } = await import('/index.mjs');
    const workspace = await activateOfflineWorkspace();
    const confirmedRoot = fixture.root.map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const encode = (text) => new TextEncoder().encode(text);
    const trusted = {
      revision: BigInt(fixture.portable.head.revision),
      hash: fixture.portable.head.hash.map((byte) => byte.toString(16).padStart(2, '0')).join(''),
    };
    const file = (bytes) => new File([Uint8Array.from(bytes)], 'Synthetic.iskravault');
    try {
      return await workspace.withArchive(
        confirmedRoot, Uint8Array.from(fixture.kit), encode(fixture.password), encode(fixture.code),
        async (archive) => {
          const plaintext = new TextDecoder().decode(archive.readSegment(Uint8Array.from(fixture.segment), Uint8Array.from(fixture.segmentHash)));
          const preview = await archive.previewVaultFile(file(fixture.portable.bytes), trusted);
          const partial = await archive.previewVaultFile(file(fixture.portable.partial), trusted);
          let previousRefused = false;
          try {
            await archive.previewVaultFile(file(fixture.portable.previous), trusted);
          } catch (error) {
            if (error !== 'authority_refused') throw error;
            previousRefused = true;
          }
          return { plaintext, preview, partial, previousRefused };
        },
      );
    } finally {
      workspace.close();
    }
  }, fixture);
  assert.equal(restored.plaintext, fixture.plaintext);
  assert.equal(restored.preview.total, 52);
  assert.equal(restored.preview.missing, 0);
  assert.equal(restored.preview.messages.length, 50);
  assert.deepEqual(restored.preview.messages[1], { id: '03'.repeat(32), text: 'verified portable text', truncated: false });
  assert.deepEqual(restored.partial, { total: 0, missing: 1, messages: [] });
  assert.equal(restored.previousRefused, true);
  assert.equal(requests, requestsBeforePreview);
  console.log(`Chromium ${browser.version()} passed isolated Iskra X archive, offline portable Vault preview and real IndexedDB reopen under CSP`);
  await context.setOffline(false);
  if (archiveScreen) {
    await openArchiveScreen(context, () => requests);
    await archiveTextRemainsInert(context);
    console.log(`Chromium ${browser.version()} passed archive screen file inputs, offline preview, inert text and pagehide lock`);
  }
  if (witness) {
    await page.evaluate(async (data) => {
      const { activateOfflineWorkspace } = await import('/index.mjs');
      const workspace = await activateOfflineWorkspace();
      const hex = (bytes) => bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
      const wire = (value) => new TextEncoder().encode(JSON.stringify(value));
      const root = hex(data.account);
      let accepted;
      try {
        await workspace.acceptLedger(root, wire(data.first));
        await workspace.enrollWitness(root, wire(data.pin), hex(data.fingerprint));
        await workspace.verifyCurrentWitness(root, wire(data.current), async (request, signal) => {
          const response = await fetch('/iskra-x/live-head', { method: 'POST', body: request, signal });
          if (!response.ok) throw new Error('Witness fixture refused');
          accepted = new Uint8Array(await response.arrayBuffer());
          return accepted;
        });
        try {
          await workspace.verifyCurrentWitness(root, wire(data.current), () => Promise.resolve(accepted));
        } catch (error) {
          if (error === 'witness_refused') return;
          throw error;
        }
        throw new Error('Chromium accepted a replayed proof');
      } finally {
        workspace.close();
      }
    }, witness.publicData);
    await page.reload();
    await page.evaluate(async (data) => {
      const { activateOfflineWorkspace } = await import('/index.mjs');
      const workspace = await activateOfflineWorkspace();
      const root = data.account.map((byte) => byte.toString(16).padStart(2, '0')).join('');
      const ledger = new TextEncoder().encode(JSON.stringify(data.current));
      try {
        await workspace.verifyCurrentWitness(root, ledger, async (request, signal) => {
          const response = await fetch('/iskra-x/live-head', { method: 'POST', body: request, signal });
          if (!response.ok) throw new Error('Witness fixture refused');
          return new Uint8Array(await response.arrayBuffer());
        });
      } finally {
        workspace.close();
      }
    }, witness.publicData);
    console.log(`Chromium ${browser.version()} verified a real signed witness, rejected replay and restored the pinned head`);
  }
} finally {
  try { await browser.close(); } finally { await witness?.close(); }
}
