import { createClient, MatrixError } from 'matrix-js-sdk';
import { fetchFor, SignInError, type ServerInfo } from './server';
import { quietLogger } from '../support/logger';

const DUMMY = 'm.login.dummy';
const INVITATION = 'm.login.registration_token';

/** Выбираем только целиком поддерживаемый путь. Условия за пользователя не принимаем. */
function nextStage(data: Record<string, unknown>): string | undefined {
  if (!Array.isArray(data.flows)) return;
  const completed = Array.isArray(data.completed) ? data.completed : [];
  const choices = data.flows
    .map((flow) => (Array.isArray(flow?.stages) ? (flow.stages as unknown[]) : []).filter((stage) => !completed.includes(stage)))
    .filter((steps): steps is string[] => steps.length > 0 && steps.every((stage) => stage === DUMMY || stage === INVITATION));
  return (choices.find((steps) => !steps.includes(INVITATION)) ?? choices[0])?.[0];
}

/**
 * /register может создать аккаунт сразу, поэтому не вызываем его при поиске сервера.
 * Устройство и токены получит обычный вход по паролю с именем, которое вернул сервер.
 */
export async function registerWithPassword(server: ServerInfo, username: string, password: string, code: string): Promise<string> {
  if (server.oauth || !server.password) throw new SignInError('noRegistration');
  const request = fetchFor(server.demo);
  const client = createClient({
    baseUrl: server.baseUrl,
    logger: quietLogger(),
    fetchFn: (input, init) => request(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(30_000) }),
  });
  const attempted = new Set<string>();
  let auth: { type: string; session: string; token?: string } | undefined;
  for (;;) {
    try {
      const result = await client.registerRequest({ username: username.trim(), password, inhibit_login: true, ...(auth ? { auth } : {}) });
      if (typeof result.user_id !== 'string' || !/^@[^:]+:.+$/.test(result.user_id)) throw new SignInError('registrationIncomplete');
      return result.user_id;
    } catch (error) {
      if (!(error instanceof MatrixError)) throw new SignInError('registrationIncomplete');
      if (error.errcode === 'M_USER_IN_USE') throw new SignInError('nameTaken');
      if (attempted.has(INVITATION) && [401, 403].includes(error.httpStatus ?? 0) && error.data.errcode) {
        throw new SignInError('invalidCode');
      }
      switch (error.httpStatus) {
        case 400: throw new SignInError('registrationRejected');
        case 403:
        case 404:
        case 405: throw new SignInError('registrationClosed');
        case 401: break;
        default: throw new SignInError('registrationIncomplete');
      }
      const stage = nextStage(error.data);
      const session = error.data.session;
      if (!stage || typeof session !== 'string' || !session) throw new SignInError('registrationCheck');
      if (attempted.has(stage)) throw new SignInError(stage === INVITATION ? 'invalidCode' : 'registrationIncomplete');
      attempted.add(stage);
      if (stage === INVITATION && !code.trim()) throw new SignInError('codeRequired');
      auth = { type: stage, session, ...(stage === INVITATION ? { token: code.trim() } : {}) };
    }
  }
}
