import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const [output, fixturePath, nativeFixture] = process.argv.slice(2);
assert.ok(output && fixturePath && nativeFixture, 'Pass the pairing lab build, synthetic archive and native fixture binary');
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const root = Buffer.from(fixture.root).toString('hex');
const origin = 'http://127.0.0.1';
const otherOrigin = 'https://pairing-test.invalid';
const modulePaths = new Set([
  'index.mjs', 'account-storage.mjs', 'iskra_x_core.js', 'workspace.js',
  'iskra_x_core_bg.wasm', 'pairing-lab.mjs', 'pairing-lab.js',
]);
const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM_PATH,
  args: ['--disable-background-networking'],
});

try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (![origin, otherOrigin].includes(url.origin) || url.search || route.request().method() !== 'GET') return route.abort();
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
    if (!modulePaths.has(name)) return route.abort();
    return route.fulfill({
      contentType: name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      path: resolve(output, name),
    });
  });
  const gates = new Map();
  await context.exposeBinding('pairingTestBarrier', (_source, phase, previous) => {
    const prior = gates.get(phase);
    if (prior) {
      clearTimeout(prior.timer);
      assert.equal(previous, prior.previous, 'Both contenders reach the CAS with the same prior version');
      prior.resolve();
      return;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Pairing race did not reach both CAS calls')), 12_000);
      gates.set(phase, { previous, resolve, timer });
    });
  });
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([first.goto(origin), second.goto(origin)]);
  await first.evaluate(async ({ root, ledger }) => {
    const { activateOfflineWorkspace } = await import('/index.mjs');
    const workspace = await activateOfflineWorkspace();
    assertInBrowser(typeof workspace.prepare === 'undefined');
    await workspace.acceptLedger(root, new TextEncoder().encode(JSON.stringify(ledger)));
    workspace.close();
    function assertInBrowser(condition) { if (!condition) throw new Error('Archive workspace gained a pairing entry'); }
  }, { root, ledger: fixture.extended });

  const external = await context.newPage();
  await external.goto(otherOrigin);
  const externalGuard = await external.evaluate(async () => {
    const { activatePairingLab } = await import('/pairing-lab.mjs');
    try { await activatePairingLab(); } catch (error) { return error.name; }
    return 'accepted';
  });
  assert.equal(externalGuard, 'SecurityError');
  await external.close();

  await first.addScriptTag({ content: 'globalThis.pairingInlineRan = true' }).catch(() => undefined);
  assert.equal(await first.evaluate(() => Boolean(globalThis.pairingInlineRan)), false);

  const race = (page, phase, session) => page.evaluate(async ({ root, phase, session }) => {
    const [{ default: initialize, ...core }, { PairingLab }, { AccountStorage }] = await Promise.all([
      import('/iskra_x_core.js'), import('/pairing-lab.js'), import('/account-storage.mjs'),
    ]);
    await initialize();
    const storage = {
      async open(name) {
        const real = await AccountStorage.open(name);
        if (name !== 'iskra-x-pairing-lab-v1') return real;
        return {
          load: (id) => real.load(id),
          async store(id, prior, bytes) {
            const subtle = crypto.subtle;
            const encrypt = subtle.encrypt;
            subtle.encrypt = async (...parameters) => {
              const ciphertext = await encrypt.apply(subtle, parameters);
              await globalThis.pairingTestBarrier(phase, prior);
              return ciphertext;
            };
            try { return await real.store(id, prior, bytes); } finally { subtle.encrypt = encrypt; }
          },
          close: () => real.close(),
        };
      },
    };
    const lab = await PairingLab.open(core, storage);
    try {
      if (phase === 'prepare') return { prepared: await lab.prepare(root, 'Synthetic Web device') };
      const offer = await lab.claim(root, session);
      return { offer: JSON.parse(new TextDecoder().decode(offer)) };
    } catch (error) {
      return { error: error.name ?? String(error) };
    } finally {
      lab.close();
    }
  }, { root, phase, session });

  const started = await Promise.all([race(first, 'prepare'), race(second, 'prepare')]);
  const winner = started.find((result) => result.prepared)?.prepared;
  assert.ok(winner);
  assert.equal(started.filter((result) => result.error === 'InvalidStateError').length, 1);
  await first.reload();
  const recovered = await first.evaluate(async (root) => {
    const { activatePairingLab } = await import('/pairing-lab.mjs');
    const lab = await activatePairingLab();
    try { return await lab.pending(root); } finally { lab.close(); }
  }, root);
  assert.deepEqual(recovered, winner, 'The losing write leaves the initial offer intact across reload');

  const protectedState = await first.evaluate(async ({ root, expected }) => {
    const { AccountStorage } = await import('/account-storage.mjs');
    const { activatePairingLab } = await import('/pairing-lab.mjs');
    const { default: initialize, read_web_pairing_offer } = await import('/iskra_x_core.js');
    await initialize();
    const id = 'iskra-x-pairing-lab-v1';
    const alias = 'f'.repeat(64);
    const store = await AccountStorage.open(id);
    const lab = await activatePairingLab();
    const input = (hex) => Uint8Array.from(hex.match(/../g), (pair) => Number.parseInt(pair, 16));
    const request = (operation) => new Promise((resolve, reject) => {
      operation.onsuccess = () => resolve(operation.result);
      operation.onerror = () => reject(operation.error);
    });
    let snapshot;
    let damaged;
    let db;
    try {
      snapshot = await store.load(root);
      if (!snapshot) throw new Error('Pending state is missing');
      const key = () => snapshot.bytes.slice(2, 34);
      const envelope = snapshot.bytes.subarray(34);
      const session = input(expected.session);
      const now = BigInt(Math.floor(Date.now() / 1000));
      const refused = (account, handle, at) => {
        const candidateKey = key();
        try {
          read_web_pairing_offer(input(account), input(handle), envelope, at, candidateKey);
          return false;
        } catch (error) {
          return error === 'pairing_refused' && candidateKey.every((byte) => byte === 0);
        } finally {
          candidateKey.fill(0);
        }
      };
      const wrongRoot = refused(alias, expected.session, now);
      const wrongSession = refused(root, alias, now);
      const expiredNative = refused(root, expected.session, expected.expiresAt);
      const originalKey = key();
      const publicBytes = read_web_pairing_offer(input(root), session, envelope, now, originalKey);
      const validKeyWasCleared = originalKey.every((byte) => byte === 0);
      originalKey.fill(0);
      publicBytes.fill(0);

      db = await request(indexedDB.open(id));
      const reading = db.transaction(['keys', 'snapshots']);
      const [wrappingKey, raw] = await Promise.all([
        request(reading.objectStore('keys').get(root)),
        request(reading.objectStore('snapshots').get(root)),
      ]);
      const ciphertext = new TextDecoder().decode(raw.ciphertext);
      const sealedStorage = wrappingKey instanceof CryptoKey && wrappingKey.extractable === false
        && raw.ciphertext instanceof ArrayBuffer && !ciphertext.includes('device_key')
        && !ciphertext.includes('Synthetic Web device');
      const copy = db.transaction(['keys', 'snapshots'], 'readwrite', { durability: 'strict' });
      await new Promise((resolve, reject) => {
        copy.oncomplete = resolve;
        copy.onabort = () => reject(copy.error);
        copy.objectStore('keys').add(wrappingKey, alias);
        copy.objectStore('snapshots').add(raw, alias);
      });
      let outerCopy = false;
      try { await store.load(alias); } catch (error) { outerCopy = error.name === 'OperationError'; }

      damaged = snapshot.bytes.slice();
      damaged[damaged.length - 1] ^= 1;
      if (!await store.store(root, snapshot.version, damaged)) throw new Error('Could not inject the synthetic corruption');
      let rejected = false;
      try { await lab.claim(root, expected.session); } catch (error) { rejected = error === 'pairing_refused'; }
      const unchanged = await store.load(root);
      const preserved = unchanged?.version === snapshot.version + 1;
      unchanged?.bytes.fill(0);
      if (!preserved || !await store.store(root, snapshot.version + 1, snapshot.bytes)) {
        throw new Error('Rejected corruption consumed the offer');
      }
      return { wrongRoot, wrongSession, expiredNative, validKeyWasCleared, sealedStorage, outerCopy, rejected, preserved };
    } finally {
      snapshot?.bytes.fill(0);
      damaged?.fill(0);
      lab.close();
      store.close();
      db?.close();
    }
  }, { root, expected: winner });
  for (const [protection, confirmed] of Object.entries(protectedState)) assert.ok(confirmed, protection);

  const claimed = await Promise.all([race(first, 'claim', winner.session), race(second, 'claim', winner.session)]);
  const publicOffer = claimed.find((result) => result.offer)?.offer;
  assert.ok(publicOffer);
  assert.deepEqual(Object.keys(publicOffer).sort(), ['body', 'proof']);
  assert.deepEqual(publicOffer.body.account, fixture.root);
  assert.equal(Buffer.from(publicOffer.body.session).toString('hex'), winner.session);
  assert.equal(publicOffer.body.leaf_reference.length, 48);
  assert.ok(publicOffer.body.key_package.length > 1000);
  assert.equal(publicOffer.body.device.role, 'member');
  assert.equal(claimed.filter((result) => result.error === 'InvalidStateError').length, 1);

  const checkNative = (offer, root, now) => {
    const result = spawnSync(nativeFixture, ['--verify-pairing-offer'], {
      input: JSON.stringify({ offer, root, now }),
      timeout: 10_000,
    });
    assert.ifError(result.error);
    return result.status;
  };
  const claimsAt = publicOffer.body.issued;
  assert.equal(checkNative(publicOffer, fixture.root, claimsAt), 0);
  const otherRoot = fixture.root.map((byte, index) => index === 0 ? byte ^ 1 : byte);
  assert.equal(checkNative(publicOffer, otherRoot, claimsAt), 1);
  const renamed = structuredClone(publicOffer);
  renamed.body.device.label = 'Changed after signing';
  assert.equal(checkNative(renamed, fixture.root, claimsAt), 1);
  assert.equal(checkNative(publicOffer, fixture.root, Number(winner.expiresAt)), 1);

  await first.reload();
  const afterClaim = await first.evaluate(async ({ root, claimed }) => {
    const { activatePairingLab } = await import('/pairing-lab.mjs');
    const { AccountStorage } = await import('/account-storage.mjs');
    const lab = await activatePairingLab();
    const store = await AccountStorage.open('iskra-x-pairing-lab-v1');
    try {
      const row = await store.load(root);
      const retired = await lab.pending(root) === null && row?.bytes.length === 43
        && row.bytes[1] === 2;
      row?.bytes.fill(0);
      const next = await lab.prepare(root, 'Synthetic replacement');
      let rejectedOld = false;
      try { await lab.claim(root, claimed); } catch (error) { rejectedOld = error.name === 'InvalidStateError'; }
      const stillPending = (await lab.pending(root))?.session === next.session;
      const cancelled = await lab.cancel(root, next.session);
      const wiped = await lab.pending(root) === null;
      const expiring = await lab.prepare(root, 'Synthetic expiring offer');
      const currentTime = Date.now;
      let expired;
      try {
        Date.now = () => Number(expiring.expiresAt) * 1000;
        expired = await lab.pending(root) === null;
      } finally {
        Date.now = currentTime;
      }
      const noClockRevival = await lab.pending(root) === null;
      return { retired, unique: next.session !== claimed, rejectedOld, stillPending, cancelled, wiped, expired, noClockRevival };
    } finally {
      lab.close();
      store.close();
    }
  }, { root, claimed: winner.session });
  for (const [protection, confirmed] of Object.entries(afterClaim)) assert.ok(confirmed, protection);
  console.log(`Chromium ${browser.version()} verified the isolated pairing lab, sealed state reopen, two-tab CAS, native validation, expiry and cancellation`);
} finally {
  await browser.close();
}
