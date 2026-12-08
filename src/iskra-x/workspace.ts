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
  free(): void;
}

export interface ArchiveCore {
  verify_web_ledger(ledger: Uint8Array, root: Uint8Array, floor: Uint8Array): Uint8Array;
  WebArchiveReader: {
    open(file: Uint8Array, root: Uint8Array, password: Uint8Array, code: Uint8Array): WasmArchive;
  };
}

export interface ArchiveReader {
  readSegment(sealed: Uint8Array, expectedDigest: Uint8Array): Uint8Array;
}

const database = 'iskra-x-offline-v1';
const maximumWireBytes = 8 * 1024 * 1024;

function verifiedRootBytes(fingerprint: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(fingerprint) || /^0+$/.test(fingerprint)) {
    throw new TypeError('Invalid confirmed Root');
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

export class OfflineWorkspace {
  #core: ArchiveCore;
  #storage: SnapshotStorage;
  #closed = false;

  private constructor(core: ArchiveCore, storage: SnapshotStorage) {
    this.#core = core;
    this.#storage = storage;
  }

  static async open(core: ArchiveCore, storage: SnapshotStorageFactory): Promise<OfflineWorkspace> {
    return new OfflineWorkspace(core, await storage.open(database));
  }

  #requireOpen(): void {
    if (this.#closed) throw new DOMException('The archive workspace has closed', 'InvalidStateError');
  }

  /** The caller confirms the first Root out of band before accepting its ledger. */
  async acceptLedger(confirmedRoot: string, ledger: Uint8Array): Promise<void> {
    this.#requireOpen();
    bounded(ledger, maximumWireBytes);
    const root = verifiedRootBytes(confirmedRoot);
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

  /** Supply only locally selected files. The callback owns any returned plaintext. */
  async withArchive<T>(
    confirmedRoot: string,
    kit: Uint8Array,
    password: Uint8Array,
    code: Uint8Array,
    use: (archive: ArchiveReader) => T | Promise<T>,
  ): Promise<T> {
    this.#requireOpen();
    const root = verifiedRootBytes(confirmedRoot);
    bounded(kit, maximumWireBytes);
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
    try {
      return await use({
        readSegment: (sealed, expectedDigest) => {
          this.#requireOpen();
          if (!reader) throw new DOMException('The archive is closed', 'InvalidStateError');
          bounded(sealed, maximumWireBytes);
          bounded(expectedDigest, 32);
          return reader.read_segment(sealed, expectedDigest);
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
    this.#storage.close();
  }
}
