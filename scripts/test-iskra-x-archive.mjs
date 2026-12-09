import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { indexedDB } from 'fake-indexeddb';
import { OfflineWorkspace } from '../src/iskra-x/workspace.ts';

const [binding, storageModule, fixturePath] = process.argv.slice(2);
assert.ok(binding && storageModule && fixturePath, 'Pass the Node WASM binding, store module and synthetic fixture');
globalThis.indexedDB = indexedDB;
globalThis.isSecureContext = true;

const core = createRequire(import.meta.url)(resolve(binding));
const { AccountStorage } = await import(pathToFileURL(resolve(storageModule)).href);
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const encode = (value) => new TextEncoder().encode(value);
const wire = (value) => encode(JSON.stringify(value));

const root = Buffer.from(fixture.root).toString('hex');
const kit = Uint8Array.from(fixture.kit);
const password = encode(fixture.password);
const code = encode(fixture.code);
const segment = Uint8Array.from(fixture.segment);
const hash = Uint8Array.from(fixture.segmentHash);
const portable = new File([Uint8Array.from(fixture.portable.bytes)], 'Synthetic.iskravault');
const trusted = {
  revision: BigInt(fixture.portable.head.revision),
  hash: Buffer.from(fixture.portable.head.hash).toString('hex'),
};

const first = await OfflineWorkspace.open(core, AccountStorage);
const second = await OfflineWorkspace.open(core, AccountStorage);
try {
  assert.equal(core.verify_foundation(), true);
  await assert.rejects(first.withArchive(root, kit, password, code, () => false), { name: 'InvalidStateError' });
  await assert.rejects(first.acceptLedger('ab'.repeat(32), wire(fixture.first)), (error) => error === 'authority_refused');
  await first.acceptLedger(root, wire(fixture.first));

  const branches = [fixture.extended, fixture.fork];
  const raced = await Promise.allSettled([
    first.acceptLedger(root, wire(branches[0])),
    second.acceptLedger(root, wire(branches[1])),
  ]);
  const winner = raced.findIndex((result) => result.status === 'fulfilled');
  assert.ok(winner >= 0);
  assert.equal(raced.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(raced[1 - winner].reason, 'authority_refused');

  first.close();
  second.close();
  const reopened = await OfflineWorkspace.open(core, AccountStorage);
  try {
    await assert.rejects(reopened.acceptLedger(root, wire(fixture.first)), (error) => error === 'authority_refused');
    await assert.rejects(reopened.acceptLedger(root, wire(branches[1 - winner])), (error) => error === 'authority_refused');
    await reopened.acceptLedger(root, wire(branches[winner]));

    let escaped;
    let pending;
    let finishRead;
    const restored = await reopened.withArchive(root, kit, password, code, async (archive) => {
      escaped = archive;
      const badCiphertext = JSON.parse(new TextDecoder().decode(segment));
      badCiphertext.ciphertext[0] ^= 1;
      const changed = wire(badCiphertext);
      assert.throws(() => archive.readSegment(changed, hash), (error) => error === 'authority_refused');
      const dishonestHash = createHash('sha256').update(changed).digest();
      assert.throws(() => archive.readSegment(changed, dishonestHash), (error) => error === 'authority_refused');
      const preview = await archive.previewVaultFile(portable, trusted);
      assert.equal(preview.total, 52);
      assert.equal(preview.missing, 0);
      assert.equal(preview.messages.length, 50);
      assert.deepEqual(preview.messages.slice(0, 2), [
        { id: '01'.repeat(32), text: '🔒'.repeat(2000), truncated: true },
        { id: '03'.repeat(32), text: 'verified portable text', truncated: false },
      ]);
      assert.ok(preview.messages.every(({ id }) => id !== '02'.repeat(32) && id !== '04'.repeat(32)));
      const previewBytes = (bytes, head = trusted) => archive.previewVaultFile(new Blob([Uint8Array.from(bytes)]), head);
      await assert.rejects(previewBytes(fixture.portable.previous), (error) => error === 'authority_refused');
      await assert.rejects(archive.previewVaultFile(portable, { ...trusted, revision: trusted.revision - 1n }),
        (error) => error === 'authority_refused');
      await assert.rejects(archive.previewVaultFile(portable, { ...trusted, hash: 'ab'.repeat(32) }),
        (error) => error === 'authority_refused');
      await assert.rejects(archive.previewVaultFile(portable, { ...trusted, revision: 4097n }), TypeError);
      await assert.rejects(previewBytes(fixture.portable.bytes.slice(0, -1)), (error) => error === 'invalid_input');
      const damaged = fixture.portable.bytes.slice();
      damaged[damaged.length - 1] ^= 1;
      assert.equal((await previewBytes(damaged)).missing, 1);
      assert.deepEqual(await previewBytes(fixture.portable.partial), { total: 0, missing: 1, messages: [] });
      const oversized = new Blob([new Uint8Array(8 * 1024 * 1024 + 1)]);
      oversized.arrayBuffer = () => assert.fail('Read an oversized file');
      await assert.rejects(archive.previewVaultFile(oversized, trusted), TypeError);
      const delayed = new Blob([portable]);
      delayed.arrayBuffer = () => new Promise((resolve) => { finishRead = resolve; });
      pending = archive.previewVaultFile(delayed, trusted);
      return new TextDecoder().decode(archive.readSegment(segment, hash));
    });
    assert.equal(restored, fixture.plaintext);
    assert.throws(() => escaped.readSegment(segment, hash), { name: 'InvalidStateError' });
    await assert.rejects(escaped.previewVaultFile(portable, trusted), { name: 'InvalidStateError' });
    finishRead(await portable.arrayBuffer());
    await assert.rejects(pending, { name: 'InvalidStateError' });

    const stored = await AccountStorage.open('iskra-x-offline-v1');
    try {
      const checkpoint = await stored.load(root);
      assert.equal(checkpoint.version, 2);
      const record = JSON.parse(new TextDecoder().decode(checkpoint.bytes));
      assert.deepEqual(Object.keys(record).sort(), ['account', 'head', 'revision']);
      assert.equal(record.revision, 2);
    } finally {
      stored.close();
    }
  } finally {
    reopened.close();
  }
} finally {
  first.close();
  second.close();
  password.fill(0);
  code.fill(0);
}

console.log('Iskra X WASM archive, portable Vault preview bounds, Root pinning, IndexedDB CAS and reopen passed');
