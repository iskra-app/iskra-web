import { activateOfflineWorkspace } from './index.mjs';
import { maximumOfflineFileBytes, maximumVaultRevision } from './workspace.js';

const byId = (id) => document.getElementById(id);
const trust = byId('trust');
const trustFields = byId('trust-fields');
const unlock = byId('unlock');
const unlockFields = byId('unlock-fields');
const preview = byId('preview');
const messages = byId('messages');
const coverage = byId('coverage');
const status = byId('status');
const restart = byId('restart');
const lockButton = byId('lock');
const rootInput = byId('root');
const passwordInput = byId('password');
const codeInput = byId('code');
const encoder = new TextEncoder();
const supportedHosts = new Set(['127.0.0.1', '[::1]', 'localhost']);
const originError = 'Откройте экран на отдельном локальном адресе без service worker.';

let generation = 0;
let workspace;
let confirmedRoot;
let credentials;
let suspended = false;

function isolatedOrigin() {
  return window.isSecureContext && window.crypto?.subtle && window.top === window
    && supportedHosts.has(location.hostname) && Boolean(location.port)
    && ['http:', 'https:'].includes(location.protocol) && !navigator.serviceWorker?.controller;
}

function clearPreview() {
  messages.replaceChildren();
  coverage.textContent = '';
  preview.hidden = true;
}

function eraseCredentials(value) {
  value?.password.fill(0);
  value?.code.fill(0);
}

function lock(reason = 'Архив закрыт. Введите данные заново, чтобы открыть его.') {
  generation++;
  workspace?.close();
  workspace = undefined;
  confirmedRoot = undefined;
  eraseCredentials(credentials);
  credentials = undefined;
  trust.reset();
  unlock.reset();
  trustFields.disabled = true;
  unlockFields.disabled = true;
  trust.hidden = true;
  unlock.hidden = true;
  clearPreview();
  lockButton.disabled = true;
  restart.hidden = !isolatedOrigin();
  restart.disabled = suspended;
  status.textContent = reason;
}

async function openWorkspace() {
  if (!isolatedOrigin()) { lock(originError); return; }
  const expected = ++generation;
  restart.hidden = true;
  status.textContent = 'Подготовка локального чтения…';
  try {
    const opened = await activateOfflineWorkspace();
    if (expected !== generation || !isolatedOrigin()) { opened.close(); return; }
    workspace = opened;
    trust.reset();
    trust.hidden = false;
    trustFields.disabled = false;
    lockButton.disabled = false;
    status.textContent = '';
    rootInput.focus();
  } catch {
    if (expected === generation) lock('Не удалось открыть локальное хранилище архива.');
  }
}

function fingerprint(input) {
  const value = input.value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(value) || /^0+$/.test(value)) throw new TypeError('Введите 64 шестнадцатеричные цифры.');
  return value;
}

function selectedFile(id) {
  const file = byId(id).files.item(0);
  if (!file || file.size === 0 || file.size > maximumOfflineFileBytes) {
    throw new TypeError('Выберите непустой файл размером до 8 МиБ.');
  }
  return file;
}

async function confirmAccount(event) {
  event.preventDefault();
  if (!workspace || trustFields.disabled) return;
  const expected = generation;
  const current = workspace;
  try {
    const root = fingerprint(rootInput);
    const file = selectedFile('ledger');
    trustFields.disabled = true;
    status.textContent = 'Проверка подписей реестра…';
    const ledger = new Uint8Array(await file.arrayBuffer());
    if (expected !== generation) return;
    await current.acceptLedger(root, ledger);
    if (expected !== generation) return;
    confirmedRoot = root;
    trust.reset();
    trust.hidden = true;
    unlock.hidden = false;
    unlockFields.disabled = false;
    status.textContent = 'Root и подписанный реестр подтверждены.';
    byId('kit').focus();
  } catch (error) {
    if (expected !== generation) return;
    status.textContent = error instanceof TypeError ? error.message : 'Реестр не прошёл проверку для этого Root.';
    trustFields.disabled = false;
  }
}

function renderPreview(result) {
  const rows = document.createDocumentFragment();
  for (const entry of result.messages) {
    const row = document.createElement('li');
    const text = document.createElement('p');
    text.dir = 'auto';
    text.textContent = entry.text;
    if (entry.truncated) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      const notice = document.createElement('small');
      summary.dir = 'auto';
      summary.textContent = `${Array.from(entry.text).slice(0, 100).join('')}…`;
      notice.textContent = 'Текст сокращён для предпросмотра.';
      details.append(summary, text, notice);
      row.append(details);
    } else {
      row.append(text);
    }
    rows.append(row);
  }
  const count = `Текстовых записей в проверенной части: ${result.total}. Показано: ${result.messages.length}.`;
  coverage.textContent = result.missing ? `${count} Недостающих или повреждённых объектов: ${result.missing}.` : count;
  messages.replaceChildren(rows);
  preview.hidden = false;
  byId('preview-title').focus();
}

async function readArchive(event) {
  event.preventDefault();
  if (!workspace || !confirmedRoot || unlockFields.disabled) return;
  clearPreview();
  const expected = generation;
  const current = workspace;
  const root = confirmedRoot;
  let secret;
  let kit;
  try {
    const hash = fingerprint(byId('hash'));
    const revisionInput = byId('revision').value.trim();
    if (!/^[1-9]\d{0,3}$/.test(revisionInput) || BigInt(revisionInput) > maximumVaultRevision) {
      throw new TypeError(`Введите ревизию от 1 до ${maximumVaultRevision}.`);
    }
    const trusted = { revision: BigInt(revisionInput), hash };
    const kitFile = selectedFile('kit');
    const vaultFile = selectedFile('vault');
    secret = { password: encoder.encode(passwordInput.value), code: encoder.encode(codeInput.value) };
    credentials = secret;
    if (secret.password.length > 1024 || secret.code.length > 80) throw new TypeError('Пароль или код слишком длинный.');
    unlockFields.disabled = true;
    status.textContent = 'Проверка и расшифровка архива…';
    passwordInput.value = '';
    codeInput.value = '';
    kit = new Uint8Array(await kitFile.arrayBuffer());
    if (expected !== generation) return;
    const result = await current.withArchive(root, kit, secret.password, secret.code,
      (archive) => archive.previewVaultFile(vaultFile, trusted));
    if (expected !== generation) return;
    unlock.reset();
    unlock.hidden = true;
    status.textContent = '';
    renderPreview(result);
  } catch (error) {
    if (expected !== generation) return;
    status.textContent = error instanceof TypeError ? error.message
      : 'Архив не прошёл проверку. Сверьте комплект, пароль, код и контрольную точку.';
  } finally {
    kit?.fill(0);
    eraseCredentials(secret);
    if (credentials === secret) credentials = undefined;
    if (expected === generation) {
      passwordInput.value = '';
      codeInput.value = '';
      unlockFields.disabled = false;
    }
  }
}

trust.addEventListener('submit', confirmAccount);
unlock.addEventListener('submit', readArchive);
unlock.addEventListener('input', clearPreview);
lockButton.addEventListener('click', () => { lock(); restart.focus(); });
restart.addEventListener('click', openWorkspace);
window.addEventListener('pagehide', () => { suspended = true; lock(); });
window.addEventListener('pageshow', (event) => {
  suspended = false;
  if (event.persisted) lock();
  restart.disabled = false;
});
navigator.serviceWorker?.addEventListener('controllerchange', () => { if (!isolatedOrigin()) lock(originError); });
void openWorkspace();
