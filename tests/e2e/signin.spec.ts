import { expect, test } from '@playwright/test';
import { DEMO_ADDRESS, openApp, watchForProblems } from './helpers';

test('сначала выбор и справка, создание аккаунта предлагает серверы и справку', async ({ page }) => {
  const problems = watchForProblems(page);
  await openApp(page);
  await expect(page.getByRole('button', { name: 'Войти', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox')).toHaveCount(0);
  const matrix = page.getByRole('button', { name: 'Что такое Matrix?' });
  await matrix.click();
  const about = page.getByRole('dialog', { name: 'Что такое Matrix' });
  await expect(about.getByRole('heading', { name: 'Здесь никто не главный' })).toBeVisible();
  await about.getByRole('button', { name: 'Закрыть' }).click();
  await expect(about).toBeHidden();

  await page.getByRole('button', { name: 'Создать аккаунт' }).click();
  await expect(page.getByRole('heading', { name: 'Где создать аккаунт?' })).toBeVisible();
  const field = page.getByRole('textbox', { name: 'Адрес сервера' });
  await expect(field).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Далее' })).toBeDisabled();
  await matrix.click();
  await expect(about).toBeVisible();
  await about.getByRole('button', { name: 'Закрыть' }).click();
  await expect(about).toBeHidden();

  await page.getByRole('button', { name: 'Не знаете, какой сервер выбрать?' }).click();
  const servers = page.getByRole('dialog', { name: 'Выбор сервера' });
  // Браузер в тестах — русский, значит, и предупреждение о matrix.org.
  await expect(servers.getByText('Из России может быть недоступен')).toBeVisible();
  await expect(servers.getByRole('link', { name: /Свой сервер/ })).toHaveAttribute('target', '_blank');
  await servers.getByRole('button', { name: /^tchncs\.de/ }).click();
  await expect(servers).toBeHidden();
  // Выбор заполняет поле, но «Далее» — за человеком.
  await expect(field).toHaveValue('tchncs.de');
  await expect(page.getByRole('button', { name: 'Далее' })).toBeEnabled();
  expect(problems).toEqual([]);
});

test('вход без подсказок о выборе сервера, возврат к способам и к адресу', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Где ваш аккаунт?' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Что такое Matrix|Не знаете/ })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Адрес аккаунта' }).fill(DEMO_ADDRESS);
  await page.getByRole('button', { name: 'Далее' }).click();
  await expect(page.getByRole('heading', { name: `Вход на ${DEMO_ADDRESS}` })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Войти', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Создать аккаунт' })).toHaveCount(0);
  const password = page.getByRole('button', { name: 'У меня только логин и пароль' });
  await password.click();
  await expect(page.getByLabel('Пароль')).toBeVisible();
  const back = page.getByRole('button', { name: 'Назад' });
  await back.click();
  await expect(password).toBeVisible();
  await back.click();
  await expect(page.getByRole('textbox', { name: 'Адрес аккаунта' })).toHaveValue(DEMO_ADDRESS);
  await back.click();
  await expect(page.getByRole('button', { name: 'Создать аккаунт' })).toBeVisible();
});

test('без OAuth регистрация сразу открывает форму, закрытый сервер можно заменить', async ({ page }) => {
  await openApp(page);
  const create = page.getByRole('button', { name: 'Создать аккаунт' });
  await create.click();
  const field = page.getByRole('textbox', { name: 'Адрес сервера' });
  await field.fill(DEMO_ADDRESS);
  await page.getByRole('button', { name: 'Далее' }).click();
  await expect(page.getByRole('heading', { name: `Новый аккаунт на ${DEMO_ADDRESS}` })).toBeVisible();
  await page.getByRole('textbox', { name: 'Имя пользователя' }).fill('anna');
  await page.getByLabel('Пароль').fill('test-password');
  await create.click();
  await expect(page.getByRole('alert')).toContainText('регистрация закрыта');
  await expect(field).toHaveValue(DEMO_ADDRESS);
});

test('внизу экрана входа — версия и сборка; не на web.iskra.wtf — пометка nightly и ссылка на стабильную', async ({ page }) => {
  await openApp(page);
  await expect(page.getByText(/^Версия \d{4}\.\d{2}\.\d{2} · сборка \w+$/)).toBeVisible();
  // Стабильная — только на своём адресе; тесты гоняют сборку на localhost, и это ночная.
  await expect(page.getByText('nightly', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Стабильная версия' })).toHaveAttribute('href', 'https://web.iskra.wtf/');
  // Сайт Искры — в любой сборке.
  await expect(page.getByRole('link', { name: 'iskra.wtf' })).toHaveAttribute('href', 'https://iskra.wtf');
});

test('тёмная тема: иконки в списке серверов — цветом текста, а не чёрные', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page);
  await page.getByRole('button', { name: 'Создать аккаунт' }).click();
  await page.getByRole('button', { name: 'Не знаете, какой сервер выбрать?' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('svg path').first()).toBeVisible();
  const fills = await dialog.locator('svg path').evaluateAll((paths) => paths.map((p) => getComputedStyle(p).fill));
  expect(fills.length).toBeGreaterThan(0);
  expect(fills.filter((f) => f === 'rgb(0, 0, 0)')).toEqual([]);
});

for (const creating of [true, false]) {
  test(creating ? 'OAuth открывает сразу регистрацию, отмена сохраняет сервер' : 'вход через OAuth ждёт «Войти» и не просит новый аккаунт', async ({ page }) => {
    const issuer = 'https://example.org';
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    let visits = 0;
    await page.route(issuer + '/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      const send = (json: object) => route.fulfill({ json, headers });
      if (route.request().method() === 'OPTIONS') return send({});
      if (path === '/.well-known/matrix/client') return send({ 'm.homeserver': { base_url: issuer } });
      if (path.endsWith('/versions')) return send({ versions: ['v1.15'] });
      if (path.endsWith('/auth_metadata')) return send({
        issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', revocation_endpoint: issuer + '/revoke',
        registration_endpoint: issuer + '/client', grant_types_supported: ['authorization_code', 'refresh_token'], response_modes_supported: ['fragment', 'query'],
        code_challenge_methods_supported: ['S256'], response_types_supported: ['code'], authorization_response_iss_parameter_supported: true,
        prompt_values_supported: ['create'],
      });
      if (path.endsWith('/login')) return send({ flows: [{ type: 'm.login.sso', oauth_aware_preferred: true }, { type: 'm.login.password' }] });
      if (path === '/client') return send({ client_id: 'test-client' });
      if (path === '/authorize') {
        visits++;
        return route.fulfill({ contentType: 'text/html', body: '<title>Matrix</title>' });
      }
      return route.abort();
    });
    await openApp(page);
    const action = page.getByRole('button', { name: creating ? 'Создать аккаунт' : 'Войти', exact: true });
    const field = page.getByRole('textbox', { name: creating ? 'Адрес сервера' : 'Адрес аккаунта' });
    await action.click();
    await field.fill('example.org');
    await page.getByRole('button', { name: 'Далее' }).click();
    if (!creating) {
      await expect(page.getByRole('heading', { name: 'Вход на example.org' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'У меня только логин и пароль' })).toHaveCount(0);
      expect(visits).toBe(0);
      await action.click();
    }
    await page.waitForURL(issuer + '/authorize?**', { timeout: 8000 });
    const query = new URL(page.url()).searchParams;
    expect(query.get('prompt')).toBe(creating ? 'create' : null);
    const reply = new URLSearchParams({ error: 'access_denied', state: query.get('state')!, iss: issuer });
    await page.goto(query.get('redirect_uri')! + '#' + reply.toString());
    await expect(field).toHaveValue(issuer);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(visits).toBe(1);
  });
}
