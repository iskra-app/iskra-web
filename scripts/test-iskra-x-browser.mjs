import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { openWitnessFixture } from './iskra-x-witness-fixture.mjs';

const [output, fixturePath, witnessExecutable] = process.argv.slice(2);
assert.ok(output && fixturePath, 'Pass the local Iskra X build and synthetic fixture');
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const origin = 'http://127.0.0.1';
const code = ['index.mjs', 'iskra_x_core.js', 'workspace.js', 'account-storage.mjs'];
const binary = 'iskra_x_core_bg.wasm';
const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_PATH,
  args: ['--disable-background-networking'],
});
let witness;
try {
  if (witnessExecutable) witness = await openWitnessFixture(witnessExecutable);
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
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
