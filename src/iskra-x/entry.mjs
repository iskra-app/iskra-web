import initialize, * as core from './iskra_x_core.js';
import { AccountStorage } from './account-storage.mjs';
import { OfflineWorkspace } from './workspace.js';

/** Explicit activation on the origin that serves these compiled modules. */
export async function activateOfflineWorkspace() {
  await initialize();
  return OfflineWorkspace.open(core, AccountStorage);
}
