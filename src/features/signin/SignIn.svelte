<script lang="ts">
  import { build, channel, otherChannelUrl, version, website } from '../app/channel';
  import { asset } from '../../design/asset';
  import PrimaryButton from '../../design/PrimaryButton.svelte';
  import PlainButton from '../../design/PlainButton.svelte';
  import QuietButton from '../../design/QuietButton.svelte';
  import TextField from '../../design/TextField.svelte';
  import ProblemPanel from '../../design/ProblemPanel.svelte';
  import { discoverServer, SignInError, type ServerInfo, type SignInProblem, type SignInRetry } from '../../core/auth/server';
  import { signInWithPassword, startOAuth, startSso } from '../../core/auth/signIn';
  import { registerWithPassword } from '../../core/auth/registration';
  import { app, type Resume } from '../../core/session/app.svelte.ts';
  import { t, type TextKey } from '../../i18n/index.svelte.ts';
  import Icon from '../../design/Icon.svelte';
  import { languageChoices } from '../app/languages';
  import { preferences, type LanguageChoice } from '../app/preferences.svelte.ts';
  import AboutMatrix from './AboutMatrix.svelte';
  import ServerPicker from './ServerPicker.svelte';

  interface Props {
    problem?: SignInProblem;
    retry?: SignInRetry | undefined;
    /** Что на самом деле сломалось — мелким текстом под сообщением. */
    detail?: string;
    ended?: boolean;
    /** Сервер попросил войти снова — этим человеком и с этим устройством. */
    resume?: Resume | undefined;
  }
  let { problem: initialProblem, detail: initialDetail, ended = false, resume, retry }: Props = $props();

  // При возврате кнопкой браузера или по отмене восстанавливаем только адрес и выбор.
  function returned(): SignInRetry | undefined {
    const saved = history.state?.signInReturn;
    if (!saved) return;
    const rest = { ...history.state };
    delete rest.signInReturn;
    history.replaceState(rest, '');
    if (typeof saved.address === 'string' && typeof saved.creating === 'boolean') return saved;
  }
  // svelte-ignore state_referenced_locally
  const previous = retry ?? returned();
  // svelte-ignore state_referenced_locally
  let intent = $state<'signIn' | 'createAccount' | null>(resume ? 'signIn' : previous ? (previous.creating ? 'createAccount' : 'signIn') : null);
  const creating = $derived(intent === 'createAccount');
  // svelte-ignore state_referenced_locally
  let address = $state(resume?.homeserverUrl ?? previous?.address ?? '');
  // svelte-ignore state_referenced_locally
  let username = $state(resume ? resume.userId.replace(/^@/, '').replace(/:.*$/, '') : '');
  let password = $state('');
  let needsCode = $state(false);
  let code = $state('');
  let server = $state<ServerInfo | null>(null);
  let usingPassword = $state(false);
  let busy = $state(false);
  let leaving = false;
  let pickingServer = $state(false);
  let readingAboutMatrix = $state(false);
  // Пропы — только начальное значение: дальше экран ведёт их сам.
  // svelte-ignore state_referenced_locally
  let problem = $state<Props['problem']>(initialProblem);
  // svelte-ignore state_referenced_locally
  let detail = $state<string | undefined>(initialDetail);
  // svelte-ignore state_referenced_locally
  let showEnded = $state(ended);

  const problemKey = (p: SignInProblem): TextKey => `signIn.problem.${p}`;
  const redirectWay = $derived(!!server && (!!server.oauth || server.sso));
  const serverName = $derived(address.trim().replace(/^@[^:]+:/, '').replace(/^https?:\/\//i, '').replace(/\/+$/, ''));
  const resumeDevice = $derived(resume && server?.baseUrl === resume.homeserverUrl ? resume.deviceId : undefined);

  function clearProblem() {
    problem = undefined;
    detail = undefined;
  }

  function clearCredentials() {
    username = '';
    password = '';
    needsCode = false;
    code = '';
  }

  async function run(task: () => Promise<void>) {
    if (busy) return;
    busy = true;
    clearProblem();
    showEnded = false;
    try {
      await task();
    } catch (error) {
      problem = error instanceof SignInError ? error.problem : 'unreachable';
      detail = error instanceof SignInError ? error.detail : undefined;
      if (problem === 'codeRequired' || problem === 'invalidCode') needsCode = true;
      if (problem === 'registrationCheck' || problem === 'registrationClosed') {
        server = null;
        usingPassword = false;
        clearCredentials();
      }
    } finally {
      if (!leaving) busy = false;
    }
  }

  async function findServer(event?: SubmitEvent) {
    event?.preventDefault();
    if (!address.trim() || !intent) return;
    await run(async () => {
      if (creating && address.trim().startsWith('@')) throw new SignInError('notFound');
      const found = await discoverServer(address, import.meta.env.DEV);
      if (creating) {
        if (found.oauth && found.canRegister) return toBrowser(found, true);
        if (found.oauth || !found.password) throw new SignInError('noRegistration');
      }
      if (found.username) username = found.username;
      server = found;
      usingPassword = creating || (!found.oauth && !found.sso);
    });
  }

  async function toBrowser(found: ServerInfo, create: boolean) {
    const url = found.oauth ? await startOAuth(found, { create }) : startSso(found, resumeDevice);
    history.replaceState({ ...history.state, signInReturn: { address: found.baseUrl, creating: create } }, '');
    window.location.assign(url);
    leaving = true;
  }

  function pageShown(event: PageTransitionEvent) {
    // Кеш переходов возвращает и состояние кнопки перед уходом.
    if (!event.persisted || !leaving) return;
    leaving = false;
    busy = false;
    returned();
  }

  function submitCredentials(event: SubmitEvent) {
    event.preventDefault();
    const found = server;
    if (!found?.password || !username.trim() || !password || (needsCode && !code.trim())) return;
    void run(async () => {
      const registering = creating;
      try {
        if (registering) {
          username = await registerWithPassword(found, username, password, code);
          intent = 'signIn';
          needsCode = false;
        }
        const account = await signInWithPassword(found, username, password, registering ? undefined : resumeDevice)
          .catch((error: unknown) => {
            if (registering) throw new SignInError('accountCreated');
            throw error;
          });
        await app.signIn(account);
      } finally {
        password = '';
        code = '';
      }
    });
  }

  // Повторный вход в известный аккаунт пропускает выбор и адрес.
  // svelte-ignore state_referenced_locally
  if (resume) void findServer();

  function back() {
    if (busy) return;
    clearProblem();
    clearCredentials();
    if (server && usingPassword && !creating && redirectWay) {
      username = server.username ?? '';
    } else if (server) {
      server = null;
    } else {
      intent = null;
    }
    usingPassword = false;
  }
</script>

<svelte:window onpageshow={pageShown} />

{#snippet aboutMatrixButton()}
  <button type="button" class="small-link" disabled={busy} onclick={() => (readingAboutMatrix = true)}>{t('signIn.whatIsMatrix')}</button>
{/snippet}

<main class="sign-in">
  <!-- Язык — до всего остального: человеку, которому браузер подсунул чужой, иначе не прочесть
       и того, где его поменять. Тот же выбор, что в настройках «Внешнего вида». -->
  <label class="language">
    <Icon name="language" />
    <select
      aria-label={t('settings.language')}
      value={preferences.language}
      onchange={(event) => (preferences.language = event.currentTarget.value as LanguageChoice)}
    >
      {#each languageChoices as language (language.value)}
        <option value={language.value}>{t(language.label)}</option>
      {/each}
    </select>
    <Icon name="down" />
  </label>
  <div class="content">
    {#if !intent}
      <header>
        <img src={asset('icons/icon.svg')} alt="" width="56" height="56" />
        <h1>{t('signIn.title')}</h1>
        <p class="secondary">{t('signIn.tagline')}</p>
      </header>
    {/if}
    {#if resume && intent === 'signIn'}
      <ProblemPanel title={t('session.ended.title')} message={t('session.signInAgain.message', { user: resume.userId })} />
    {:else if showEnded}
      <ProblemPanel title={t('session.ended.title')} message={t('session.ended.message')} />
    {/if}
    {#if intent}
      <div class="back"><QuietButton disabled={busy} onclick={back}>{t('signIn.back')}</QuietButton></div>
    {/if}
    {#if !intent}
      <div class="step">
        {#if problem}<ProblemPanel message={t(problemKey(problem))} {detail} />{/if}
        <PrimaryButton wide onclick={() => { clearProblem(); intent = 'signIn'; }}>{t('signIn.signIn')}</PrimaryButton>
        <PlainButton onclick={() => { clearProblem(); intent = 'createAccount'; }}>{t('signIn.createAccount')}</PlainButton>
        {@render aboutMatrixButton()}
      </div>
    {:else if !server}
      <form class="step" onsubmit={findServer}>
        <h1>{t(creating ? 'signIn.whereToRegister' : 'signIn.whereIsAccount')}</h1>
        <p class="secondary">{t(creating ? 'signIn.registrationHelp' : 'signIn.addressHelp')}</p>
        <TextField
          bind:value={address}
          label={t(creating ? 'signIn.serverAddress' : 'signIn.addressLabel')}
          placeholder={t('signIn.addressPlaceholder')}
          inputmode={creating ? 'url' : 'email'}
          autocomplete="url"
          autofocus
          disabled={busy}
          invalid={!!problem}
          oninput={clearProblem}
        />
        {#if problem}<ProblemPanel message={t(problemKey(problem))} {detail} />{/if}
        <PrimaryButton type="submit" wide {busy} disabled={!address.trim()}>{t('signIn.next')}</PrimaryButton>
        {#if creating}
          <PlainButton disabled={busy} onclick={() => (pickingServer = true)}>{t('signIn.chooseServer')}</PlainButton>
          {@render aboutMatrixButton()}
        {/if}
      </form>
    {:else if usingPassword}
      <form class="step" onsubmit={submitCredentials}>
        <h1>{t(creating ? 'signIn.registerOn' : 'signIn.signInTo', { name: serverName })}</h1>
        {#if !creating}<p class="secondary">{t('signIn.passwordHelp')}</p>{/if}
        <TextField bind:value={username} label={t('signIn.username')} showLabel autocomplete="username" autofocus disabled={busy} />
        <TextField
          bind:value={password}
          label={t('signIn.password')}
          showLabel
          type="password"
          autocomplete={creating ? 'new-password' : 'current-password'}
          disabled={busy}
          invalid={problem === 'badCredentials'}
        />
        {#if needsCode}
          <TextField bind:value={code} label={t('signIn.registrationCode')} type="password" showLabel autocomplete="one-time-code" disabled={busy} />
        {/if}
        {#if problem}<ProblemPanel message={t(problemKey(problem))} {detail} />{/if}
        <PrimaryButton type="submit" wide {busy} disabled={!username.trim() || !password || (needsCode && !code.trim())}>
          {t(creating ? 'signIn.createAccount' : 'signIn.signIn')}
        </PrimaryButton>
      </form>
    {:else}
      {@const found = server}
      <div class="step">
        <h1>{t('signIn.signInTo', { name: serverName })}</h1>
        <p class="secondary">{t('signIn.browserHelp')}</p>
        {#if problem}<ProblemPanel message={t(problemKey(problem))} {detail} />{/if}
        <PrimaryButton wide {busy} onclick={() => void run(() => toBrowser(found, false))}>{t('signIn.signIn')}</PrimaryButton>
        {#if found.password}
          <PlainButton disabled={busy} onclick={() => { clearProblem(); usingPassword = true; }}>{t('signIn.usePasswordInstead')}</PlainButton>
        {/if}
      </div>
    {/if}
  </div>
  <!-- Какая это сборка, ссылка на другую (с ночной на стабильную, со стабильной на ночную)
       и сайт Искры — в любой. -->
  <footer class="build">
    {#if channel === 'nightly'}<span class="badge">{t('signIn.nightlyBadgeWeb')}</span>{/if}
    <span>{t('signIn.versionWeb', { version, build })}</span>
    <a href={otherChannelUrl}>{channel === 'nightly' ? t('signIn.openStableWeb') : t('signIn.openNightlyWeb')}</a>
    <a href={website.href} target="_blank" rel="noopener noreferrer">{website.label}</a>
  </footer>
</main>

<ServerPicker
  open={pickingServer}
  onpick={(picked) => {
    clearProblem();
    address = picked;
    pickingServer = false;
  }}
  onclose={() => (pickingServer = false)}
/>
<AboutMatrix open={readingAboutMatrix} onclose={() => (readingAboutMatrix = false)} />

<style>
  .sign-in {
    display: flex;
    flex-direction: column;
    gap: var(--space-generous);
    width: 100%;
    max-width: var(--size-sign-in-column);
    min-height: 100%;
    margin-inline: auto;
    padding: var(--space-generous);
    padding-block-start: max(var(--space-generous), env(safe-area-inset-top));
  }
  /* Блок входа — посередине высоты: свободное место делится поровну над ним и под ним, подвал
     остаётся внизу. */
  .content {
    display: flex;
    flex-direction: column;
    gap: var(--space-generous);
    margin-block: auto;
    animation: entrance var(--timing-entrance) var(--ease-entrance) both;
  }
  @keyframes entrance {
    from {
      opacity: 0;
      filter: blur(var(--blur-entrance));
      transform: scale(var(--scale-entrance));
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .content {
      animation: none;
    }
  }
  .language {
    position: relative;
    display: inline-flex;
    align-items: center;
    align-self: center;
    gap: var(--space-tight);
    color: var(--color-text-secondary);
    font-size: var(--font-size-caption);
  }
  .language :global(svg) {
    flex: none;
    width: var(--size-icon);
    height: var(--size-icon);
  }
  /* Стрелка — поверх края списка, нажатие проходит сквозь неё. */
  .language :global(svg:last-child) {
    margin-inline-start: calc(-1 * var(--size-icon) - var(--space-tight));
    pointer-events: none;
  }
  .language select {
    appearance: none;
    /* Ширина — по выбранному, а не по самому длинному варианту: стрелка стоит вплотную к слову. */
    field-sizing: content;
    min-height: var(--tap-target);
    padding-block: 0;
    padding-inline: var(--space-tight) var(--size-icon);
    border: none;
    border-radius: var(--radius-control);
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  header {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-normal);
    padding-block-start: var(--space-generous);
    text-align: center;
  }
  header img {
    width: var(--size-sign-in-mark);
    height: var(--size-sign-in-mark);
  }
  h1 {
    margin: 0;
    font-size: var(--font-size-large-title);
    text-wrap: balance;
    overflow-wrap: anywhere;
  }
  .step {
    display: flex;
    flex-direction: column;
    gap: var(--space-normal);
  }
  .back {
    margin-inline-start: calc(-1 * var(--space-close));
  }
  .secondary {
    margin: 0;
    color: var(--color-text-secondary);
  }
  .small-link {
    padding: var(--space-tight);
    border: none;
    background: transparent;
    font: inherit;
    font-size: var(--font-size-caption);
    cursor: pointer;
  }
  .small-link {
    align-self: center;
    margin-block-start: var(--space-close);
    color: var(--color-text-secondary);
  }
  .small-link:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .build {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: var(--space-tight) var(--space-close);
    color: var(--color-text-secondary);
    font-size: var(--font-size-caption);
    text-align: center;
  }
  .build a {
    color: var(--accent);
  }
  .badge {
    padding: 0 var(--space-close);
    border-radius: var(--radius-circle);
    background: var(--color-warning);
    color: var(--color-on-danger);
    font-weight: 600;
  }
</style>
