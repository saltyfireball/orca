// BAD-2218: removing a teammate disconnects the Telegram and Lark links they made. The real store,
// runtime, share and connector calls, with the real hosts on their real credential files; Telegram is
// the stand-in server. A link left connected keeps answering someone who no longer has access.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1.0.0', getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

import type { Bot } from '#shared/bot-types'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { forkMadeLinks } from '#shared/fork/bot-link-maker'
import { seedBot } from '../../automations/bot-automation.test-fixture'
import { withTeamSharingOn } from '../../bots/team-share/team-sharing-switch.test-fixture'
import { LarkCredentialStore } from '../../lark/lark-credential-store'
import { LarkHostService } from '../../lark/lark-host-service'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { BOT_TELEGRAM_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-telegram'
import { BOT_TEAM_SHARES_METHODS } from '../../runtime/rpc/methods/bots/sharing/team-shares'
import { FakeTelegramServer } from '../../telegram/__tests__/fake-telegram-server'
import { TelegramCredentialStore } from '../../telegram/telegram-credential-store'
import { TelegramHostService } from '../../telegram/telegram-host-service'
import { forkStampLinkMaker, forkStartRemovedLinkSweep } from './removed-teammate-links'

const token = (id: string) => [id, `TEST_ONLY_made_up_${'z'.repeat(20)}`].join(':')
const MATE: BotShare = {
  kind: 'account',
  shareId: 'share-mate',
  accountId: 'acct-mate',
  name: 'Robin',
  email: 'robin@example.com',
  addedAt: 1
}
const THEIRS = { accountId: MATE.accountId }

withTeamSharingOn()

let dir = ''
let telegramServer: FakeTelegramServer
let telegram: TelegramHostService
let lark: LarkHostService
let runtime: OrcaRuntimeService
let stopSweep: () => void = () => {}
let bot: () => Bot
let call: (method: string, params: object) => Promise<unknown>

/** A partial fake: only the fields the code under test reads. */
function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'blackfish-links-'))
  testState.dir = dir
  vi.stubEnv('HOME', dir)
  vi.stubEnv('USERPROFILE', dir)
  telegramServer = new FakeTelegramServer()
  await telegramServer.start()
  const store = createStore()
  const seeded = seedBot(store, {
    id: 'bot-ada',
    name: 'Ada',
    shares: [MATE],
    telegramBots: [
      { telegramBotId: '700010001', botUsername: 'robins_bot', ownerName: 'Robin', madeBy: THEIRS },
      { telegramBotId: '700010002', botUsername: 'older_bot', ownerName: 'Someone' }
    ],
    larkApps: [
      { appId: 'cli_theirs', region: 'lark', madeBy: THEIRS },
      { appId: 'cli_owners', region: 'lark', madeBy: 'owner' }
    ]
  })
  bot = () => store.getBots().find((entry) => entry.id === seeded.id)!
  runtime = new OrcaRuntimeService(fake(store))
  const shared = { userDataPath: dir, getBots: () => store.getBots(), host: () => fake<never>({}) }
  telegram = new TelegramHostService({
    ...shared,
    seam: () => null,
    credentialStore: new TelegramCredentialStore(join(dir, 'telegram.enc')),
    isEnabled: () => true,
    apiBaseUrl: telegramServer.baseUrl
  })
  await telegram.start()
  for (const id of ['700010001', '700010002', '700010003']) {
    telegramServer.registerBot(token(id), {
      id: Number(id),
      is_bot: true,
      first_name: `Bot ${id}`,
      username: `bot_${id}`,
      can_join_groups: true,
      can_read_all_group_messages: true
    })
  }
  for (const id of ['700010001', '700010002']) {
    await telegram.attachBot({
      telegramBotId: id,
      botToken: token(id),
      botUsername: `bot_${id}`,
      botId: seeded.id,
      ownerUserId: '5001',
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
  }
  lark = new LarkHostService({
    ...shared,
    seam: () => null,
    credentialStore: new LarkCredentialStore(join(dir, 'lark.enc')),
    isEnabled: () => true
  })
  for (const appId of ['cli_theirs', 'cli_owners']) {
    await lark.credentialStore.saveApp({
      appId,
      appSecret: 'TEST_ONLY_made_up_secret',
      region: 'lark',
      botId: seeded.id
    })
  }
  Reflect.set(runtime.parts.bots, 'telegramHost', telegram)
  Reflect.set(runtime.parts.bots, 'telegramHostLifecycle', {
    endpointOverride: telegramServer.baseUrl
  })
  Reflect.set(runtime.parts.bots, 'larkHost', lark)
  stopSweep = forkStartRemovedLinkSweep(runtime, { startMs: 60_000, retryMs: 20, lastRetryMs: 50 })
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...BOT_TEAM_SHARES_METHODS, ...BOT_TELEGRAM_METHODS]
  })
  call = async (method, params) => {
    const reply = await dispatcher.dispatch(
      { id: method, authToken: 'tok', method, params },
      { caller: { kind: 'desktop' } }
    )
    if (!reply.ok) {
      throw new Error(reply.error.message)
    }
    return reply.result
  }
})

afterEach(async () => {
  stopSweep()
  telegram.stop()
  lark.stop()
  await telegram.poller.stopAll()
  await telegram.stateStore.flush().catch(() => undefined)
  await lark.stateStore.flush()
  await telegramServer.close()
  await closeTestStores()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const removeMate = () => call('bots.teamShares.remove', { botId: 'bot-ada', shareId: MATE.shareId })
const links = () => forkMadeLinks(bot()).map((link) => link.id)
const keys = async () => [
  ...(await new TelegramCredentialStore(join(dir, 'telegram.enc')).listBots()).map(
    (entry) => entry.telegramBotId
  ),
  ...(await new LarkCredentialStore(join(dir, 'lark.enc')).listApps()).map((entry) => entry.appId)
]

it("ends the links the removed teammate made, and leaves the owner's and an unknown maker's", async () => {
  const connected = await call('bots.telegram.connectToken', {
    botId: 'bot-ada',
    token: token('700010003')
  })
  expect(connected).toMatchObject({ ok: true })
  expect(bot().telegramBots?.find((link) => link.telegramBotId === '700010003')?.madeBy).toBe(
    'owner'
  )

  await removeMate()

  expect(links()).toEqual(['700010002', '700010003', 'cli_owners'])
  expect((await keys()).sort()).toEqual(['700010002', '700010003', 'cli_owners'])
  expect(telegram.getCredential('700010001')).toBeNull()
})

it('says when a link would not end, and tries again until it does', async () => {
  const deleteBot = vi
    .spyOn(telegram.credentialStore, 'deleteBot')
    .mockRejectedValueOnce(new Error('credentials file locked'))
  const answer = await removeMate()
  expect(answer).toMatchObject({ forkInviteNote: expect.stringContaining('Telegram @robins_bot') })
  await vi.waitFor(() => expect(links()).toEqual(['700010002', 'cli_owners']), { timeout: 5000 })
  expect(deleteBot.mock.calls.length).toBeGreaterThan(1)
  expect((await keys()).sort()).toEqual(['700010002', 'cli_owners'])
})

it("keeps a link's maker through an edit that rebuilds it, and takes the caller's for a new owner", async () => {
  const mate = fake<Parameters<typeof forkStampLinkMaker>[0]>({
    callerScope: { kind: 'bot-share', botId: 'bot-ada', accountId: 'acct-other' }
  })
  const rebuilt = (ownerTelegramUserId?: string) => (saved: Bot) => ({
    telegramBots: (saved.telegramBots ?? []).map(({ telegramBotId, botUsername }) => ({
      telegramBotId,
      botUsername,
      ...(telegramBotId === '700010001' && ownerTelegramUserId ? { ownerTelegramUserId } : {})
    }))
  })
  const makers = () => bot().telegramBots?.map((link) => link.madeBy)
  await runtime.parts.bots.records.update('bot-ada', forkStampLinkMaker(mate, rebuilt()))
  expect(makers()).toEqual([THEIRS, undefined])
  await runtime.parts.bots.records.update('bot-ada', forkStampLinkMaker(mate, rebuilt('6001')))
  expect(makers()).toEqual([{ accountId: 'acct-other' }, undefined])
})
