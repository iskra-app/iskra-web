export interface SnapshotStorage {
  load(account: string): Promise<{ version: number; bytes: Uint8Array } | null>;
  store(account: string, previous: number, bytes: Uint8Array): Promise<boolean>;
  close(): void;
}

export interface SnapshotStorageFactory {
  open(name: string): Promise<SnapshotStorage>;
}

interface WasmArchive {
  read_segment(bytes: Uint8Array, hash: Uint8Array): Uint8Array;
  preview_vault_file(bytes: Uint8Array, revision: bigint, hash: Uint8Array): Uint8Array;
  free(): void;
}

interface WasmWitnessCheck {
  request(): Uint8Array;
  finish(record: Uint8Array, ledger: Uint8Array, response: Uint8Array, now: bigint): Uint8Array;
  free(): void;
}

export interface ArchiveCore {
  verify_web_ledger(ledger: Uint8Array, root: Uint8Array, floor: Uint8Array): Uint8Array;
  enroll_web_witness(account: Uint8Array, record: Uint8Array, key: Uint8Array, confirmedFingerprint: Uint8Array): Uint8Array;
  WebWitnessCheck: {
    start(account: Uint8Array, record: Uint8Array, now: bigint): WasmWitnessCheck;
  };
  WebArchiveReader: {
    open(file: Uint8Array, root: Uint8Array, password: Uint8Array, code: Uint8Array): WasmArchive;
  };
}

export interface ArchiveReader {
  readSegment(sealed: Uint8Array, expectedDigest: Uint8Array): Uint8Array;
  /** Supply a local file and its independently saved checkpoint. */
  previewVaultFile(file: Blob, trusted: Readonly<VaultCheckpoint>): Promise<VaultPreview>;
}

export interface VaultCheckpoint {
  revision: bigint;
  hash: string;
}

export interface VaultPreview {
  total: number;
  missing: number;
  messages: Array<{ id: string; text: string; truncated: boolean }>;
}

export const offlineAccountDatabase = 'iskra-x-offline-v1';
export const maximumOfflineFileBytes = 8 * 1024 * 1024;
export const maximumVaultRevision = 4096n;
const witnessDeadlineMs = 30_000;

function verifiedFingerprint(fingerprint: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(fingerprint) || /^0+$/.test(fingerprint)) {
    throw new TypeError('Invalid confirmed fingerprint');
  }
  return Uint8Array.from({ length: 32 }, (_, index) => Number.parseInt(fingerprint.slice(index * 2, index * 2 + 2), 16));
}

function bounded(bytes: Uint8Array, limit: number): void {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > limit) {
    throw new TypeError('Invalid Iskra X input size');
  }
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function decodeVaultPreview(encoded: Uint8Array): VaultPreview {
  const { total, missing, messages } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(encoded)) as {
    total: number;
    missing: number;
    messages: Array<{ id: number[]; text: string; truncated: boolean }>;
  };
  return {
    total, missing,
    messages: messages.map(({ id, text, truncated }) => ({
      id: id.map((byte) => byte.toString(16).padStart(2, '0')).join(''), text, truncated,
    })),
  };
}

function clockSeconds(): bigint {
  return BigInt(Math.floor(performance.now() / 1000));
}

function witnessExpired(): DOMException {
  return new DOMException('The witness check has expired', 'TimeoutError');
}

export class OfflineWorkspace {
  #core: ArchiveCore;
  #storage: SnapshotStorage;
  #witnessChecks = new Set<AbortController>();
  #closed = false;

  private constructor(core: ArchiveCore, storage: SnapshotStorage) {
    this.#core = core;
    this.#storage = storage;
  }

  static async open(core: ArchiveCore, storage: SnapshotStorageFactory): Promise<OfflineWorkspace> {
    return new OfflineWorkspace(core, await storage.open(offlineAccountDatabase));
  }

  #requireOpen(): void {
    if (this.#closed) throw new DOMException('The archive workspace has closed', 'InvalidStateError');
  }

  /** The caller confirms the first Root out of band before accepting its ledger. */
  async acceptLedger(confirmedRoot: string, ledger: Uint8Array): Promise<void> {
    this.#requireOpen();
    bounded(ledger, maximumOfflineFileBytes);
    const root = verifiedFingerprint(confirmedRoot);
    const input = ledger.slice();
    for (let attempt = 0; attempt < 3; attempt++) {
      const observed = await this.#storage.load(confirmedRoot);
      this.#requireOpen();
      const verified = this.#core.verify_web_ledger(input, root, observed?.bytes ?? new Uint8Array());
      if (observed && equal(observed.bytes, verified)) return;
      if (await this.#storage.store(confirmedRoot, observed?.version ?? 0, verified)) return;
    }
    throw new DOMException('Another tab changed the account checkpoint', 'InvalidStateError');
  }

  /** Confirm the witness fingerprint through a channel independent of the contact and its responses. */
  async enrollWitness(confirmedRoot: string, witnessKey: Uint8Array, confirmedWitness: string): Promise<void> {
    this.#requireOpen();
    const root = verifiedFingerprint(confirmedRoot);
    const fingerprint = verifiedFingerprint(confirmedWitness);
    bounded(witnessKey, 8192);
    const key = witnessKey.slice();
    const current = await this.#storage.load(confirmedRoot);
    this.#requireOpen();
    if (!current) throw new DOMException('Confirm the account Root and ledger first', 'InvalidStateError');
    const enrolled = this.#core.enroll_web_witness(root, current.bytes, key, fingerprint);
    if (equal(current.bytes, enrolled)) return;
    if (!await this.#storage.store(confirmedRoot, current.version, enrolled)) {
      throw new DOMException('Another tab changed the account checkpoint', 'InvalidStateError');
    }
  }

  /** Advance the local checkpoint with one live proof over a caller-selected route. */
  async verifyCurrentWitness(
    confirmedRoot: string,
    ledger: Uint8Array,
    answer: (request: Uint8Array, signal: AbortSignal) => Promise<Uint8Array>,
  ): Promise<void> {
    this.#requireOpen();
    const root = verifiedFingerprint(confirmedRoot);
    bounded(ledger, maximumOfflineFileBytes);
    const input = ledger.slice();
    const before = await this.#storage.load(confirmedRoot);
    this.#requireOpen();
    if (!before) throw new DOMException('Pin a witness for this Root first', 'InvalidStateError');
    const started = performance.now();
    const wall = Date.now();
    const challenge = this.#core.WebWitnessCheck.start(root, before.bytes, clockSeconds());
    const abort = new AbortController();
    const onPageHide = () => abort.abort(new DOMException('The witness request ended with the page', 'AbortError'));
    const timer = setTimeout(() => abort.abort(witnessExpired()), witnessDeadlineMs);
    this.#witnessChecks.add(abort);
    globalThis.addEventListener?.('pagehide', onPageHide);
    const requireFresh = () => {
      this.#requireOpen();
      abort.signal.throwIfAborted();
      const elapsed = performance.now() - started;
      const wallElapsed = Date.now() - wall;
      if (elapsed < 0 || elapsed >= witnessDeadlineMs || wallElapsed < 0 || wallElapsed >= witnessDeadlineMs) {
        throw witnessExpired();
      }
    };
    try {
      const stopped = new Promise<never>((_, reject) => {
        abort.signal.addEventListener('abort', () => reject(abort.signal.reason), { once: true });
      });
      const request = challenge.request();
      const reply = Promise.resolve().then(() => {
        abort.signal.throwIfAborted();
        return answer(request, abort.signal);
      });
      const proof = await Promise.race([reply, stopped]);
      requireFresh();
      bounded(proof, 40 * 1024);
      const response = proof.slice();
      const current = await this.#storage.load(confirmedRoot);
      requireFresh();
      if (!current || current.version !== before.version) {
        throw new DOMException('Another tab changed the account checkpoint', 'InvalidStateError');
      }
      const verified = challenge.finish(current.bytes, input, response, clockSeconds());
      requireFresh();
      if (!await this.#storage.store(confirmedRoot, current.version, verified)) {
        throw new DOMException('Another tab changed the account checkpoint', 'InvalidStateError');
      }
      requireFresh();
    } finally {
      clearTimeout(timer);
      this.#witnessChecks.delete(abort);
      globalThis.removeEventListener?.('pagehide', onPageHide);
      challenge.free();
    }
  }

  /** Supply only locally selected files. The callback owns any returned plaintext. */
  async withArchive<T>(
    confirmedRoot: string,
    kit: Uint8Array,
    password: Uint8Array,
    code: Uint8Array,
    use: (archive: ArchiveReader) => T | Promise<T>,
  ): Promise<T> {
    this.#requireOpen();
    const root = verifiedFingerprint(confirmedRoot);
    bounded(kit, maximumOfflineFileBytes);
    bounded(password, 1024);
    bounded(code, 80);
    const privatePassword = password.slice();
    const privateCode = code.slice();
    let reader: WasmArchive | undefined;
    try {
      if (!await this.#storage.load(confirmedRoot)) throw new DOMException('Confirm the account Root first', 'InvalidStateError');
      this.#requireOpen();
      reader = this.#core.WebArchiveReader.open(kit, root, privatePassword, privateCode);
    } finally {
      privatePassword.fill(0);
      privateCode.fill(0);
    }
    const requireReader = () => {
      this.#requireOpen();
      if (!reader) throw new DOMException('The archive is closed', 'InvalidStateError');
      return reader;
    };
    try {
      return await use({
        readSegment: (sealed, expectedDigest) => {
          const current = requireReader();
          bounded(sealed, maximumOfflineFileBytes);
          bounded(expectedDigest, 32);
          return current.read_segment(sealed, expectedDigest);
        },
        previewVaultFile: async (file, trusted) => {
          requireReader();
          if (!(file instanceof Blob) || file.size === 0 || file.size > maximumOfflineFileBytes) {
            throw new TypeError('Invalid Iskra X input size');
          }
          const { revision, hash } = trusted;
          if (typeof revision !== 'bigint' || revision < 1n || revision > maximumVaultRevision) {
            throw new TypeError('Invalid Vault checkpoint revision');
          }
          const expected = verifiedFingerprint(hash);
          const bytes = new Uint8Array(await file.arrayBuffer());
          const current = requireReader();
          bounded(bytes, maximumOfflineFileBytes);
          const encoded = current.preview_vault_file(bytes, revision, expected);
          try {
            return decodeVaultPreview(encoded);
          } finally {
            encoded.fill(0);
          }
        },
      });
    } finally {
      reader.free();
      reader = undefined;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const check of this.#witnessChecks) check.abort();
    this.#storage.close();
  }
}
