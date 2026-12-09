import { offlineAccountDatabase, type SnapshotStorage, type SnapshotStorageFactory } from './workspace.js';

export interface PairingCore {
  prepare_web_pairing(root: Uint8Array, label: string, now: bigint, key: Uint8Array): Uint8Array;
  read_web_pairing_offer(root: Uint8Array, session: Uint8Array, sealed: Uint8Array, now: bigint, key: Uint8Array): Uint8Array;
}

export interface PendingOffer {
  session: string;
  expiresAt: bigint;
}

const database = 'iskra-x-pairing-lab-v1';
const format = 1;
const pending = 1;
const retired = 2;
const keyBytes = 32;
const headerBytes = 41;
const envelopeOverhead = 40;
const maximumEnvelope = 128 * 1024 + headerBytes + envelopeOverhead;
const keyStart = 2;
const envelopeStart = keyStart + keyBytes;
const loopbackHosts = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function checkPairingLabOrigin(): void {
  if (typeof window === 'undefined' || !window.isSecureContext || !window.crypto?.subtle || window.top !== window
      || !loopbackHosts.has(window.location.hostname)
      || !['http:', 'https:'].includes(window.location.protocol)
      || window.navigator.serviceWorker?.controller) {
    throw new DOMException('The pairing lab requires its isolated loopback origin', 'SecurityError');
  }
}

function fingerprint(value: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(value) || /^0+$/.test(value)) {
    throw new TypeError('Invalid confirmed fingerprint');
  }
  return Uint8Array.from({ length: 32 }, (_, index) => Number.parseInt(value.slice(index * 2, index * 2 + 2), 16));
}

function clockSeconds(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

function invalidState(message: string): DOMException {
  return new DOMException(message, 'InvalidStateError');
}

function malformed(): DOMException {
  return new DOMException('Invalid protected pairing record', 'DataError');
}

function label(header: Uint8Array): PendingOffer {
  if (header[0] !== format || header.length !== headerBytes) throw malformed();
  const session = Array.from(header.subarray(1, 33), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const expiresAt = new DataView(header.buffer, header.byteOffset, header.byteLength).getBigUint64(33);
  if (/^0+$/.test(session) || expiresAt === 0n) throw malformed();
  return { session, expiresAt };
}

function sealedHeader(envelope: Uint8Array): Uint8Array {
  if (envelope.length <= headerBytes + envelopeOverhead || envelope.length > maximumEnvelope) throw malformed();
  return envelope.subarray(0, headerBytes);
}

type RecordState =
  | { kind: 'retired' }
  | { kind: 'pending'; offer: PendingOffer; key: Uint8Array; sealed: Uint8Array };

function parseRecord(bytes: Uint8Array): RecordState {
  if (bytes[0] !== format) throw malformed();
  if (bytes[1] === retired && bytes.length === 2 + headerBytes) {
    label(bytes.subarray(2));
    return { kind: 'retired' };
  }
  if (bytes[1] !== pending || bytes.length <= envelopeStart) throw malformed();
  const sealed = bytes.subarray(envelopeStart);
  return { kind: 'pending', offer: label(sealedHeader(sealed)), key: bytes.subarray(keyStart, envelopeStart), sealed };
}

/** A lab-only, opt-in API for retiring one real native public offer.
 * No optical PSK, approval, active device or MLS state is exposed.
 */
export class PairingLab {
  readonly #core: PairingCore;
  readonly #archive: SnapshotStorage;
  readonly #offers: SnapshotStorage;
  #closed = false;
  readonly #onPageHide = () => this.close();

  private constructor(core: PairingCore, archive: SnapshotStorage, offers: SnapshotStorage) {
    this.#core = core;
    this.#archive = archive;
    this.#offers = offers;
    globalThis.addEventListener('pagehide', this.#onPageHide, { once: true });
  }

  static async open(core: PairingCore, storage: SnapshotStorageFactory): Promise<PairingLab> {
    checkPairingLabOrigin();
    const archive = await storage.open(offlineAccountDatabase);
    try {
      return new PairingLab(core, archive, await storage.open(database));
    } catch (error) {
      archive.close();
      throw error;
    }
  }

  #requireOpen(): void {
    if (this.#closed) throw invalidState('The pairing lab has closed');
    checkPairingLabOrigin();
  }

  async #confirmedRoot(confirmedRoot: string): Promise<Uint8Array> {
    this.#requireOpen();
    const root = fingerprint(confirmedRoot);
    const accepted = await this.#archive.load(confirmedRoot);
    if (!accepted) throw invalidState('Confirm the account Root and ledger in the archive workspace first');
    accepted.bytes.fill(0);
    this.#requireOpen();
    return root;
  }

  async prepare(confirmedRoot: string, deviceLabel: string): Promise<PendingOffer> {
    const root = await this.#confirmedRoot(confirmedRoot);
    if (typeof deviceLabel !== 'string' || deviceLabel.length === 0 || deviceLabel.length > 256) {
      throw new TypeError('Invalid device label');
    }
    const before = await this.#offers.load(confirmedRoot);
    try {
      this.#requireOpen();
      if (before) {
        const previous = parseRecord(before.bytes);
        if (previous.kind === 'pending' && clockSeconds() < previous.offer.expiresAt) {
          throw invalidState('A pairing offer is already pending');
        }
      }
      const key = crypto.getRandomValues(new Uint8Array(keyBytes));
      const wasmKey = key.slice();
      let record: Uint8Array | undefined;
      try {
        const envelope = this.#core.prepare_web_pairing(root, deviceLabel, clockSeconds(), wasmKey);
        const result = label(sealedHeader(envelope));
        record = new Uint8Array(envelopeStart + envelope.length);
        record.set([format, pending]);
        record.set(key, keyStart);
        record.set(envelope, envelopeStart);
        this.#requireOpen();
        if (!await this.#offers.store(confirmedRoot, before?.version ?? 0, record)) {
          throw invalidState('Another tab changed the pending pairing state');
        }
        this.#requireOpen();
        return result;
      } finally {
        wasmKey.fill(0);
        key.fill(0);
        record?.fill(0);
      }
    } finally {
      before?.bytes.fill(0);
    }
  }

  async pending(confirmedRoot: string): Promise<PendingOffer | null> {
    await this.#confirmedRoot(confirmedRoot);
    const before = await this.#offers.load(confirmedRoot);
    if (!before) return null;
    try {
      this.#requireOpen();
      const state = parseRecord(before.bytes);
      if (state.kind === 'retired') return null;
      if (clockSeconds() >= state.offer.expiresAt) {
        await this.#retire(confirmedRoot, before.version, state.sealed);
        return null;
      }
      return state.offer;
    } finally {
      before.bytes.fill(0);
    }
  }

  /** Verify and retire the pending state via CAS before exposing the signed offer. */
  async claim(confirmedRoot: string, expectedSession: string): Promise<Uint8Array> {
    const root = await this.#confirmedRoot(confirmedRoot);
    const session = fingerprint(expectedSession);
    const before = await this.#offers.load(confirmedRoot);
    if (!before) throw invalidState('No pairing offer is pending');
    try {
      this.#requireOpen();
      const state = parseRecord(before.bytes);
      if (state.kind !== 'pending' || state.offer.session !== expectedSession) {
        throw invalidState('The pairing offer is no longer available');
      }
      if (clockSeconds() >= state.offer.expiresAt) {
        await this.#retire(confirmedRoot, before.version, state.sealed);
        throw invalidState('The pairing offer expired');
      }
      const offer = this.#core.read_web_pairing_offer(root, session, state.sealed, clockSeconds(), state.key);
      await this.#retire(confirmedRoot, before.version, state.sealed);
      if (clockSeconds() >= state.offer.expiresAt) throw invalidState('The pairing offer expired');
      return offer;
    } finally {
      before.bytes.fill(0);
    }
  }

  async cancel(confirmedRoot: string, expectedSession: string): Promise<boolean> {
    this.#requireOpen();
    fingerprint(confirmedRoot);
    fingerprint(expectedSession);
    const before = await this.#offers.load(confirmedRoot);
    if (!before) return false;
    try {
      this.#requireOpen();
      const state = parseRecord(before.bytes);
      if (state.kind !== 'pending' || state.offer.session !== expectedSession) return false;
      await this.#retire(confirmedRoot, before.version, state.sealed);
      return true;
    } finally {
      before.bytes.fill(0);
    }
  }

  async #retire(confirmedRoot: string, version: number, sealed: Uint8Array): Promise<void> {
    const tombstone = new Uint8Array(2 + headerBytes);
    tombstone.set([format, retired]);
    tombstone.set(sealedHeader(sealed), 2);
    this.#requireOpen();
    if (!await this.#offers.store(confirmedRoot, version, tombstone)) {
      throw invalidState('Another tab changed the pending pairing state');
    }
    this.#requireOpen();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    globalThis.removeEventListener('pagehide', this.#onPageHide);
    this.#archive.close();
    this.#offers.close();
  }
}
