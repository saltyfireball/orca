// BAD-1888: the desktop's real sign-in code against the real Blackfish login Worker running locally
// (workerd through Miniflare, cloud/apps/blackfish-login). connectCurrentOrcaProfile opens the
// "browser", which walks the authorize link through a stand-in GitHub back to the app's loopback
// listener; the app exchanges the code, then asks for relay and connector tokens with its own
// clients, refreshes, and signs out. Server sign-in runs through the host's own request, poll and
// code exchange. The provider is Blackfish with the domain blackfish.example and upstream's switch
// off; nothing sets an address by environment. Only `electron` is stood in: its net.fetch is the real
// fetch, with https://login.blackfish.example routed to the local Worker (as DNS would).
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const realFetch = globalThis.fetch
const DOMAIN = 'blackfish.example'
const LOGIN = `https://login.${DOMAIN}`
const route = vi.hoisted(() => ({ worker: '' }))
/** What DNS would do: the Blackfish login host answers from the Worker running here. */
const routed = (input: string): string =>
  route.worker && input.startsWith('https://login.blackfish.example')
    ? route.worker + input.slice('https://login.blackfish.example'.length)
    : input
vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1.0.0' },
  net: {
    fetch: (input: string, init?: RequestInit) => realFetch(routed(String(input)), init)
  }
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
import { readRelayAuthContext } from '../../runtime/mobile-cloud-relay/authentication/relay-auth-context'
import { loadOrCreateE2EEKeypair } from '../../runtime/rpc/server/pairing/e2ee-keypair'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import { OrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in'
import { teamSharingForcedForRigs, teamSharingOn } from '../../bots/team-share/team-sharing-switch'
import { initializeTeamCapabilities } from '../../orca-profiles/cloud-auth/initialize-team-capabilities'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import {
  isOrcaAccountApprovalPrompt,
  isOrcaCloudSignInPage,
  type OrcaAccountSignInStatus
} from '../../../shared/orca-account-server-sign-in'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'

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
  startLoginWorker(options?: { allowedUsers?: string; issuer?: string }): Promise<Worker>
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
      browser.follow(routed(url), isAppCallback).then(async ({ url: landing }) => {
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
    route.worker = worker.url
  }, 60_000)

  beforeEach(() => {
    // Headless hosts reach the network through Node's fetch, not electron's net.
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
      realFetch(typeof input === 'string' ? routed(input) : routed(input.toString()), init)
    )
  })

  afterAll(async () => {
    await worker?.close()
  })

  beforeEach(() => {
    worker.github.user = OWNER
    installFakeAppEnvironment({ isPackaged: () => false })
    installForkStablyCloudSource(() => ({
      forkCloudProvider: 'blackfish',
      forkCloudDomain: DOMAIN,
      forkStablyCloudEnabled: false
    }))
    for (const name of [
      'ORCA_CLOUD_API_URL',
      'ORCA_CLOUD_AUTH_URL',
      'ORCA_CLOUD_CLIENT_ID',
      'ORCA_RELAY_URL'
    ]) {
      vi.stubEnv(name, '')
    }
    userDataPath = mkdtempSync(join(tmpdir(), 'blackfish-login-'))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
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
    const tabs = await Promise.all(pages)
    expect(tabs).toHaveLength(1)
    // BAD-1944: the tab the browser lands on names the provider, not Orca.
    expect(tabs[0]).toContain('Signed in to Blackfish')
    expect(tabs[0]).not.toContain('Signed in to Orca')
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
    expect(new URL(authConfig.authorizeEndpoint).origin).toBe(LOGIN)
    expect(authConfig.relayTokenEndpoint).toBe(`${LOGIN}/v1/desktop/auth/relay-token`)
    expect(authConfig.clientId).toBe('orca-desktop')
    const { result, session } = await signIn()
    expect(result.auth.cloud?.email).toBe(OWNER.email)
    expect(session.identity?.userId).toBe(result.auth.cloud?.userId)
    const account = connectorAccount(userDataPath)
    expect(account).toMatch(/^acct_/)

    // BAD-1930: the relay's own reading of the session counts Blackfish Relay as included, so
    // pairing is not refused as "isn't included with this account".
    const relayContext = await readRelayAuthContext(authConfig, userDataPath)
    expect(relayContext?.relayEntitled).toBe(true)
    expect(relayContext?.identity.userId).toBe(account)

    const keypair = loadOrCreateE2EEKeypair(userDataPath)
    const relay = await exchangeRelayAuthorization({
      endpoint: authConfig.relayTokenEndpoint,
      accessToken: session.accessToken,
      keypair
    })
    const relayClaims = await harness.verifyToken(worker.url, relay.relayToken, 'orca-relay')
    expect(relayClaims).toMatchObject({
      sub: account,
      purpose: 'host-control',
      github_id: '8080'
    })

    // BAD-1961: the Worker gives a connector token only to a request signed with the install's
    // connector host key. The session advertises connector.hostKey, so the app signs from the first
    // request: one call, no refusal on the way.
    expect(session.capabilities.flags['connector.hostKey']).toBe(true)
    const asked: {
      body: { machineId?: string; hostKey?: { publicKey?: string } }
      status: number
    }[] = []
    const counted: typeof globalThis.fetch = async (input, init) => {
      const response = await realFetch(routed(String(input)), init)
      if (String(input).endsWith('/v1/desktop/auth/connector-token')) {
        asked.push({ body: JSON.parse(String(init?.body)), status: response.status })
      }
      return response
    }
    const connector = await desktopConnectorTokenMint(authConfig, userDataPath, account!, counted)()
    expect(connector.ok).toBe(true)
    if (!connector.ok) {
      return
    }
    expect(asked.map((entry) => entry.status)).toEqual([200])
    expect(asked[0]?.body.hostKey?.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(existsSync(join(userDataPath, 'connector-host-key.json'))).toBe(true)
    // A request naming this install's id with no proof gets nothing and claims nothing.
    const machineId = asked[0]!.body.machineId!
    const bare = await realFetch(`${worker.url}/v1/desktop/auth/connector-token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify({ machineId })
    })
    expect(await bare.json()).toEqual({ error: 'host_proof_required' })
    // The next mint signs again with the same key and still goes through.
    const again = await desktopConnectorTokenMint(authConfig, userDataPath, account!, counted)()
    expect(again.ok).toBe(true)
    const connectorClaims = await harness.verifyToken(
      worker.url,
      connector.value.connectorToken,
      'orca-connector'
    )
    expect(connectorClaims).toMatchObject({
      sub: account,
      purpose: 'connector'
    })
  })

  it('refreshes with rotation, and signing out ends the sign-in at the Worker', async () => {
    const authConfig = config()
    // As the app's startup does, so the session's flags reach the main-process switches.
    await initializeTeamCapabilities(userDataPath, ensureActiveOrcaProfile(userDataPath).profile)
    expect(teamSharingOn()).toBe(false)
    const { session } = await signIn()
    const refreshed = await refreshOrcaCloudSession(authConfig, session)
    expect(refreshed.refreshToken).not.toBe(session.refreshToken)
    expect(refreshed.cloud.userId).toBe(connectorAccount(userDataPath))
    expect(refreshed.capabilities.flags['relay.use']).toBe(true)
    // BAD-1957: Share with teammates shows for a Blackfish account, from the session's own flag.
    expect(refreshed.capabilities.flags['bots.teamSharing']).toBe(true)
    expect(teamSharingForcedForRigs()).toBe(false)
    expect(teamSharingOn()).toBe(true)

    const signedOut = await signOutCurrentOrcaProfile(userDataPath)
    if (signedOut.status !== 'signed-out') {
      throw new Error(signedOut.status)
    }
    const current = readCloudSession(signedOut.activeProfileId, userDataPath)
    expect(current.status).not.toBe('found')
    const after = await realFetch(routed(authConfig.refreshEndpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: refreshed.refreshToken })
    })
    expect(after.status).toBe(401)
  })

  it('a GitHub user not on the allow-list does not get in', async () => {
    worker.github.user = {
      id: 1,
      login: 'stranger',
      email: 'stranger@example.com'
    }
    const pages: Promise<string>[] = []
    const opened = openBrowser(pages)
    // The Worker shows its own page; the person goes back with its link, which says denied.
    const result = await connectCurrentOrcaProfile(userDataPath, async (url) => {
      await opened(url)
      const { response } = await browser.follow(routed(url), isAppCallback)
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
        `${new URL(request.verificationUrl).origin}/server-sign-in/start?code=${request.userCode}`,
        () => false
      )
      const form = new URLSearchParams({
        ...browser.formFields(await response.text()),
        decision: 'approve'
      })
      await realFetch(`${worker.url}/server-sign-in/decide`, {
        method: 'POST',
        body: form
      })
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

  // BAD-1895: the phone's "Sign in to publish". The computer's own sign-in service starts the
  // approve-in-browser flow; the phone checks the link with its own build's sites (the module
  // use-host-orca-sign-in reads) and opens it; the person signs in with GitHub and approves.
  describe('a phone approving a server sign-in', () => {
    let deployed: Worker
    beforeAll(async () => {
      // As deployed: the Worker names https://login.<domain> in the links it hands out.
      deployed = await harness.startLoginWorker({ allowedUsers: OWNER.login, issuer: LOGIN })
    }, 60_000)
    afterAll(async () => {
      await deployed?.close()
    })
    beforeEach(() => {
      route.worker = deployed.url
      deployed.github.user = OWNER
      setSecretStore({
        isEncryptionAvailable: () => true,
        encryptString: (value) => Buffer.from(`sealed:${value}`),
        decryptString: (cipher) => cipher.toString().slice('sealed:'.length),
        describeProtectionGap: () => null,
        describeSealing: () => ({ kind: 'os-keychain' })
      })
    })
    afterEach(() => {
      route.worker = worker.url
    })

    /** The phone's build: the Blackfish domain, as EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN gives it. */
    async function phoneSites() {
      vi.resetModules()
      vi.stubEnv('EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN', DOMAIN)
      const phone = await import('../../../../mobile/src/bots/sharing/host-sign-in-sites')
      return phone.HOST_SIGN_IN_SITES
    }

    /** The phone's browser on the approval link: GitHub, then Approve. Every hop goes through DNS. */
    async function approveInBrowser(link: string): Promise<string> {
      const page = await (await realFetch(routed(link))).text()
      const start = new URL(/action="([^"]+)"/.exec(page)![1]!, link)
      start.search = new URLSearchParams(browser.formFields(page)).toString()
      let url = start.toString()
      let response = await realFetch(routed(url), { redirect: 'manual' })
      while (response.status === 302) {
        url = new URL(response.headers.get('location')!, url).toString()
        response = await realFetch(routed(url), { redirect: 'manual' })
      }
      const form = new URLSearchParams({
        ...browser.formFields(await response.text()),
        decision: 'approve'
      })
      const decided = await realFetch(routed(`${LOGIN}/server-sign-in/decide`), {
        method: 'POST',
        body: form
      })
      return decided.text()
    }

    it('opens only the Blackfish login page the computer sends, and the computer signs in', async () => {
      const sites = await phoneSites()
      const account = new OrcaAccountService({
        openBrowser: async () => {
          throw new Error('no browser on this computer')
        },
        userDataPath: () => userDataPath
      })
      const server = new OrcaServerSignIn({ account })
      try {
        let flow: OrcaAccountSignInStatus = server.startSignIn('phone-1', 'sign-in', {
          approveInBrowser: true
        })
        while (flow.phase !== 'failed' && !isOrcaAccountApprovalPrompt(flow.prompt)) {
          flow = await server.waitSignIn('phone-1', flow.flowId, flow.revision)
        }
        expect(flow.error).toBeUndefined()
        const prompt = flow.prompt
        if (!isOrcaAccountApprovalPrompt(prompt)) {
          throw new Error('expected an approval link')
        }
        expect(new URL(prompt.verificationUrl).origin).toBe(LOGIN)
        // The phone's check: Blackfish's page passes, and only with the domain from its build.
        expect(isOrcaCloudSignInPage(prompt.verificationUrl, null, sites)).toBe(true)
        expect(isOrcaCloudSignInPage(prompt.verificationUrl)).toBe(false)
        expect(
          isOrcaCloudSignInPage('https://login.other.example/server-sign-in', null, sites)
        ).toBe(false)

        expect(await approveInBrowser(prompt.verificationUrl)).toContain('Server approved')
        while (flow.phase !== 'signedIn' && flow.phase !== 'failed') {
          flow = await server.waitSignIn('phone-1', flow.flowId, flow.revision)
        }
        expect(flow.error).toBeUndefined()
        expect(flow.phase).toBe('signedIn')
        expect(account.getAuthStatus().state).toBe('connected')
        // BAD-1944: the server says which cloud it is signed in to, for the computer that drives it.
        expect(server.status()).toMatchObject({ state: 'signed-in', cloudProvider: 'blackfish' })
        expect(connectorAccount(userDataPath)).toMatch(/^acct_/)
      } finally {
        server.dispose()
      }
    })

    // BAD-1949: Share on a server's bot runs this same flow from the computer. The approval page
    // shows the code the computer shows beside Sign in, and says to look there, not only at a
    // terminal the server may not have.
    it('the approval page shows the code the computer shows, and names the app as where to look', async () => {
      const account = new OrcaAccountService({
        openBrowser: async () => {
          throw new Error('no browser on this server')
        },
        userDataPath: () => userDataPath
      })
      const server = new OrcaServerSignIn({ account })
      try {
        let flow: OrcaAccountSignInStatus = server.startSignIn('desktop-1', 'sign-in', {
          approveInBrowser: true
        })
        while (flow.phase !== 'failed' && !isOrcaAccountApprovalPrompt(flow.prompt)) {
          flow = await server.waitSignIn('desktop-1', flow.flowId, flow.revision)
        }
        const prompt = flow.prompt
        if (!isOrcaAccountApprovalPrompt(prompt)) {
          throw new Error(`expected an approval link: ${flow.error ?? flow.phase}`)
        }
        const page = await (await realFetch(routed(prompt.verificationUrl))).text()
        expect(page).toContain(`<code>${prompt.userCode}</code>`)
        expect(page).toContain('in the Blackfish app on your computer, where you clicked Sign in')
        expect(page).not.toContain('its terminal shows the same code')

        expect(await approveInBrowser(prompt.verificationUrl)).toContain('Server approved')
        while (flow.phase !== 'signedIn' && flow.phase !== 'failed') {
          flow = await server.waitSignIn('desktop-1', flow.flowId, flow.revision)
        }
        expect(flow.phase).toBe('signedIn')
        expect(server.status()).toMatchObject({ state: 'signed-in', cloudProvider: 'blackfish' })
      } finally {
        server.dispose()
      }
    })
  })

  it('with no Blackfish domain, or the provider none, sign-in is not configured and calls nothing', async () => {
    const fetchSpy = vi.fn(realFetch)
    vi.stubGlobal('fetch', fetchSpy)
    for (const settings of [
      { forkCloudProvider: 'blackfish' },
      { forkCloudProvider: 'none', forkStablyCloudEnabled: true }
    ]) {
      installForkStablyCloudSource(() => settings)
      const openBrowserSpy = vi.fn(async () => {})
      const result = await connectCurrentOrcaProfile(userDataPath, openBrowserSpy)
      expect(result.status).toBe('unconfigured')
      expect(openBrowserSpy).not.toHaveBeenCalled()
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
