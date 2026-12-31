// BAD-2116 (FORK.md "A chat is named only from its own process"): a look-around run, a teammate's chat
// and a bot's own chat keep their limits on the bot calls whatever chat the call names, or when it
// names none; the owner's window, a phone and a person's shell go as before. Through the registered
// bot methods and the real dispatcher, on a real agent-session host that holds both chats.
import { describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => paths.userData, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))
const added = vi.hoisted((): string[] => [])
vi.mock('../../bots/tools/bot-tools-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  addBotTool: async (_home: unknown, server: { name: string }) => void added.push(server.name)
}))

import type { BotShare } from '../../../shared/bots/sharing/bot-team-shares'
import { FORK_BOT_CALLS_BY_PROCESS } from './bot-calls-asking-chat'
import { FINCH, WREN } from './session-caller-writes.test-fixture'
import {
  AGENT,
  CLI,
  inPane,
  IN_TERMINAL,
  openPane,
  OTHER_CHAT,
  personsPane,
  processes,
  registerCallerRig,
  requestFrom,
  send,
  SHELL,
  type Two,
  twoBots,
  under
} from './session-caller-rig.test-fixture'

registerCallerRig(paths)

const botId = 'bot-finch'
const NO_ID = { ORCA_AGENT_SESSION_ID: undefined }
const ADD = { botId, config: { name: 'pears', command: 'pears-mcp', args: [], env: [] } }
const tool = { botId, name: 'pears' }

/** Finch's calls that a look-around run may not make. */
const REFUSED_TO_A_LOOK: Record<string, object> = {
  'bots.tools.add': ADD,
  'bots.tools.update': { ...tool, version: 'a'.repeat(64), config: ADD.config },
  'bots.tools.remove': tool,
  'bots.tools.connect': tool,
  'bots.tools.finishSignIn': { ...tool, address: 'http://127.0.0.1:9/?code=1' },
  'bots.chats.close': { bot: 'Finch', chatIds: [FINCH] },
  'bots.chats.open': { bot: 'Finch', chatId: FINCH },
  'bots.lookAround.set': { botId, on: true, every: 'every-4h', weekdaysOnly: false, focus: '' },
  'bots.googleSetup.read': { botId },
  'bots.googleSetup.write': { botId, change: { action: 'done' } },
  'bots.composio.setup': { botId },
  'bots.composio.events': { botId, hookId: 'hook-1', trigger: 'PEAR_ADDED' },
  'bots.composio.connect': { botId, app: 'pears' },
  'bots.composio.cancelConnect': { botId, app: 'pears' },
  'bots.composio.disconnect': { botId, accountId: 'acct' },
  'bots.composio.add': { botId },
  'bots.composio.remove': { botId }
}

/** Wren's chat is a look-around run in Finch's home. */
async function lookRun(): Promise<Two> {
  added.length = 0
  const two = await twoBots({}, { oneHome: true })
  vi.spyOn(two.runtime.parts.bots.lookAround, 'botOfLook').mockImplementation((id) =>
    id === WREN ? botId : null
  )
  return two
}

const call = (method: string, params: object, env: Record<string, string | undefined> = NO_ID) =>
  requestFrom(WREN, WREN, method, { ...params }, env)

describe('a look-around run', () => {
  it.each(Object.entries(REFUSED_TO_A_LOOK))('cannot call %s', async (method, params) => {
    const two = await lookRun()
    const readOnly = { ok: false, why: expect.stringContaining('can only read') }
    under(AGENT[WREN]!)
    expect(await send(two, call(method, params))).toMatchObject(readOnly)
    // Detached, it still holds the token of its start.
    processes({ [CLI]: SHELL, [SHELL]: 1 })
    expect(await send(two, call(method, params))).toMatchObject(readOnly)
    if (FORK_BOT_CALLS_BY_PROCESS[method] === 'chat') {
      under(AGENT[WREN]!)
      expect(await send(two, call(method, { ...params, callerSessionId: WREN }))).toMatchObject(
        readOnly
      )
      for (const callerSessionId of [FINCH, 'no-such-chat']) {
        expect(await send(two, call(method, { ...params, callerSessionId }))).toMatchObject({
          code: OTHER_CHAT
        })
      }
    }
    expect(added).toEqual([])
  })

  it('cannot call them through an Orca terminal it opened', async () => {
    const two = await lookRun()
    under(AGENT[WREN]!)
    expect(await openPane(two)).toEqual({ ok: true })
    inPane()
    const env = { ...IN_TERMINAL, ...NO_ID }
    expect(await send(two, call('bots.tools.add', ADD, env))).toMatchObject({
      why: expect.stringContaining('can only read')
    })
  })
})

describe('callers that go as before', () => {
  it('an ordinary chat of the bot, by its id or without it, and its own bot when none is named', async () => {
    const two = await twoBots({}, { oneHome: true })
    added.length = 0
    under(AGENT[WREN]!)
    const { botId: _bot, ...unnamed } = ADD
    for (const params of [ADD, { ...ADD, callerSessionId: WREN }, unnamed]) {
      expect(await send(two, call('bots.tools.add', params))).toEqual({ ok: true })
    }
    expect(added).toEqual(['pears', 'pears', 'pears'])
  })

  it("a person's shell in an Orca terminal and outside it, and a host that reads no peer", async () => {
    const two = await lookRun()
    const env = { ...IN_TERMINAL, ...NO_ID }
    personsPane()
    inPane()
    expect(await send(two, call('bots.tools.add', ADD, env))).toEqual({ ok: true })
    processes({ [CLI]: SHELL, [SHELL]: 1 }, { [SHELL]: '-bash' })
    expect(await send(two, call('bots.tools.add', ADD, env))).toEqual({ ok: true })
    expect(await send(two, call('bots.tools.add', ADD, env), async () => null)).toEqual({
      ok: true
    })
    expect(added).toHaveLength(3)
  })

  it.each([
    ['the window', { caller: { kind: 'desktop' as const } }],
    [
      'a phone',
      {
        caller: { kind: 'paired-device' as const, deviceId: 'd1' },
        clientKind: 'mobile' as const,
        pairedDeviceId: 'd1'
      }
    ]
  ])('%s, whose process is never read', async (_who, transport) => {
    const two = await lookRun()
    const forkSocketPeerPid = vi.fn(async () => CLI)
    const { orchestrationCompatibilityEvidence: _none, ...request } = call('bots.tools.add', ADD)
    const reply = await two.dispatcher.dispatch(request, { ...transport, forkSocketPeerPid })
    expect(reply).toMatchObject({ ok: true })
    expect(forkSocketPeerPid).not.toHaveBeenCalled()
  })
})

it("a teammate's chat cannot close the owner's chats by leaving its id out", async () => {
  const two = await twoBots({}, { oneHome: true })
  const share: BotShare = {
    kind: 'account',
    shareId: 'share-robin',
    accountId: 'acct-robin',
    name: 'Robin',
    email: 'robin@example.com',
    addedAt: 1,
    acceptedAt: 2
  }
  await two.runtime.parts.bots.records.update(botId, () => ({ shares: [share] }))
  under(AGENT[WREN]!)
  const close = () => send(two, call('bots.chats.close', { bot: 'Finch', chatIds: [FINCH] }))
  expect(await close()).toEqual({ ok: true })
  two.runtime.parts.orchestration
    .getOrchestrationDb()
    .botConversationActsFor.recordBotConversationActsFor(WREN, {
      actsFor: [
        {
          kind: 'person',
          source: 'orca',
          userId: 'acct-robin',
          name: 'Robin',
          workspaceId: null,
          role: 'member'
        }
      ]
    })
  expect(await close()).toMatchObject({
    ok: false,
    why: expect.stringContaining("Only the owner's own bots")
  })
})

it("a bot's chat cannot sign its bot in, or reset another Home, by leaving its id out", async () => {
  const two = await twoBots()
  under(AGENT[WREN]!)
  expect(
    await send(two, call('bots.tools.signIn.start', { ...tool, mode: 'paste' }))
  ).toMatchObject({ why: expect.stringContaining('sign itself in') })
  expect(await send(two, call('bots.chat.reset', { botId }))).toMatchObject({
    why: expect.stringContaining('own Home Chat')
  })
})
