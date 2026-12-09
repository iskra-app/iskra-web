import initialize, * as core from './iskra_x_core.js';
import { AccountStorage } from './account-storage.mjs';
import { PairingLab, checkPairingLabOrigin } from './pairing-lab.js';

export async function activatePairingLab() {
  checkPairingLabOrigin();
  if (typeof core.prepare_web_pairing !== 'function' || typeof core.read_web_pairing_offer !== 'function') {
    throw new Error('The local WASM was built without the pairing lab feature');
  }
  await initialize();
  return PairingLab.open(core, AccountStorage);
}
