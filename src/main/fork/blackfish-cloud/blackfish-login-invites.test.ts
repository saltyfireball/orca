// BAD-1957: sharing a bot invites the person to Blackfish Cloud sign-in, through the desktop's real
// wiring against the real login Worker (workerd, cloud/apps/blackfish-login). The owner signs in with
// the app's own connectCurrentOrcaProfile; the runtime's cloud call is the one connector-host-install
// sets (connectorAccountCloudCall); the share list changes through the real bots.teamShares handlers.
// The invited person then gets through GitHub; removing them (or deleting the bot) revokes it and
// signs them out. Only `electron` is stood in, as in blackfish-login-sign-in.test.ts.
import { withFlatParts } from '../flat-runtime.test-fixture'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const realFetch = globalThis.fetch
const DOMAIN = 'blackfish.example'
const route = vi.hoisted(() => ({ worker: '' }))
const routed = (input: string): string =>
  route.worker && input.startsWith('https://login.blackfish.example')
    ? route.worker + input.slice('https://login.blackfish.example'.length)
    : input
vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1.0.0', getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false },
  net: {
    fetch: (input: string, init?: RequestInit) => realFetch(routed(String(input)), init)
  }
}))

import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getOrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { connectCurrentOrcaProfile } from '../../orca-profiles/cloud-auth/profile-cloud-service'
import { connectorAccountCloudCall } from '../../connector-cloud/connector-token-mint'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { BOT_TEAM_SHARES_METHODS } from '../../runtime/rpc/methods/bots/sharing/team-shares'
import { BOT_METHODS } from '../../runtime/rpc/methods/bots'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { seedBot } from '../../automations/bot-automation.test-fixture'
import { FORK_CLOUD_INVITES_METHODS } from '../../runtime/rpc/methods/fork/fork-cloud-invites'
import { withTeamSharingOn } from '../../bots/team-share/team-sharing-switch.test-fixture'
import type { Bot } from '../../../shared/bot-types'
import type { BotInviteCloudCall } from '../../bots/team-share/bot-invite-email'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'

const APP_DIR = resolve(import.meta.dirname, '../../../../cloud/apps/blackfish-login')
const CLOUD_INSTALLED = existsSync(join(APP_DIR, 'node_modules/miniflare'))
if (!CLOUD_INSTALLED && process.env.CI) {
  throw new Error('cloud/ is not installed: run `pnpm --dir cloud install --frozen-lockfile` first')
}

type FakeUser = { id: number; login: string; email?: string; name?: string }
type Worker = {
  url: string
  github: { user: FakeUser | null }
  db: {
    prepare(sql: string): {
      bind(...values: unknown[]): { all<T>(): Promise<{ results: T[] }> }
    }
  }
  close(): Promise<void>
}
type Harness = { startLoginWorker(options?: { allowedUsers?: string }): Promise<Worker> }
type SignIn = {
  signInAs(worker: Worker, user: FakeUser): Promise<{ refreshToken: string }>
  postJson(worker: Worker, path: string, body: unknown): Promise<Response>
}
const load = <T>(file: string): Promise<T> =>
  import(/* @vite-ignore */ pathToFileURL(join(APP_DIR, file)).href) as Promise<T>

const OWNER: FakeUser = { id: 9090, login: 'octo-owner', email: 'owner@example.com' }
const FRIEND: FakeUser = { id: 9191, login: 'share-friend', email: 'friend@example.com' }

let harness: Harness
let signIns: SignIn
let worker: Worker
let userDataPath = ''

withTeamSharingOn()

type InviteRow = { invitee: string; source: string; source_ref: string; revoked_at: number | null }

async function invitesFor(email: string): Promise<InviteRow[]> {
  return (
    await worker.db
      .prepare(
        'SELECT invitee, source, source_ref, revoked_at FROM login_invites WHERE invitee = ?'
      )
      .bind(email)
      .all<InviteRow>()
  ).results
}

/** A runtime with one bot, wired the way the RPC handlers read it. */
function runtimeWith(botCloudAuth: BotInviteCloudCall | null) {
  let bot = { id: 'bot-share-1', name: 'Ada', shares: [] } as unknown as Bot
  const runtime = withFlatParts({
    botCloudAuth,
    botShareDevices: null,
    getConnectorCloud: () => null,
    bots: {
      list: () => [bot],
      update: async (_id: string, edit: (saved: Bot) => Partial<Bot>) => {
        bot = { ...bot, ...edit(bot) }
        return bot
      }
    },
    teammateWorkspaceEnding: { endUnshared: async () => {} },
    listAutomationsForScope: () => ({ automations: [] }),
    updateAutomations: async () => []
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these runtime fields.
  // BAD-1999: the Settings card's calls, which come from this computer's own window.
  const context = {
    runtime,
    caller: { kind: 'desktop' },
    callerScope: { kind: 'desktop' }
  } as unknown as Parameters<(typeof BOT_TEAM_SHARES_METHODS)[number]['handler']>[1]
  return { context, bot: () => bot }
}

const WINDOW: RpcDispatchStreamingOptions = { caller: { kind: 'desktop' } }
const PAIRED_WINDOW: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'desk-1',
  clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
}
const PHONE: RpcDispatchStreamingOptions = { pairedDeviceId: 'phone-1', clientKind: 'mobile' }

/** The real runtime and store with one bot, and the real share and delete methods over the dispatcher. */
function hostWithBot(botCloudAuth: BotInviteCloudCall) {
  testState.dir = userDataPath
  vi.stubEnv('HOME', userDataPath) // the delete's cleanup files
  vi.stubEnv('USERPROFILE', userDataPath)
  const store = createStore()
  const bot = seedBot(store, { id: 'bot-share-1', name: 'Ada' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  runtime.parts.bots.botCloudAuth = botCloudAuth
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      ...BOT_TEAM_SHARES_METHODS,
      ...FORK_CLOUD_INVITES_METHODS,
      ...BOT_METHODS.filter((method) => method.name === 'bots.delete')
    ]
  })
  const call = async (method: string, params: object, from: RpcDispatchStreamingOptions) => {
    const reply = await dispatcher.dispatch({ id: method, authToken: 'tok', method, params }, from)
    if (!reply.ok) {
      throw new Error(reply.error.message)
    }
    return reply.result
  }
  return { call, bot, bots: () => store.getBots() }
}

function handler(name: string) {
  const method = [...BOT_TEAM_SHARES_METHODS, ...FORK_CLOUD_INVITES_METHODS].find(
    (entry) => entry.name === name
  )!
  return method.handler as (params: unknown, context: unknown) => Promise<unknown>
}

describe.skipIf(!CLOUD_INSTALLED)('sharing a bot invites the person to Blackfish Cloud', () => {
  beforeAll(async () => {
    harness = await load<Harness>('test/harness.ts')
    signIns = await load<SignIn>('test/sign-in.ts')
    worker = await harness.startLoginWorker({ allowedUsers: OWNER.login })
    route.worker = worker.url
  }, 60_000)

  afterAll(async () => {
    await worker?.close()
  })

  beforeEach(() => {
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
      realFetch(typeof input === 'string' ? routed(input) : routed(input.toString()), init)
    )
    worker.github.user = OWNER
    installFakeAppEnvironment({ isPackaged: () => false })
    installForkStablyCloudSource(() => ({
      forkCloudProvider: 'blackfish',
      forkCloudDomain: DOMAIN,
      forkStablyCloudEnabled: false
    }))
    for (const name of ['ORCA_CLOUD_API_URL', 'ORCA_CLOUD_AUTH_URL', 'ORCA_CLOUD_CLIENT_ID']) {
      vi.stubEnv(name, '')
    }
    userDataPath = mkdtempSync(join(tmpdir(), 'blackfish-invites-'))
  })

  afterEach(async () => {
    await closeTestStores()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    installForkStablyCloudSource(() => ({}))
    installFakeAppEnvironment()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  async function ownerCloudCall(): Promise<BotInviteCloudCall> {
    const state = getOrcaCloudAuthConfig()
    if (!state.configured) {
      throw new Error(state.setupMessage)
    }
    const browse = async (url: string) => {
      const browser = await load<{
        follow(start: string, stop: (url: URL) => boolean): Promise<unknown>
      }>('test/browser.ts')
      const landing = (await browser.follow(
        routed(url),
        (target) => target.hostname === '127.0.0.1' && target.pathname === '/auth/callback'
      )) as { url: string }
      await realFetch(landing.url).then((response) => response.text())
    }
    const result = await connectCurrentOrcaProfile(userDataPath, browse)
    expect(result.status).toBe('connected')
    // As connector-host-install sets runtime.parts.bots.botCloudAuth.
    return connectorAccountCloudCall(state.config, userDataPath)
  }

  it('adding someone invites them, they sign in, and removing them revokes it and signs them out', async () => {
    const { context, bot } = runtimeWith(await ownerCloudCall())
    await handler('bots.teamShares.add')({ botId: 'bot-share-1', emails: [FRIEND.email] }, context)
    expect(await invitesFor(FRIEND.email!)).toEqual([
      { invitee: FRIEND.email, source: 'bot-share', source_ref: 'bot-share-1', revoked_at: null }
    ])

    const friend = await signIns.signInAs(worker, FRIEND)

    // The Settings list and `orca cloud invite list` read the same invite.
    const listed = (await handler('fork.cloudInvites.list')({}, context)) as {
      invites: { invitee: string; status: string; acceptedLogin: string | null }[]
    }
    expect(listed.invites).toContainEqual(
      expect.objectContaining({
        invitee: FRIEND.email,
        status: 'accepted',
        acceptedLogin: FRIEND.login
      })
    )

    const shareId = bot().shares![0]!.shareId
    await handler('bots.teamShares.remove')({ botId: 'bot-share-1', shareId }, context)
    const [row] = await invitesFor(FRIEND.email!)
    expect(row?.revoked_at).not.toBeNull()
    const refresh = await signIns.postJson(worker, '/v1/desktop/auth/refresh', {
      refreshToken: friend.refreshToken
    })
    expect(refresh.status).toBe(401)
  })

  it('a deleted bot revokes the invites it made; a manual invite of the same person stays', async () => {
    const { call, bot, bots } = hostWithBot(await ownerCloudCall())
    const email = 'kept@example.com'
    await call('bots.teamShares.add', { botId: bot.id, emails: [email] }, WINDOW)
    await call('fork.cloudInvites.add', { invitee: email }, WINDOW)
    expect(await call('bots.delete', { botId: bot.id }, WINDOW)).toEqual({ deleted: true })
    expect(bots()).toEqual([])
    const rows = await invitesFor(email)
    expect(rows.find((entry) => entry.source === 'bot-share')?.revoked_at).not.toBeNull()
    expect(rows.find((entry) => entry.source === 'manual')?.revoked_at).toBeNull()
  })

  // BAD-2073: deleting the bot from a paired window or phone follows the same owner rule.
  it.each([
    ['paired-window', PAIRED_WINDOW],
    ['phone', PHONE]
  ])(
    "a %s's delete removes the bot, revokes no invite and says the owner does it",
    async (name, from) => {
      const ownerCall = await ownerCloudCall()
      let cloudCalls = 0
      const cloudCall: BotInviteCloudCall = (request) => {
        cloudCalls += 1
        return ownerCall(request)
      }
      const { call, bot, bots } = hostWithBot(cloudCall)
      const email = `delete-from-${name}@example.com`
      await call('bots.teamShares.add', { botId: bot.id, emails: [email] }, WINDOW)
      cloudCalls = 0
      expect(await call('bots.delete', { botId: bot.id }, from)).toEqual({
        deleted: true,
        forkInviteNote: expect.stringContaining('were not revoked: the owner revokes them')
      })
      expect(bots()).toEqual([])
      // A revoke nobody waits for would have started its call by now.
      expect(cloudCalls).toBe(0)
      const [invite] = await invitesFor(email)
      expect(invite).toMatchObject({ source_ref: bot.id, revoked_at: null })
      // The owner still finds it in Settings and revokes it there.
      const { invites } = (await call('fork.cloudInvites.list', {}, WINDOW)) as {
        invites: { invitee: string; status: string }[]
      }
      expect(invites).toContainEqual(expect.objectContaining({ invitee: email, status: 'pending' }))
    }
  )

  it('a bot shared with nobody is deleted from a paired window with no line about invites', async () => {
    const { call, bot } = hostWithBot(await ownerCloudCall())
    expect(await call('bots.delete', { botId: bot.id }, PAIRED_WINDOW)).toEqual({ deleted: true })
  })

  // BAD-2049: a share from a paired window or phone admits nobody and signs nobody out.
  it("a paired window's share adds no invite and its removal revokes none; each says the owner does it", async () => {
    const { context, bot } = runtimeWith(await ownerCloudCall())
    const paired = {
      ...(context as object),
      caller: { kind: 'paired-device', deviceId: 'desk-1' },
      callerScope: { kind: 'device', deviceId: 'desk-1' },
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY],
      pairedDeviceId: 'desk-1'
    }
    const email = 'paired-share@example.com'
    const added = (await handler('bots.teamShares.add')(
      { botId: 'bot-share-1', emails: [email] },
      paired
    )) as { added: unknown[]; forkInviteNote?: string }
    expect(added.added).toHaveLength(1)
    expect(added.forkInviteNote).toContain('the owner invites them')
    expect(await invitesFor(email)).toEqual([])

    // The owner's window shares with someone; a paired window's removal leaves their invite live.
    const kept = 'owner-share@example.com'
    await handler('bots.teamShares.add')({ botId: 'bot-share-1', emails: [kept] }, context)
    expect(await invitesFor(kept)).toEqual([
      { invitee: kept, source: 'bot-share', source_ref: 'bot-share-1', revoked_at: null }
    ])
    const shareId = bot().shares!.find((share) => 'email' in share && share.email === kept)!.shareId
    const removed = (await handler('bots.teamShares.remove')(
      { botId: 'bot-share-1', shareId },
      paired
    )) as { forkInviteNote?: string }
    expect(removed.forkInviteNote).toContain('was not revoked')
    expect(bot().shares!.some((share) => share.shareId === shareId)).toBe(false)
    expect((await invitesFor(kept))[0]?.revoked_at).toBeNull()
  })

  // BAD-2048: the owner's Release in Settings (and `orca cloud release-install`) reaches the Worker.
  it('the owner releases an install another account holds, through the real Worker', async () => {
    const { context } = runtimeWith(await ownerCloudCall())
    const machineId = 'install-held-elsewhere-01'
    const someone = (
      await worker.db.prepare('SELECT id FROM accounts LIMIT 1').bind().all<{ id: string }>()
    ).results[0]!.id
    await worker.db
      .prepare(
        "INSERT INTO hosts (kind, host_id, account_id, public_key, first_seen_at, last_seen_at) VALUES ('machine', ?, ?, 'k', 1, 1)"
      )
      .bind(machineId, someone)
      .all()
    const held = async () =>
      (await worker.db.prepare('SELECT host_id FROM hosts WHERE host_id = ?').bind(machineId).all())
        .results
    expect(await held()).toHaveLength(1)
    expect(await handler('fork.cloudInvites.releaseInstall')({ machineId }, context)).toEqual({
      released: true
    })
    expect(await held()).toEqual([])
    expect(await handler('fork.cloudInvites.releaseInstall')({ machineId }, context)).toEqual({
      released: false
    })
  })

  it('with the provider none, a share calls nothing and the Settings list says why', async () => {
    const cloudCall = await ownerCloudCall()
    installForkStablyCloudSource(() => ({ forkCloudProvider: 'none' }))
    const { context } = runtimeWith(cloudCall)
    const email = 'not-called@example.com'
    await handler('bots.teamShares.add')({ botId: 'bot-share-1', emails: [email] }, context)
    expect(await invitesFor(email)).toEqual([])
    await expect(handler('fork.cloudInvites.list')({}, context)).rejects.toThrow(
      'Invites are for Blackfish Cloud'
    )
  })
})
