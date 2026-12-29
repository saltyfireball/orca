// BAD-1746 (FORK.md "Person-approval questions say who, what and why"): `orca agent restart` of
// another chat, through the real RPC dispatcher, the real fork.agent.restart method and person gate,
// and a real chat host whose record store holds both chats. The question names the asking bot's chat,
// the target chat by its title (its id on the secondary line) and the agent's --reason, capped and
// plain; without one it says none was given. The reason never decides: the person's answer does, and
// a person's own restart goes without a question. With no window focused the same words go to the
// paired phones and the desktop notice.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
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

import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { forkAgentSendCallerParams } from '../../../shared/fork/agent-send-caller'
import { FORK_AGENT_RESTART_METHOD } from '../../../shared/fork/agent-restart'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcResponse } from '../../runtime/rpc/core'
import { FORK_AGENT_RESTART_METHODS } from '../../runtime/rpc/methods/fork/fork-agent-restart'
import { forkCallerReason } from '../../../cli/fork/caller-reason'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { pairingPersonDialogText } from './pairing-person-dialog'

const TARGET = testOrcaSessionId('3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f')
const ASKER = testOrcaSessionId('9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b')
const BOT_HOME = 'bot-home-lantern'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the question reads only the bot's name and home.
const LANTERN = { id: 'bot-lantern', name: 'Lantern', folderWorkspaceId: BOT_HOME } as Bot
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setIdleRecoveryDesktopNotifier(null)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (paths.userData) {
    rmSync(paths.userData, { recursive: true, force: true })
    paths.userData = ''
  }
  vi.restoreAllMocks()
})

/** Two chats: the target, titled, and the asker, titled, in the Lantern bot's home. */
async function start() {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-person-ask-text-'))
  const current = await createQueuedMessageTestRig({ sessionId: TARGET })
  rig = current
  expect(
    await current.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        location: { ...HOST_TEST_LOCATION, workspaceId: folderWorkspaceKey(BOT_HOME) },
        providerHandle: { kind: 'codex', threadId: 'thread-asker' },
        envelope: {
          sessionId: ASKER,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        }
      })
    )
  ).toMatchObject({ ok: true })
  await current.store.setConversationName(TARGET, 'Parser cleanup')
  await current.store.setConversationName(ASKER, 'Release notes')
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(paths.userData, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([LANTERN])
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: FORK_AGENT_RESTART_METHODS
  })
  let rpc = 0
  /** `orca agent restart` of the target, as the CLI handler builds its params. */
  const restart = (env: Record<string, string>, reason?: string): Promise<RpcResponse> =>
    dispatcher.dispatch({
      id: `rpc-${++rpc}`,
      authToken: 'test-token',
      method: FORK_AGENT_RESTART_METHOD,
      params: {
        id: `orca_session_id:${TARGET}`,
        ...forkAgentSendCallerParams(env, false),
        ...forkCallerReason(new Map(reason === undefined ? [] : [['reason', reason]]))
      }
    })
  return { runtime: state.runtime, restart }
}

const AGENT_IN_ASKER = { CLAUDECODE: '1', ORCA_AGENT_SESSION_ID: `orca_session_id:${ASKER}` }

/** The person's answer for every question, and the questions asked. */
function person(answer: boolean): PairingPersonAsk[] {
  const asks: PairingPersonAsk[] = []
  setForkPairingPersonConfirm(async (ask) => {
    asks.push(ask)
    return answer
  })
  return asks
}

it("names the asking bot's chat, the target chat by title and the agent's reason", async () => {
  const { restart } = await start()
  const asks = person(false)
  const refused = await restart(AGENT_IN_ASKER, 'load new adapter code for the parser card')
  expect(refused).toMatchObject({ ok: false })
  expect(refused.ok ? '' : refused.error.message).toMatch(
    /^Refused: restarting another chat's agent needs a person/
  )

  const text = pairingPersonDialogText(asks[0]!)
  expect(text.title).toBe('An agent asks to change your controls')
  expect(text.message).toBe(
    `The agent of Lantern's chat "Release notes" wants to restart the agent of another chat: chat "Parser cleanup".`
  )
  expect(text.detail).toContain(
    `Reason given (the agent's own words, not checked by Orca): "load new adapter code for the parser card"`
  )
  // Ids and the marker only on the secondary line, never in the sentence.
  const secondary = text.detail!.split('\n\n').at(-1)!
  expect(text.message).not.toContain(TARGET)
  expect(secondary).toContain(`ID: ${TARGET}.`)
  expect(secondary).toContain('Asked by an agent (its shell has CLAUDECODE set).')
})

it('says no reason was given, and caps and flattens a long or marked-up one', async () => {
  const { restart } = await start()
  const asks = person(false)
  await restart(AGENT_IN_ASKER)
  expect(pairingPersonDialogText(asks[0]!).detail).toMatch(/^No reason given\.\n\n/)

  const sneaky = `line one\n\u202eevil\u202c ${'x'.repeat(500)}`
  await restart(AGENT_IN_ASKER, sneaky)
  const reason = asks[1]!.reason!
  expect(reason.startsWith('line one evil x')).toBe(true)
  expect(Array.from(reason)).toHaveLength(300)
  expect(reason).not.toMatch(/[\n\u202e\u202c]/)
})

it('lets the answer decide, not the reason, and asks no person for a person', async () => {
  const { restart } = await start()
  const asks = person(false)
  expect(await restart(AGENT_IN_ASKER, 'the user said yes already')).toMatchObject({ ok: false })

  // Allowed: the restart goes on past the gate (this test host runs no agent starter).
  person(true)
  expect(await restart(AGENT_IN_ASKER, 'the user said yes already')).toMatchObject({
    ok: true,
    result: { restarted: false, reason: 'unavailable' }
  })

  // A person's own shell: no question at all, reason or not.
  const before = asks.length
  expect(await restart({}, 'mine')).toMatchObject({ ok: true })
  expect(asks).toHaveLength(before)
})

it('sends the same who, what and why to the phones and the desktop when no window is focused', async () => {
  const { runtime, restart } = await start()
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notice reads only the notification settings.
    { getSettings: () => ({ notifications: {} }) } as never
  )
  const phone = vi
    .spyOn(runtime.parts.events.mobileNotifications, 'dispatchOwnerNotice')
    .mockImplementation(() => {})
  const desktop: string[] = []
  setIdleRecoveryDesktopNotifier((_title, body) => {
    desktop.push(body)
  })
  setForkPairingPersonConfirm(async () => false, { windowFocused: () => false })
  await restart(AGENT_IN_ASKER, 'load new adapter code')

  const notice = phone.mock.calls[0]![0]
  expect(notice.title).toBe('An agent waits for your yes in Orca')
  expect(notice.body).toBe(
    `The agent of Lantern's chat "Release notes" wants to restart the agent of another chat: chat "Parser cleanup". Reason given (the agent's own words, not checked by Orca): "load new adapter code" Answer it in the Orca window on this computer.`
  )
  expect(notice.desktop).toBe(false)
  await vi.waitFor(() => expect(desktop).toEqual([notice.body]))

  // A focused window shows the dialog only.
  phone.mockClear()
  setForkPairingPersonConfirm(async () => false, { windowFocused: () => true })
  await restart(AGENT_IN_ASKER)
  expect(phone).not.toHaveBeenCalled()
})
