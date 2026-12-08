import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { indexedDB } from 'fake-indexeddb';
import { OfflineWorkspace } from '../src/iskra-x/workspace.ts';
import { openWitnessFixture, wire } from './iskra-x-witness-fixture.mjs';

const [binding, storageModule, executable] = process.argv.slice(2);
assert.ok(binding && storageModule && executable, 'Pass the Node WASM binding, store module and native witness fixture');
globalThis.indexedDB = indexedDB;
globalThis.isSecureContext = true;

const core = createRequire(import.meta.url)(resolve(binding));
const { AccountStorage } = await import(pathToFileURL(resolve(storageModule)).href);
const witness = await openWitnessFixture(executable);
const workspace = await OfflineWorkspace.open(core, AccountStorage);
const concurrent = await OfflineWorkspace.open(core, AccountStorage);
const records = await AccountStorage.open('iskra-x-offline-v1');
const fixture = witness.publicData;
const root = Buffer.from(fixture.account).toString('hex');
const pin = Buffer.from(fixture.fingerprint).toString('hex');
const otherPin = Buffer.from(fixture.otherFingerprint).toString('hex');
const source = (request) => witness.answer(request);
const refused = (error) => error === 'witness_refused';

try {
  await assert.rejects(workspace.enrollWitness(root, wire(fixture.pin), pin), { name: 'InvalidStateError' });
  await workspace.acceptLedger(root, wire(fixture.first));
  await assert.rejects(workspace.enrollWitness(root, wire(fixture.otherPin), pin), refused);
  await workspace.enrollWitness(root, wire(fixture.pin), pin);
  await assert.rejects(workspace.enrollWitness(root, wire(fixture.otherPin), otherPin), refused);
  await assert.rejects(workspace.acceptLedger(root, wire(fixture.fork)));
  await assert.rejects(workspace.verifyCurrentWitness(root, wire(fixture.first), source), refused);
  await assert.rejects(workspace.verifyCurrentWitness(root, wire(fixture.fork), source), refused);
  await assert.rejects(workspace.verifyCurrentWitness(root, wire(fixture.current),
    (request) => witness.answer(request, 'different_key')), refused);

  const stored = await records.load(root);
  assert.equal(stored.version, 2);
  const stale = core.WebWitnessCheck.start(Uint8Array.from(fixture.account), stored.bytes, 100n);
  try {
    const proof = await source(stale.request());
    assert.throws(() => stale.finish(stored.bytes, wire(fixture.current), proof, 130n), refused);
    assert.throws(() => stale.finish(stored.bytes, wire(fixture.current), proof, 101n), refused);
  } finally {
    stale.free();
  }

  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  let issued;
  const priorRequest = new Promise((resolve) => { issued = resolve; });
  const inFlight = concurrent.verifyCurrentWitness(root, wire(fixture.current), async (request) => {
    issued();
    await hold;
    return source(request);
  });
  await priorRequest;
  let acceptedProof;
  try {
    await workspace.verifyCurrentWitness(root, wire(fixture.current), async (request) => {
      acceptedProof = await source(request);
      return acceptedProof;
    });
  } finally {
    release();
  }
  await assert.rejects(inFlight, { name: 'InvalidStateError' });
  await assert.rejects(workspace.verifyCurrentWitness(root, wire(fixture.current), () => Promise.resolve(acceptedProof)), refused);

  let observeSignal;
  const callbackStarted = new Promise((resolve) => { observeSignal = resolve; });
  const pendingClose = concurrent.verifyCurrentWitness(root, wire(fixture.current), (_request, signal) => {
    observeSignal(signal);
    return new Promise(() => {});
  });
  const signal = await callbackStarted;
  concurrent.close();
  await assert.rejects(pendingClose, { name: 'AbortError' });
  assert.equal(signal.aborted, true);

  workspace.close();
  const reopened = await OfflineWorkspace.open(core, AccountStorage);
  try {
    await assert.rejects(reopened.verifyCurrentWitness(root, wire(fixture.first), source), refused);
    assert.equal((await records.load(root)).version, 3);
    await reopened.verifyCurrentWitness(root, wire(fixture.current), source);
    assert.equal((await records.load(root)).version, 4);
  } finally {
    reopened.close();
  }
} finally {
  workspace.close();
  concurrent.close();
  records.close();
  await witness.close();
}

console.log('Real WASM and independent SQLCipher witness verified freshness, pinning, expiry, replay, cancellation and IndexedDB races');
