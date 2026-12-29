// BAD-1987 (FORK.md "Share a bot by GitHub username"): a bot shared with a GitHub username, end to end
// through the desktop's real wiring against both real Workers in workerd (cloud/apps/blackfish-login
// and cloud/apps/blackfish-connector). The owner signs in with the app's own sign-in and shares the bot
// through the real bots.teamShares.add handler with a login only, which makes the login's sign-in
// invite; the real hello builder (connectorBots) lists the GitHub share to the connector. The person
// then gets in through GitHub by that invite, the app mints their connector token (which carries their
// login), the connector lists the bot to them and tells the owner's host, and the host's real
// share_resolved handler rewrites the share as their account. Only `electron` is stood in.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const realFetch = globalThis.fetch
const DOMAIN = 'blackfish.example'
const LOGIN = `https://login.${DOMAIN}`
const route = vi.hoisted(() => ({ worker: '' }))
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
import { connectCurrentOrcaProfile } from '../../orca-profiles/cloud-auth/profile-cloud-service'
import {
  connectorAccount,
  connectorAccountCloudCall,
  desktopConnectorTokenMint
} from '../../connector-cloud/connector-token-mint'
import { connectorBots } from '../../connector-cloud/connector-places'
import { resolveBotShareInvite } from '../../bots/sharing/bot-team-share-deliveries'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { forkSyncBotShareLoginInvites } from '../blackfish-cloud/login-invites'
import { BOT_TEAM_SHARES_METHODS } from '../../runtime/rpc/methods/bots/sharing/team-shares'
import { withTeamSharingOn } from '../../bots/team-share/team-sharing-switch.test-fixture'
import { ShareResolvedDelivery } from '../../../shared/connector-share-contract'
import type { Bot } from '../../../shared/bot-types'
import type { BotInviteCloudCall } from '../../bots/team-share/bot-invite-email'
import {
  startConnectorWorker,
  type LocalWorker
} from '../../../../cloud/apps/blackfish-connector/test/worker-harness'

const LOGIN_DIR = resolve(import.meta.dirname, '../../../../cloud/apps/blackfish-login')
const CLOUD_INSTALLED = existsSync(join(LOGIN_DIR, 'node_modules/miniflare'))
if (!CLOUD_INSTALLED && process.env.CI) {
  throw new Error('cloud/ is not installed: run `pnpm --dir cloud install --frozen-lockfile` first')
}

type FakeUser = { id: number; login: string; email?: string; name?: string }
type LoginWorker = {
  url: string
  github: { user: FakeUser | null }
  db: {
    prepare(sql: string): {
      bind(...values: unknown[]): { all<T>(): Promise<{ results: T[] }> }
    }
  }
  close(): Promise<void>
}
type Harness = {
  startLoginWorker(options?: { allowedUsers?: string; issuer?: string }): Promise<LoginWorker>
}
const load = <T>(file: string): Promise<T> =>
  import(/* @vite-ignore */ pathToFileURL(join(LOGIN_DIR, file)).href) as Promise<T>

const OWNER: FakeUser = { id: 9393, login: 'octo-owner', email: 'owner@example.com' }
// No verified email: only their login names them.
const FRIEND: FakeUser = { id: 9494, login: 'Quinn-Sample' }
const HOST_KEY = Buffer.alloc(32, 7).toString('base64')

/** A host's plain connector calls, as the connector's own tests make them. */
function hostApi(origin: string, token: string) {
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await realFetch(`${origin}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    const text = await response.text()
    return { status: response.status, json: text ? (JSON.parse(text) as unknown) : undefined }
  }
  return { call }
}

const helloBody = (bots: unknown[]) => ({
  v: 1,
  contract: 1,
  hostName: 'test-host',
  platform: 'linux',
  runtime: 'desktop',
  orcaVersion: '1.0.0',
  agents: [],
  projects: [],
  promptKinds: [],
  features: ['trigger', 'bots.shares'],
  sources: ['github'],
  triggers: [],
  triggersTruncated: false,
  hostKey: HOST_KEY,
  bots
})

let login: LoginWorker
let connector: LocalWorker
const profiles: string[] = []

withTeamSharingOn()

function profile(): string {
  const path = mkdtempSync(join(tmpdir(), 'blackfish-share-login-'))
  profiles.push(path)
  return path
}

function authConfig() {
  const state = getOrcaCloudAuthConfig()
  if (!state.configured) {
    throw new Error(state.setupMessage)
  }
  return state.config
}

/** The app's own sign-in as `user`, through GitHub, into a profile of its own. */
async function signIn(user: FakeUser): Promise<string> {
  login.github.user = user
  const userDataPath = profile()
  const browse = async (url: string) => {
    const browser = await load<{
      follow(start: string, stop: (url: URL) => boolean): Promise<{ url: string }>
    }>('test/browser.ts')
    const landing = await browser.follow(
      routed(url),
      (target) => target.hostname === '127.0.0.1' && target.pathname === '/auth/callback'
    )
    await realFetch(landing.url).then((response) => response.text())
  }
  const result = await connectCurrentOrcaProfile(userDataPath, browse)
  expect(result.status).toBe('connected')
  return userDataPath
}

/** A runtime with one bot, wired the way the RPC handlers and the hello builder read it. */
function runtimeWith(botCloudAuth: BotInviteCloudCall) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers and connectorBots read only these fields.
  let bot = {
    id: 'bot-login-1',
    name: 'Ada',
    agent: 'claude',
    folder: 'ada',
    paused: false,
    members: [],
    shares: []
  } as unknown as Bot
  const runtime = {
    parts: {
      bots: {
        botCloudAuth,
        getConnectorCloud: () => null,
        records: {
          list: () => [bot],
          update: async (_id: string, edit: (saved: Bot) => Partial<Bot>) => {
            bot = { ...bot, ...edit(bot) }
            return bot
          }
        }
      },
      host: { botShareDevices: null }
    }
  }
  // BAD-2049: the owner's own window, the only kind of caller whose share syncs its sign-in invite.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the add handler reads only these runtime fields.
  const context = {
    runtime,
    caller: { kind: 'desktop' },
    callerScope: { kind: 'desktop' }
  } as unknown as Parameters<(typeof BOT_TEAM_SHARES_METHODS)[number]['handler']>[1]
  return { runtime, context, bot: () => bot }
}

describe.skipIf(!CLOUD_INSTALLED)('sharing a bot with a GitHub username on Blackfish Cloud', () => {
  beforeAll(async () => {
    const harness = await load<Harness>('test/harness.ts')
    login = await harness.startLoginWorker({ allowedUsers: OWNER.login, issuer: LOGIN })
    route.worker = login.url
    const jwks = await (await realFetch(`${login.url}/.well-known/jwks.json`)).text()
    connector = await startConnectorWorker({ LOGIN_ISSUER: LOGIN, LOGIN_JWKS: jwks })
  }, 120_000)

  afterAll(async () => {
    await connector?.stop()
    await login?.close()
  })

  beforeEach(() => {
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
      realFetch(typeof input === 'string' ? routed(input) : routed(input.toString()), init)
    )
    installFakeAppEnvironment({ isPackaged: () => false })
    installForkStablyCloudSource(() => ({
      forkCloudProvider: 'blackfish',
      forkCloudDomain: DOMAIN,
      forkStablyCloudEnabled: false
    }))
    for (const name of ['ORCA_CLOUD_API_URL', 'ORCA_CLOUD_AUTH_URL', 'ORCA_CLOUD_CLIENT_ID']) {
      vi.stubEnv(name, '')
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    installForkStablyCloudSource(() => ({}))
    installFakeAppEnvironment()
    for (const path of profiles.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  it('the login gets in by its invite, claims the share and the owner host makes it their account', async () => {
    const ownerPath = await signIn(OWNER)
    const { runtime, context, bot } = runtimeWith(
      connectorAccountCloudCall(authConfig(), ownerPath)
    )
    const handler = BOT_TEAM_SHARES_METHODS.find((entry) => entry.name === 'bots.teamShares.add')!
      .handler as (params: unknown, context: unknown) => Promise<unknown>
    await handler({ botId: 'bot-login-1', emails: [], githubLogins: ['quinn-sample'] }, context)
    const [share] = bot().shares ?? []
    expect(share).toMatchObject({ kind: 'github', githubLogin: 'quinn-sample' })
    const invites = await login.db
      .prepare('SELECT invitee_kind, invitee, source_ref FROM login_invites WHERE invitee = ?')
      .bind('quinn-sample')
      .all<{ invitee_kind: string; invitee: string; source_ref: string }>()
    expect(invites.results).toEqual([
      { invitee_kind: 'login', invitee: 'quinn-sample', source_ref: 'bot-login-1' }
    ])

    // The owner's host says hello with the bot as the app lists it.
    const [listed] = connectorBots({ getBots: () => [bot()] } as never)
    expect(listed?.sharedWith).toEqual([{ shareId: share!.shareId, githubLogin: 'quinn-sample' }])
    await connector.admin('POST', '/admin/accounts', { id: 'acct_owner_host' })
    const made = await connector.admin('POST', '/admin/hosts', {
      accountId: 'acct_owner_host',
      name: 'desk'
    })
    const owner = hostApi(connector.origin, (made.json as { key: string }).key)
    const hello = await owner.call('PUT', '/v1/connector/hello', helloBody([listed]))
    expect(hello.status).toBe(200)
    const { helloRev } = hello.json as { helloRev: number }

    // The person signs in through GitHub (admitted by the login invite) and the app mints their token.
    const friendPath = await signIn(FRIEND)
    const account = connectorAccount(friendPath)
    const minted = await desktopConnectorTokenMint(authConfig(), friendPath, account!)()
    expect(minted.ok).toBe(true)
    if (!minted.ok) {
      return
    }
    const friend = hostApi(connector.origin, minted.value.connectorToken)
    const mine = await friend.call('GET', '/v1/shares/mine')
    expect((mine.json as { shares: { shareId: string; botName: string }[] }).shares).toEqual([
      expect.objectContaining({ shareId: share!.shareId, botName: 'Ada' })
    ])

    // The owner's host hears who it is, and its handler rewrites the share as their account.
    let delivery: unknown
    for (let attempt = 0; attempt < 10 && !delivery; attempt++) {
      const polled = await owner.call('POST', '/v1/connector/poll', { v: 1, helloRev })
      const deliveries = (polled.json as { deliveries?: { kind: string }[] }).deliveries ?? []
      delivery = deliveries.find((entry) => entry.kind === 'share_resolved')
    }
    const resolved = ShareResolvedDelivery.parse(delivery)
    expect(resolved).toMatchObject({
      shareId: share!.shareId,
      accountId: account,
      githubLogin: 'quinn-sample',
      email: '9494+quinn-sample@users.noreply.github.com'
    })
    expect(await resolveBotShareInvite(runtime.parts.bots.records, resolved)).toBe(true)
    expect(bot().shares).toEqual([
      expect.objectContaining({
        kind: 'account',
        shareId: share!.shareId,
        accountId: account,
        githubLogin: 'quinn-sample'
      })
    ])
    // The owner's next share change keeps the login invite they signed in by, so they stay in.
    await forkSyncBotShareLoginInvites(runtime, 'bot-login-1')
    const after = await login.db
      .prepare('SELECT revoked_at FROM login_invites WHERE invitee = ?')
      .bind('quinn-sample')
      .all<{ revoked_at: number | null }>()
    expect(after.results).toEqual([{ revoked_at: null }])
  }, 120_000)

  it('with the provider Orca, a login is refused and nothing is shared', async () => {
    const ownerPath = await signIn(OWNER)
    const { context, bot } = runtimeWith(connectorAccountCloudCall(authConfig(), ownerPath))
    installForkStablyCloudSource(() => ({ forkCloudProvider: 'orca' }))
    const handler = BOT_TEAM_SHARES_METHODS.find((entry) => entry.name === 'bots.teamShares.add')!
      .handler as (params: unknown, context: unknown) => Promise<unknown>
    await expect(
      handler({ botId: 'bot-login-1', emails: [], githubLogins: ['quinn-sample'] }, context)
    ).rejects.toThrow('needs Blackfish Cloud')
    expect(bot().shares).toEqual([])
  }, 60_000)
})
