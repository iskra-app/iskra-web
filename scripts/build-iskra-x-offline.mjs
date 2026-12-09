import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const [bindingTool, compiledWasm, accountStorage, destination, optional] = process.argv.slice(2);
assert.ok(bindingTool && compiledWasm && accountStorage && destination,
  'Pass wasm-bindgen, the compiled core WASM, account-storage.mjs and a new output directory');
assert.ok(optional === undefined || ['--pairing-lab', '--archive-screen'].includes(optional), 'Unknown offline build option');
const pairingLab = optional === '--pairing-lab';
const archiveScreen = optional === '--archive-screen';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const output = resolve(destination);
const fromMatrix = relative(join(project, 'dist'), output);
assert.ok(isAbsolute(fromMatrix) || fromMatrix.split(sep)[0] === '..', 'Choose an output outside the normal app build');

function run(program, args, checkingVersion = false) {
  const result = spawnSync(program, args, {
    cwd: project,
    encoding: 'utf8',
    stdio: checkingVersion ? 'pipe' : 'inherit',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Iskra X offline build tool failed');
  return result.stdout;
}

assert.equal(run(bindingTool, ['--version'], true).trim(), 'wasm-bindgen 0.2.130');
await mkdir(output);
run(bindingTool, ['--target', 'web', '--out-name', 'iskra_x_core', '--out-dir', output, resolve(compiledWasm)]);
run(process.execPath, [
  'node_modules/typescript/bin/tsc', '--ignoreConfig', '--strict', '--noUncheckedIndexedAccess',
  '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler',
  '--lib', 'es2023,dom', '--declaration', '--outDir', output, 'src/iskra-x/workspace.ts',
  ...(pairingLab ? ['src/iskra-x/pairing-lab.ts'] : []),
]);
await copyFile(resolve(accountStorage), join(output, 'account-storage.mjs'));
await copyFile(join(project, 'src/iskra-x/entry.d.mts'), join(output, 'index.d.mts'));
await copyFile(join(project, 'src/iskra-x/entry.mjs'), join(output, 'index.mjs'));
if (pairingLab) {
  await copyFile(join(project, 'src/iskra-x/pairing-entry.mjs'), join(output, 'pairing-lab.mjs'));
  await copyFile(join(project, 'src/iskra-x/pairing-entry.d.mts'), join(output, 'pairing-lab.d.mts'));
}
if (archiveScreen) {
  await Promise.all([
    copyFile(join(project, 'src/iskra-x/archive-screen.html'), join(output, 'index.html')),
    copyFile(join(project, 'src/iskra-x/archive-screen.mjs'), join(output, 'archive-screen.mjs')),
    copyFile(join(project, 'src/iskra-x/archive-screen.css'), join(output, 'archive-screen.css')),
    copyFile(join(project, 'src/design/tokens.css'), join(output, 'tokens.css')),
  ]);
}
