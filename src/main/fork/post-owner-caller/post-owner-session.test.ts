// BAD-1971 (FORK.md "A bot posts to its owner only as itself"), the live check's follow-up: an
// agent's `orca bot post --to owner` goes through the real CLI evidence (OrchestrationRequestEvidence
// for connector.postOwner), the real RPC dispatcher's session check and the real handler, from a chat
// of a real agent-session host whose home is bot Wren's. Wren's own chat posts as Wren, with or
// without --bot; naming bot Finch is refused. The CLI runs under an agent (its process tree, read
// from a table). Without the method on the CLI's and the host's session lists the verified chat never
// reached the handler, so the agent's post read as from no chat and was refused even as its own bot.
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

import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_LOCATION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { RpcResponse } from '../../runtime/rpc/core'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { resetForkPauseAllCacheForTests } from '../pause-all/pause-all-state'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'

const CHAT = testOrcaSessionId('8b3c4d5e-6f70-4b8c-9dae-1f2a3b4c5d6e')
const WREN_HOME = 'bot-home-wren'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot lookups read id, name, home and agent.
const WREN = { id: 'bot-wren', name: 'Wren', folderWorkspaceId: WREN_HOME, agent: 'claude' } as Bot
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
const FINCH = {
  id: 'bot-finch',
  name: 'Finch',
  folderWorkspaceId: 'bot-home-finch',
  agent: 'claude'
} as Bot
// The orca CLI's process, as the host reads it: started by a shell no terminal or login is above,
// which is how an agent's background shell reads (BAD-1821), so the CLI is an agent's.
const CLI_PID = 5000
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setForkCallerProcessRead(null)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  resetForkPauseAllCacheForTests()
  if (paths.userData) {
    rmSync(paths.userData, { recursive: true, force: true })
    paths.userData = ''
  }
  vi.restoreAllMocks()
})

async function start() {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-post-owner-session-'))
  resetForkPauseAllCacheForTests()
  setForkCallerProcessRead(async (pid) =>
    pid === CLI_PID ? { ppid: 1, command: 'node orca bot post --to owner' } : null
  )
  rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    location: { ...HOST_TEST_LOCATION, workspaceId: folderWorkspaceKey(WREN_HOME) }
  })
  setStructuredAgentSessionHost(rig.host)
  const state = h.setup(false, null, join(paths.userData, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([WREN, FINCH])
  vi.spyOn(state.runtime.parts.bots.records, 'enabled').mockReturnValue(true)
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  const ownerPlace = vi.fn(async (botId: string) => ({
    source: 'telegram' as const,
    externalId: `telegram:4242:${botId === WREN.id ? 1 : 2}:dm`,
    label: 'your Telegram DM',
    lastUsedAt: 1
  }))
  Object.assign(state.runtime.parts.bots, { telegramHost: { ownerPlace, repliesFilled: () => {} } })
  const dispatcher = new RpcDispatcher({ runtime: state.runtime, methods: CONNECTOR_METHODS })
  // The evidence the CLI sends from this chat's shell, built by the CLI's own code.
  const evidence = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: CHAT }).envelopeFor(
    'connector.postOwner',
    { remote: false, mutation: true, requestId: undefined }
  )
  let rpc = 0
  /** `orca bot post --to owner` from Wren's chat, as the CLI builds it (`--bot` optional). */
  const post = (botId?: string): Promise<RpcResponse> =>
    dispatcher.dispatch(
      {
        id: `rpc-${++rpc}`,
        authToken: 'test-token',
        method: 'connector.postOwner',
        params: {
          ...(botId ? { botId } : {}),
          callerSessionId: CHAT,
          postId: `post-${rpc}`,
          text: 'The nightly build passed.'
        },
        ...evidence
      },
      {
        // The local socket, from the CLI process the kernel reports as the peer.
        caller: { kind: 'local-cli' },
        forkSocketCallerPid: CLI_PID,
        forkSocketPeerPid: async () => CLI_PID
      }
    )
  return { post, ownerPlace }
}

it("posts from a bot's own chat as that bot, with or without --bot", async () => {
  const { post, ownerPlace } = await start()
  for (const response of [await post(), await post(WREN.id)]) {
    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`)
    }
    expect(response.result).toMatchObject({ status: 'queued', source: 'telegram' })
  }
  expect(ownerPlace.mock.calls.map(([botId]) => botId)).toEqual([WREN.id, WREN.id])
})

it('refuses a post from that chat as another bot, and posts nothing', async () => {
  const { post, ownerPlace } = await start()
  const response = await post(FINCH.id)
  expect(response.ok).toBe(false)
  expect(response.ok ? '' : response.error.message).toContain(
    "This chat is bot Wren's, not bot Finch's"
  )
  expect(ownerPlace).not.toHaveBeenCalled()
})
