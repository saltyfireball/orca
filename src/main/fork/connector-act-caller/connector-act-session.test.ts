// BAD-2075 (FORK.md "A bot acts in a connected app only as itself"): the callers that must keep
// working, through the real seal of a chat's environment, the CLI's own evidence, the real
// dispatcher's session check on a real agent-session host, and the real connector.act and
// connector.react. Every chat Orca starts for a bot (its own, a scheduled run's, a side chat) runs in
// the bot's home, which is what the rule reads. The CLI is an agent's by its process tree, and no
// window is there to ask in, so a caller that had to wait for a person would be refused.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { resetForkPauseAllCacheForTests } from '../pause-all/pause-all-state'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'
import { sealStructuredSessionChild } from '../../runtime/agent-session/environment/structured-session-child-env'

const CHAT = testOrcaSessionId('8b3c4d5e-6f70-4b8c-9dae-1f2a3b4c5d6e')
const WREN_HOME = 'bot-home-wren'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot lookups read id, name, home and agent.
const WREN = { id: 'bot-wren', name: 'Wren', folderWorkspaceId: WREN_HOME, agent: 'claude' } as Bot
const CLI_PID = 5000
const THREADS = {
  slack: 'T1:C1:1712.1:UBOT',
  linear: 'org-1:issue-1:session-1',
  github: 'octo/site#12'
} as const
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
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** One bot chat on this host; `thread` is the conversation that woke it, none for a scheduled run. */
async function chat(thread: keyof typeof THREADS | null, home = WREN_HOME) {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-connector-act-session-'))
  resetForkPauseAllCacheForTests()
  setForkCallerProcessRead(async (pid) =>
    pid === CLI_PID ? { ppid: 1, command: 'node orca bot reply' } : null
  )
  rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    location: { ...HOST_TEST_LOCATION, workspaceId: folderWorkspaceKey(home) }
  })
  setStructuredAgentSessionHost(rig.host)
  const state = h.setup(false, null, join(paths.userData, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.bots, 'list').mockReturnValue([WREN])
  vi.spyOn(state.runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const reached: { botId: string; verb: string; ref?: string; conversation?: unknown }[] = []
  const cloud = {
    cloudFeatures: () => new Set(['actions', 'actions.source', 'files.direct', 'reply.files']),
    status: () => 'ok',
    isIdle: () => false,
    call: async (_path: string, body: (typeof reached)[number]) => {
      reached.push(body)
      return { ok: true, value: { ok: true, result: {} } }
    }
  }
  const target = thread
    ? { key: { source: thread, externalId: THREADS[thread] }, turnId: 2, place: 'the thread' }
    : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.act reads only these members of each.
  vi.spyOn(state.runtime, 'getConnectorCloud').mockReturnValue(cloud as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  vi.spyOn(state.runtime, 'getExternalConversationSeam').mockReturnValue({
    replyTarget: () => target
  } as never)
  const dispatcher = new RpcDispatcher({ runtime: state.runtime, methods: CONNECTOR_METHODS })
  // What the chat's own shell holds: this host's seal over whatever started the app or server.
  const env = sealStructuredSessionChild({
    sessionId: CHAT,
    spawnToken: 'spawn-1',
    env: { PATH: '/usr/bin', ORCA_ENVIRONMENT: 'some-other-server' },
    inheritedEnvToDelete: []
  }).env
  const cli = new OrchestrationRequestEvidence(env)
  const act = async (params: Record<string, unknown>) => {
    const reply = await dispatcher.dispatch(
      {
        id: 'rpc-1',
        authToken: 'test-token',
        method: 'connector.act',
        params: { sessionId: CHAT, ...params },
        // `remote` as the CLI's client decides it: a server named in the environment.
        ...cli.envelopeFor('connector.act', {
          remote: Boolean(env.ORCA_ENVIRONMENT),
          mutation: false,
          requestId: undefined
        })
      },
      {
        caller: { kind: 'local-cli' },
        forkSocketCallerPid: CLI_PID,
        forkSocketPeerPid: async () => CLI_PID
      }
    )
    return reply.ok ? reply.result : { refused: reply.error.message }
  }
  return { act, reached }
}

describe("a bot's own chats act with no person asked (BAD-2075)", () => {
  it.each(['slack', 'linear', 'github'] as const)(
    'its own chat, or a side chat, replies in its %s thread',
    async (source) => {
      const { act, reached } = await chat(source)
      // `orca bot reply --file`: the staged file posted with its words.
      const args = { text: 'Here is the report.', files: ['file-1'], postId: 'post-1' }
      expect(await act({ verb: 'reply', args })).toMatchObject({ ok: true })
      expect(reached).toEqual([
        expect.objectContaining({
          botId: WREN.id,
          verb: 'reply',
          conversation: expect.objectContaining({ source })
        })
      ])
    }
  )

  it("a scheduled run's chat, which no thread woke, posts to a channel", async () => {
    const { act, reached } = await chat(null)
    const args = { text: 'Nightly build passed.', postId: 'post-1' }
    expect(await act({ source: 'slack', verb: 'post', ref: 'slack:T1:C1', args })).toMatchObject({
      ok: true
    })
    expect(reached).toEqual([expect.objectContaining({ botId: WREN.id, verb: 'post' })])
  })

  it('a chat on a paired server calls that server itself, never over a pairing', async () => {
    // The server's own process may name another server; the chat's seal clears it, so the CLI there
    // speaks to the server's socket and sends the chat (`remote` in `act` above is false).
    vi.stubEnv('ORCA_ENVIRONMENT', 'some-other-server')
    const { act, reached } = await chat('github')
    expect(
      await act({ verb: 'post', ref: 'octo/site#12', args: { text: 'Fixed.', postId: 'p1' } })
    ).toMatchObject({ ok: true })
    expect(reached).toHaveLength(1)
  })
})
