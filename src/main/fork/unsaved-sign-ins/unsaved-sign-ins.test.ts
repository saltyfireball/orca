// BAD-2319: a renewed sign-in whose save fails is used from memory and saved later or at quit. Real
// credential files and refreshes, a stand-in token server, and a key store that fails on demand.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { saveUnsavedSignIns } = await import('../../credentials/unsaved-sign-ins')
const { setMainHttpClient } = await import('../../network/http-client')
const { FakeApp, form } = await import('../../bots/tool-oauth/bot-tool-oauth-fake-app.test-support')
const {
  botToolCredentialsPath,
  readBotToolOAuth,
  useBotToolCredentialsRoot: setCredentialsRoot
} = await import('../../bots/tools/bot-tool-credentials')
const { writeBotToolServers } = await import('../../bots/tools/bot-tools-file')
const { botToolCredentialSource } = await import('../../bots/tool-oauth/bot-tool-credential-source')
const { setBotToolOAuthDeps } = await import('../../bots/tool-oauth/bot-tool-oauth')
const { beginBotToolSignIn, createBotToolSignIn } =
  await import('../../bots/tool-oauth/bot-tool-oauth-sign-in')
const { settleBotToolRevocations, signOutBotTool } =
  await import('../../bots/tool-oauth/bot-tool-oauth-revoke')
const { getWorkspaceLoginPath } = await import('../../linear/accounts/linear-credential-paths')
const { clearWorkspaceLogin, readWorkspaceLogin, saveWorkspaceLogin } =
  await import('../../linear/accounts/linear-login-store')
const { resetCredentialCaches } = await import('../../linear/accounts/linear-workspace-registry')
const { loadCredential } = await import('../../linear/accounts/linear-token-store')

/** Saves left to fail, as a full disk or a locked keychain fails them. */
let failures = 0
let printed: unknown[][]

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'unsaved-sign-ins-'))
  failures = 0
  printed = []
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args))
  }
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => {
      if (failures > 0) {
        failures -= 1
        // An error that quotes what it was writing, to prove no log repeats it.
        throw Object.assign(new Error(`cannot seal ${text}`), { code: 'ENOSPC' })
      }
      return Buffer.from(`sealed(${text})`, 'utf8')
    },
    decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/s, '$1'),
    describeProtectionGap: () => null
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  setMainHttpClient(null)
  _resetSecretStoreForTests()
  rmSync(home.dir, { recursive: true, force: true })
})

const printedText = (): string =>
  printed
    .flat()
    .map((arg) => (arg instanceof Error ? `${arg.stack}` : JSON.stringify(arg)))
    .join('\n')

async function withSignedInTool(
  run: (tool: {
    app: InstanceType<typeof FakeApp>
    call: (rejected?: string) => Promise<string | undefined>
    saved: () => string | undefined
    key: { folder: string; credentialId: string }
  }) => Promise<void>
): Promise<void> {
  setCredentialsRoot(join(home.dir, 'tools'))
  setBotToolOAuthDeps({})
  const app = new FakeApp()
  await app.start()
  const key = { folder: join(home.dir, 'bot'), credentialId: 'cred-0001' }
  mkdirSync(key.folder)
  try {
    await createBotToolSignIn(key, app.url)
    await writeBotToolServers(key.folder, [
      { name: 'app', url: app.url, credential: key.credentialId }
    ])
    const attempt = await beginBotToolSignIn(key, {
      redirectUri: 'http://127.0.0.1:43210/callback'
    })
    await attempt.complete({ code: app.approve(attempt.authorizationUrl), iss: app.base })
    const source = botToolCredentialSource()
    await run({
      app,
      key,
      call: async (rejected) => {
        const answer = await source({
          host: 'local',
          ...key,
          ...(rejected ? { rejected } : {}),
          signal: new AbortController().signal
        })
        return answer.kind === 'ready' ? answer.bearer : answer.kind
      },
      saved: () => readBotToolOAuth(key.folder, key.credentialId)?.record.tokens?.refresh_token
    })
  } finally {
    await settleBotToolRevocations()
    app.server.closeAllConnections()
    app.server.close()
    setCredentialsRoot(null)
  }
}

const spentBy = (app: InstanceType<typeof FakeApp>): (string | null)[] =>
  app
    .hitsTo('/token')
    .map((hit) => form(hit.body))
    .filter((body) => body.get('grant_type') === 'refresh_token')
    .map((body) => body.get('refresh_token'))

it('keeps a tool signed in when the renewed tokens cannot be saved, and saves them later', async () => {
  await withSignedInTool(async ({ app, call, saved }) => {
    failures = 1
    expect(await call('access-1')).toBe('access-2')
    expect(saved()).toBe('refresh-1')
    expect(await call()).toBe('access-2')
    await vi.waitFor(() => expect(saved()).toBe('refresh-2'))

    // Still unsaved when the next refresh is due: it spends the renewed token, not the saved one.
    failures = 2
    expect(await call('access-2')).toBe('access-3')
    expect(await call('access-3')).toBe('access-4')
    expect(spentBy(app)).toEqual(['refresh-1', 'refresh-2', 'refresh-3'])
    expect(saved()).toBe('refresh-2')
    expect(await call()).toBe('access-4')
    await vi.waitFor(() => expect(saved()).toBe('refresh-4'))

    failures = 1
    expect(await call('access-4')).toBe('access-5')
    expect(saved()).toBe('refresh-4')
    await saveUnsavedSignIns()
    expect(saved()).toBe('refresh-5')
    expect(printedText()).toContain('ENOSPC')
    expect(printedText()).not.toMatch(/(access|refresh)-\d/)
  })
})

it('ends unsaved tokens with the app when the tool is signed out, and never brings them back', async () => {
  await withSignedInTool(async ({ app, call, key, saved }) => {
    failures = 1
    expect(await call('access-1')).toBe('access-2')
    await signOutBotTool(key)
    await saveUnsavedSignIns()
    await settleBotToolRevocations()
    expect(saved()).toBeUndefined()
    expect(await call()).toBe('sign-in-needed')
    expect([...app.revokedTokens]).toEqual(expect.arrayContaining(['refresh-2', 'access-2']))
    expect(readFileSync(botToolCredentialsPath(key.folder), 'utf8')).not.toContain('refresh-2')
  })
})

const WORKSPACE = 'org-1'

/** Linear's token server: each refresh token works once. */
async function connectLinear(): Promise<() => string> {
  let issued = 1
  setMainHttpClient({
    fetch: async (_url, init) => {
      const spent = new URLSearchParams(String(init?.body)).get('refresh_token')
      if (spent !== `linear-refresh-${issued}`) {
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      }
      issued += 1
      return Response.json({
        access_token: `linear-access-${issued}`,
        refresh_token: `linear-refresh-${issued}`,
        expires_in: 86_400
      })
    },
    proxySession: () => null
  })
  await saveWorkspaceLogin(WORKSPACE, {
    accessToken: 'linear-access-1',
    refreshToken: 'linear-refresh-1',
    // ast-grep-ignore: test-no-wall-clock -- a day ahead of the real clock the store compares with
    expiresAt: Date.now() + 86_400_000,
    clientId: 'client-1'
  })
  return () =>
    /linear-refresh-\d/.exec(readFileSync(getWorkspaceLoginPath(WORKSPACE), 'utf8'))?.[0] ?? ''
}

const renew = async (): Promise<string | null | undefined> => {
  const credential = await loadCredential(WORKSPACE)
  return credential?.reauthorize?.()
}

it('keeps Linear connected when the renewed login cannot be saved, and saves it later', async () => {
  const saved = await connectLinear()
  failures = 1
  // The read that hands out the new token tries the save again.
  expect(await renew()).toBe('Bearer linear-access-2')
  await vi.waitFor(() => expect(saved()).toBe('linear-refresh-2'))

  failures = Infinity
  expect(await renew()).toBe('Bearer linear-access-3')
  expect(await renew()).toBe('Bearer linear-access-4')
  expect(await loadCredential(WORKSPACE)).toMatchObject({ accessToken: 'linear-access-4' })
  expect(saved()).toBe('linear-refresh-2')

  failures = 0
  await saveUnsavedSignIns()
  expect(saved()).toBe('linear-refresh-4')
  resetCredentialCaches()
  expect(await readWorkspaceLogin(WORKSPACE)).toMatchObject({ accessToken: 'linear-access-4' })
  expect(printedText()).toContain('ENOSPC')
  expect(printedText()).not.toMatch(/linear-(access|refresh)-\d/)
})

it('lets a Linear disconnect or a new sign-in end an unsaved login', async () => {
  const saved = await connectLinear()
  failures = Infinity
  expect(await renew()).toBe('Bearer linear-access-2')
  failures = 0
  await clearWorkspaceLogin(WORKSPACE)
  await saveUnsavedSignIns()
  expect(await readWorkspaceLogin(WORKSPACE)).toBeNull()

  await connectLinear()
  failures = Infinity
  expect(await renew()).toBe('Bearer linear-access-2')
  failures = 0
  await saveWorkspaceLogin(WORKSPACE, {
    accessToken: 'linear-access-9',
    refreshToken: 'linear-refresh-9',
    // ast-grep-ignore: test-no-wall-clock -- a day ahead of the real clock the store compares with
    expiresAt: Date.now() + 86_400_000,
    clientId: 'client-1'
  })
  await saveUnsavedSignIns()
  expect(saved()).toBe('linear-refresh-9')
})
