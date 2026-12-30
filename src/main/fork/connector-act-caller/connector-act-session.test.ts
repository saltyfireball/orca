// BAD-2075 (FORK.md "A bot acts in a connected app only as itself"): the callers that must keep
// working, through the real seal of a chat's environment, the CLI's own evidence, the real
// dispatcher's session check on a real agent-session host, and the real connector.act. Every chat Orca starts for a bot (its own, a scheduled run's, a side chat) runs in
// the bot's home, which is what the rule reads. The CLI is an agent's by its process tree, and no
// window is there to ask in, so a caller that had to wait for a person would be refused.
// BAD-2084: the same chats' plain text replies, through the real connector.reply.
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
import type { WorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { resolveBotAutomationRunTarget } from '../../automations/bot-run-target'
import { botWorkspaceSelector } from '../../bots/chats/bot-chat-replacement'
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

/** The workspace a scheduled run of Wren's automation starts its chat in. */
function scheduledRunWorkspace(): WorkspaceKey {
  const run = resolveBotAutomationRunTarget(
    {
      getSettings: () => ({ botsEnabled: true }),
      getBots: () => [WREN],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads id and folderPath.
      getFolderWorkspaces: () => [{ id: WREN_HOME, folderPath: '/bots/wren' }] as never
    },
    { botId: WREN.id, runsIn: 'new', resultsTo: 'thread' }
  )
  if (!run.ok) {
    throw new Error('the run has no target')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver builds it with folderWorkspaceKey.
  return run.workspaceId as WorkspaceKey
}

/** The workspace every chat startBotSession opens for Wren, a side chat included, is started in. */
function sideChatWorkspace(): WorkspaceKey {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selector is id: before a folderWorkspaceKey.
  return botWorkspaceSelector(WREN).slice('id:'.length) as WorkspaceKey
}

/** One bot chat on this host; `thread` is the conversation that woke it, none for a scheduled run. */
async function chat(
  thread: keyof typeof THREADS | null,
  workspaceId = folderWorkspaceKey(WREN_HOME)
) {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-connector-act-session-'))
  resetForkPauseAllCacheForTests()
  setForkCallerProcessRead(async (pid) =>
    pid === CLI_PID ? { ppid: 1, command: 'node orca bot reply' } : null
  )
  rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    location: { ...HOST_TEST_LOCATION, workspaceId }
  })
  setStructuredAgentSessionHost(rig.host)
  const state = h.setup(false, null, join(paths.userData, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([WREN])
  vi.spyOn(state.runtime.parts.bots.records, 'enabled').mockReturnValue(true)
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  const reached: {
    botId: string
    verb: string
    ref?: string
    conversation?: unknown
    args?: unknown
  }[] = []
  const replies: string[] = []
  const cloud = {
    cloudFeatures: () =>
      new Set(['actions', 'actions.source', 'files.direct', 'reply.files', 'post.card', 'create']),
    status: () => 'ok',
    isIdle: () => false,
    call: async (_path: string, body: (typeof reached)[number]) => {
      reached.push(body)
      return { ok: true, value: { ok: true, result: {} } }
    },
    reply: async (body: { text: string; conversation: { source: string } }) => {
      replies.push(`${body.conversation.source}: ${body.text}`)
      return { ok: true, value: { status: 'posted' } }
    }
  }
  const target = thread
    ? {
        key: { source: thread, externalId: THREADS[thread] },
        turnId: 2,
        place: 'the thread',
        worktreeId: workspaceId,
        bot: { kind: 'bot', botId: WREN.id }
      }
    : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.act reads only these members of each.
  vi.spyOn(state.runtime.parts.bots, 'getConnectorCloud').mockReturnValue(cloud as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  vi.spyOn(state.runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue({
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
  const call = async (method: string, params: Record<string, unknown>) => {
    const reply = await dispatcher.dispatch(
      {
        id: 'rpc-1',
        authToken: 'test-token',
        method,
        params: { sessionId: CHAT, ...params },
        // `remote` as the CLI's client decides it: a server named in the environment.
        ...cli.envelopeFor(method, {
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
  return {
    act: (params: Record<string, unknown>) => call('connector.act', params),
    // `orca bot reply --text`, as the CLI sends it from a chat.
    reply: (text: string) => call('connector.reply', { replyId: 'reply-1', text }),
    reached,
    replies
  }
}

// Made up, and put together at runtime so no secret scanner takes it for a real one.
const KEY = ['ghp', 'FAKE1'.repeat(8).slice(0, 36)].join('_')
const GONE = '[GitHub token removed]'

describe("a bot's own post and edit leave without keys (BAD-2243)", () => {
  it.each([
    ['github', 'github:1:2:12', 'github:1:2:12:34'],
    ['linear', 'linear:org-1:issue-1', 'linear:org-1:issue-1::comment-1'],
    ['slack', 'slack:T1:C1', 'slack:T1:C1::1712.1']
  ])('takes a key out for %s and keeps the post id', async (source, place, message) => {
    const { act, reached } = await chat(null)
    const text = `The log says ${KEY}.`
    // An id that looks like a key: a changed one would post twice on a retry.
    await act({ source, verb: 'post', ref: place, args: { text, postId: KEY } })
    await act({ source, verb: 'edit', ref: message, args: { text } })
    expect(reached).toMatchObject([
      { verb: 'post', ref: place, args: { text: `The log says ${GONE}.`, postId: KEY } },
      { verb: 'edit', ref: message, args: { text: `The log says ${GONE}.` } }
    ])
  })

  it("takes a key out of a new issue's title, a Slack card and a file's comment", async () => {
    const { act, reached } = await chat(null)
    await act({
      source: 'linear',
      verb: 'post',
      ref: 'linear:org-1:team-1',
      args: { title: `Rotate ${KEY}`, text: KEY, postId: 'p1' }
    })
    const card = {
      title: `Found ${KEY}`,
      blocks: [{ type: 'fields', fields: [{ label: 'Token', value: KEY }] }]
    }
    await act({ source: 'slack', verb: 'post', ref: 'slack:T1:C1', args: { card, postId: 'p2' } })
    await act({
      source: 'slack',
      verb: 'attach',
      ref: 'slack:T1:C1',
      args: { text: `From ${KEY}`, files: ['p3'], postId: 'p4' }
    })
    expect(reached).toMatchObject([
      { args: { title: `Rotate ${GONE}`, text: GONE } },
      {
        args: {
          card: {
            title: `Found ${GONE}`,
            blocks: [{ type: 'fields', fields: [{ label: 'Token', value: GONE }] }]
          }
        }
      },
      { args: { text: `From ${GONE}` } }
    ])
  })
})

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

  it.each([
    ['slack', 'its thread', () => folderWorkspaceKey(WREN_HOME)],
    ['linear', 'its thread', () => folderWorkspaceKey(WREN_HOME)],
    ['github', 'its thread', () => folderWorkspaceKey(WREN_HOME)],
    // Where the real launch code puts each chat.
    ['slack', "a scheduled run's chat", scheduledRunWorkspace],
    ['slack', 'a side chat', sideChatWorkspace]
  ] as const)('sends a plain text %s reply from %s', async (source, _from, workspace) => {
    const { reply, replies } = await chat(source, workspace())
    expect(await reply('All done.')).toMatchObject({ status: 'posted' })
    expect(replies).toEqual([`${source}: All done.`])
  })

  it('sends a plain text reply from a chat on a paired server', async () => {
    vi.stubEnv('ORCA_ENVIRONMENT', 'some-other-server')
    const { reply, replies } = await chat('github')
    expect(await reply('Fixed.')).toMatchObject({ status: 'posted' })
    expect(replies).toEqual(['github: Fixed.'])
  })
})
