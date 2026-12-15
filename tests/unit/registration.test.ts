import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerWithPassword } from '../../src/core/auth/registration';
import type { ServerInfo } from '../../src/core/auth/server';

const server: ServerInfo = { baseUrl: 'https://example.org', demo: false, sso: false, password: true, canRegister: false };
const dummy = 'm.login.dummy';
const invite = 'm.login.registration_token';
const challenge = (stages: string[], completed: string[] = []) =>
  Response.json({ session: 'one', flows: [{ stages }], completed }, { status: 401 });
const created = () => Response.json({ user_id: '@anna:example.org' });
const register = (code = '') => registerWithPassword(server, 'anna', 'test-password', code);

function respond(...replies: Response[]) {
  const request = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
    const reply = replies.shift();
    if (!reply) throw new Error('Лишний запрос');
    return reply;
  });
  vi.stubGlobal('fetch', request);
  return request;
}

describe('регистрация на сервере без OAuth', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('передаёт приглашение по запросу, проходит dummy и возвращает назначенный ID без выдачи токена', async () => {
    const request = respond(challenge([invite, dummy]), challenge([invite, dummy], [invite]), created());
    await expect(register(' code ')).resolves.toBe('@anna:example.org');
    const bodies = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    const form = { username: 'anna', password: 'test-password', inhibit_login: true };
    expect(bodies).toEqual([
      form,
      { ...form, auth: { type: invite, session: 'one', token: 'code' } },
      { ...form, auth: { type: dummy, session: 'one' } },
    ]);
    expect(request.mock.calls[0]?.[1]?.redirect).toBe('error');
  });

  it('не делает лишнего запроса без кода и не принимает чужие условия', async () => {
    const request = respond(challenge([invite]), challenge([dummy, 'm.login.terms']));
    await expect(register()).rejects.toMatchObject({ problem: 'codeRequired' });
    await expect(register()).rejects.toMatchObject({ problem: 'registrationCheck' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('сервер повторил тот же шаг, повторно код не отправляем', async () => {
    const request = respond(challenge([invite]), challenge([invite]));
    await expect(register('incorrect')).rejects.toMatchObject({ problem: 'invalidCode' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('различает закрытую регистрацию и занятое имя', async () => {
    respond(Response.json({ errcode: 'M_FORBIDDEN' }, { status: 403 }), Response.json({ errcode: 'M_USER_IN_USE' }, { status: 400 }));
    await expect(register()).rejects.toMatchObject({ problem: 'registrationClosed' });
    await expect(register()).rejects.toMatchObject({ problem: 'nameTaken' });
  });
});
