// BAD-1888: the desktop's real sign-in code against the real Blackfish login Worker running locally
// (workerd through Miniflare, cloud/apps/blackfish-login). connectCurrentOrcaProfile opens the
// "browser", which walks the authorize link through a stand-in GitHub back to the app's loopback
// listener; the app exchanges the code, then asks for relay and connector tokens with its own
// clients, refreshes, and signs out. Server sign-in runs through the host's own request, poll and
// code exchange. Only `electron` is stood in (its net.fetch is the real fetch).
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const realFetch = globalThis.fetch
vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1.0.0' },
  net: { fetch: (input: string, init?: RequestInit) => realFetch(input, init) }
}))

import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getOrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { refreshOrcaCloudSession } from '../../orca-profiles/cloud-auth/profile-cloud-client'
import { signInCurrentOrcaProfileWithCode } from '../../orca-profiles/cloud-auth/profile-cloud-code-sign-in'
import {
  connectCurrentOrcaProfile,
  signOutCurrentOrcaProfile
} from '../../orca-profiles/cloud-auth/profile-cloud-service'
import { readCloudSession } from '../../orca-profiles/cloud-session/profile-cloud-session-owner'
import { probeOrcaServerSignIn } from '../../orca-profiles/orca-cloud-server-sign-in-probe'
import { awaitServerSignInApproval } from '../../orca-profiles/orca-server-sign-in-approval'
import { startServerSignInRequest } from '../../orca-profiles/orca-cloud-server-sign-in-requests'
import { createOrcaCloudPkceSecrets } from '../../orca-profiles/cloud-auth/profile-cloud-pkce'
import {
  connectorAccount,
  desktopConnectorTokenMint
} from '../../connector-cloud/connector-token-mint'
import { exchangeRelayAuthorization } from '../../runtime/mobile-cloud-relay/director/relay-http-client'
import { loadOrCreateE2EEKeypair } from '../../runtime/rpc/server/pairing/e2ee-keypair'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'

const APP_DIR = resolve(import.meta.dirname, '../../../../cloud/apps/blackfish-login')
// The Worker's test kit lives in the cloud workspace and needs its install (pnpm --dir cloud install).
const CLOUD_INSTALLED = existsSync(join(APP_DIR, 'node_modules/miniflare'))
if (!CLOUD_INSTALLED && process.env.CI) {
  throw new Error('cloud/ is not installed: run `pnpm --dir cloud install --frozen-lockfile` first')
}

type FakeUser = { id: number; login: string; email?: string; name?: string }
type Worker = {
  url: string
  github: { user: FakeUser | null }
  close(): Promise<void>
}
type Harness = {
  startLoginWorker(options?: { allowedUsers?: string }): Promise<Worker>
  verifyToken(url: string, token: string, audience: string): Promise<Record<string, unknown>>
}
type Browser = {
  follow(
    start: string,
    isLoopback: (url: URL) => boolean
  ): Promise<{ url: string; response: Response }>
  formFields(html: string): Record<string, string>
}

// Loaded by path at run time, so the desktop's typecheck never needs the cloud workspace installed.
const load = <T>(file: string): Promise<T> =>
  import(/* @vite-ignore */ pathToFileURL(join(APP_DIR, file)).href) as Promise<T>

const OWNER: FakeUser = {
  id: 8080,
  login: 'octo-owner',
  name: 'Octo Owner',
  email: 'owner@example.com'
}

let harness: Harness
let browser: Browser
let worker: Worker
let userDataPath = ''

const isAppCallback = (url: URL): boolean =>
  url.hostname === '127.0.0.1' && url.pathname === '/auth/callback'

/** A browser that walks the link to the app's loopback listener and reads the page it answers. */
function openBrowser(pages: Promise<string>[]) {
  return async (url: string): Promise<void> => {
    pages.push(
      browser.follow(url, isAppCallback).then(async ({ url: landing }) => {
        const response = await realFetch(landing)
        return response.text()
      })
    )
  }
}

describe.skipIf(!CLOUD_INSTALLED)('the desktop signs in to the Blackfish login Worker', () => {
  beforeAll(async () => {
    harness = await load<Harness>('test/harness.ts')
    browser = await load<Browser>('test/browser.ts')
    worker = await harness.startLoginWorker({ allowedUsers: OWNER.login })
  }, 60_000)

  afterAll(async () => {
    await worker?.close()
  })

  beforeEach(() => {
    worker.github.user = OWNER
    installFakeAppEnvironment({ isPackaged: () => false })
    installForkStablyCloudSource(() => ({ forkStablyCloudEnabled: true }))
    vi.stubEnv('ORCA_CLOUD_API_URL', worker.url)
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'orca-desktop')
    vi.stubEnv('ORCA_RELAY_URL', '')
    userDataPath = mkdtempSync(join(tmpdir(), 'blackfish-login-'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    installForkStablyCloudSource(() => ({}))
    installFakeAppEnvironment()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  function config() {
    const state = getOrcaCloudAuthConfig()
    if (!state.configured) {
      throw new Error(state.setupMessage)
    }
    return state.config
  }

  async function signIn() {
    const pages: Promise<string>[] = []
    const result = await connectCurrentOrcaProfile(userDataPath, openBrowser(pages))
    expect(result.status).toBe('connected')
    expect(await Promise.all(pages)).toHaveLength(1)
    if (result.status !== 'connected') {
      throw new Error('not connected')
    }
    const session = readCloudSession(result.activeProfileId, userDataPath)
    if (session.status !== 'found') {
      throw new Error(`no session: ${session.status}`)
    }
    return { result, session: session.session }
  }

  it('connects through GitHub and gets relay and connector tokens for the account', async () => {
    const authConfig = config()
    expect(new URL(authConfig.authorizeEndpoint).origin).toBe(worker.url)
    const { result, session } = await signIn()
    expect(result.auth.cloud?.email).toBe(OWNER.email)
    expect(session.identity?.userId).toBe(result.auth.cloud?.userId)
    const account = connectorAccount(userDataPath)
    expect(account).toMatch(/^acct_/)

    const keypair = loadOrCreateE2EEKeypair(userDataPath)
    const relay = await exchangeRelayAuthorization({
      endpoint: authConfig.relayTokenEndpoint,
      accessToken: session.accessToken,
      keypair
    })
    const relayClaims = await harness.verifyToken(worker.url, relay.relayToken, 'orca-relay')
    expect(relayClaims).toMatchObject({ sub: account, purpose: 'host-control', github_id: '8080' })

    const connector = await desktopConnectorTokenMint(authConfig, userDataPath, account!)()
    expect(connector.ok).toBe(true)
    if (!connector.ok) {
      return
    }
    const connectorClaims = await harness.verifyToken(
      worker.url,
      connector.value.connectorToken,
      'orca-connector'
    )
    expect(connectorClaims).toMatchObject({ sub: account, purpose: 'connector' })
  })

  it('refreshes with rotation, and signing out ends the sign-in at the Worker', async () => {
    const authConfig = config()
    const { session } = await signIn()
    const refreshed = await refreshOrcaCloudSession(authConfig, session)
    expect(refreshed.refreshToken).not.toBe(session.refreshToken)
    expect(refreshed.cloud.userId).toBe(connectorAccount(userDataPath))

    const current = readCloudSession(
      (await signOutCurrentOrcaProfile(userDataPath)).activeProfileId,
      userDataPath
    )
    expect(current.status).not.toBe('found')
    const after = await realFetch(authConfig.refreshEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: refreshed.refreshToken })
    })
    expect(after.status).toBe(401)
  })

  it('a GitHub user not on the allow-list does not get in', async () => {
    worker.github.user = { id: 1, login: 'stranger', email: 'stranger@example.com' }
    const pages: Promise<string>[] = []
    const opened = openBrowser(pages)
    // The Worker shows its own page; the person goes back with its link, which says denied.
    const result = await connectCurrentOrcaProfile(userDataPath, async (url) => {
      await opened(url)
      const { response } = await browser.follow(url, isAppCallback)
      const back = /href="([^"]+)"/.exec(await response.text())?.[1]?.replaceAll('&amp;', '&')
      if (back) {
        await realFetch(back).then((answer) => answer.text())
      }
    })
    expect(result.status).toBe('cancelled')
    expect(readCloudSession(result.auth.activeProfileId ?? '', userDataPath).status).not.toBe(
      'found'
    )
  })

  it('a server signs in through approve-in-browser with its own request, poll and exchange', async () => {
    const authConfig = config()
    expect(await probeOrcaServerSignIn(authConfig, 'orca-server')).toBe(true)
    const pkce = createOrcaCloudPkceSecrets()
    const request = await startServerSignInRequest(
      authConfig,
      {
        clientId: 'orca-server',
        codeChallenge: pkce.codeChallenge,
        codeChallengeMethod: 'S256',
        state: pkce.state,
        nonce: pkce.nonce,
        scope: authConfig.scope,
        machineLabel: 'test-server',
        machinePlatform: 'linux',
        localProfileId: 'default'
      },
      AbortSignal.timeout(30_000)
    )
    // The person opens the printed link elsewhere, signs in with GitHub and approves.
    const approval = (async () => {
      const { response } = await browser.follow(
        `${worker.url}/server-sign-in/start?code=${request.userCode}`,
        () => false
      )
      const form = new URLSearchParams({
        ...browser.formFields(await response.text()),
        decision: 'approve'
      })
      await realFetch(`${worker.url}/server-sign-in/decide`, { method: 'POST', body: form })
    })()
    const reply = await awaitServerSignInApproval({
      config: authConfig,
      request: { ...request, intervalSeconds: 1 },
      signal: AbortSignal.timeout(30_000),
      isSuperseded: () => false
    })
    await approval
    const result = await signInCurrentOrcaProfileWithCode(userDataPath, authConfig, {
      code: reply.code,
      codeVerifier: pkce.codeVerifier,
      nonce: pkce.nonce,
      redirectUri: reply.redirectUri,
      state: pkce.state
    })
    expect(result.status).toBe('connected')
    expect(connectorAccount(userDataPath)).toMatch(/^acct_/)
  })
})
