// Fork BAD-2263: a tool id the model uses again in a later turn gets a row of its own.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { companionDiffCallIdForItemId } from '#shared/native-chat/tools/native-chat-companion-diff'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { catchUpAcpHistory } from '../../acp/history/acp-history-catch-up'
import type { AcpLoadHistoryFrame } from '../../acp/history/acp-history-replay'
import { AcpStructuredLane } from '../../acp/journal/acp-structured-lane'
import { ACP_HANDLE_TRANSPORT } from '../../acp/session/acp-structured-agent-definitions'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { testEventSinkLogging } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'

const SESSION = 'session-reused-tool-id'
const PROVIDER = 'ses_reused'
const DIALECT = acpLaunchSpecFor('opencode')!.dialect
const ID = 'functions.bash:0'
const journals = createTrackedJournalOpener({ legacyInputs: true })
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

const frame = (update: Record<string, unknown>): AcpLoadHistoryFrame => ({
  method: 'session/update',
  params: { sessionId: PROVIDER, update }
})
const say = (kind: 'user' | 'agent', messageId: string, text: string) =>
  frame({
    sessionUpdate: `${kind}_message_chunk`,
    messageId,
    content: { type: 'text', text }
  })
const starts = (command: string) =>
  frame({
    sessionUpdate: 'tool_call',
    toolCallId: ID,
    title: 'bash',
    kind: 'execute',
    status: 'pending',
    rawInput: { command }
  })
const reports = (status: 'in_progress' | 'completed', output?: string, path?: string) =>
  frame({
    sessionUpdate: 'tool_call_update',
    toolCallId: ID,
    status,
    ...(output || path
      ? {
          content: [
            ...(output ? [{ type: 'content', content: { type: 'text', text: output } }] : []),
            ...(path ? [{ type: 'diff', path, oldText: 'a\n', newText: `${output}\n` }] : [])
          ]
        }
      : {})
  })

async function openChat() {
  const root = await mkdtemp(join(tmpdir(), 'orca-reused-tool-id-'))
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'opencode',
      providerHandle: { transport: ACP_HANDLE_TRANSPORT, agent: 'opencode', nativeId: PROVIDER }
    },
    stateDirectory: root,
    now: () => 1_700_000_000
  })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  deferred.bind({ journal, fence: 1, publish: () => {} })
  cleanups.push(async () => {
    deferred.close()
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  })
  const { warnings, logger } = testEventSinkLoggingWithWarnings()
  let at = 0
  /** A new one is a relaunch: nothing of the earlier run is in memory. */
  const lane = (generation: string) => {
    const own = new AcpStructuredLane({
      sink: {
        ...deferred.sink,
        tryAppendTransition: (transition) => deferred.sink.tryAppendTransition!(transition)
      },
      sessionId: SESSION,
      agent: 'opencode',
      agentName: 'OpenCode',
      generation,
      providerSessionId: PROVIDER,
      dialect: DIALECT,
      logger,
      onInputAccepted: () => {},
      onFailed: (reason) => {
        throw new Error(reason)
      }
    })
    const tell = (...frames: AcpLoadHistoryFrame[]) => {
      for (const { method, params } of frames) {
        own.apply(own.translator.notification(method, params, ++at))
      }
    }
    return {
      tell,
      open: (send: string) => own.apply(own.translator.openPrompt(send, ++at).events),
      close: (send: string) =>
        own.apply(own.translator.promptResult(send, { stopReason: 'end_turn' }, ++at)),
      ask: () => {
        const asked = own.translator.request(
          'session/request_permission',
          {
            sessionId: PROVIDER,
            toolCall: { toolCallId: ID, title: 'bash', kind: 'execute' },
            options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }]
          },
          ++at
        )
        own.apply(asked.events)
      }
    }
  }
  const items = async () => {
    expect(await deferred.sink.written?.()).toEqual({ ok: true })
    return readTestJournalItems(journal)
  }
  /** Each command row as `turn: command = output [state]`. */
  const commands = async () =>
    (await items()).flatMap(({ body, turnScope }) =>
      body.kind === 'tool-call'
        ? [
            `${turnScope?.kind === 'turn' ? /prompt%253A([\w-]+)/.exec(turnScope.turnItemId)?.[1] : 'none'}: ${
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every call here is given a command.
              (body.input as { command: string }).command
            } = ${body.output?.head ?? ''} [${body.state}]`
          ]
        : []
    )
  const catchUp = (frames: readonly AcpLoadHistoryFrame[]) =>
    catchUpAcpHistory({
      sessionId: SESSION,
      agent: 'opencode',
      providerSessionId: PROVIDER,
      dialect: DIALECT,
      identity: 'user-message-id',
      frames,
      sink: deferred.sink,
      assertCurrent: () => {},
      logger
    })
  return { lane, items, commands, catchUp, warnings }
}

function testEventSinkLoggingWithWarnings() {
  const warnings: unknown[] = []
  const record = (...args: unknown[]) => void warnings.push(args)
  return { warnings, logger: { warn: record, error: record, info: () => {}, debug: () => {} } }
}

const TWO_TURNS = ['one: git status = clean [completed]', 'two: rm -rf build = removed [completed]']

it.each(['the same run', 'a relaunched app'])(
  'shows the command of each turn that used the id, in %s',
  async (run) => {
    const chat = await openChat()
    const first = chat.lane('g1')
    first.open('one')
    first.tell(starts('git status'), reports('in_progress'), reports('completed', 'clean'))
    first.close('one')
    const second = run === 'the same run' ? first : chat.lane('g2')
    second.open('two')
    second.tell(starts('rm -rf build'))
    second.ask()
    second.tell(reports('in_progress'), reports('completed', 'removed'))
    second.close('two')
    expect(await chat.commands()).toEqual(TWO_TURNS)

    // The approval stands with the command it asks about.
    const items = await chat.items()
    const asked = items.find(({ body }) => body.kind === 'approval')
    const ran = items.findLast(({ body }) => body.kind === 'tool-call')
    expect(asked?.turnScope).toEqual(ran?.turnScope)
  }
)

it('gives a late update of the first call to its own row, and starts none', async () => {
  const chat = await openChat()
  const lane = chat.lane('g1')
  lane.open('one')
  lane.tell(starts('git status'), reports('completed', 'clean'))
  lane.close('one')
  lane.open('two')
  lane.tell(reports('completed', 'late'))
  expect(await chat.commands()).toEqual([TWO_TURNS[0]])
  lane.tell(starts('rm -rf build'), reports('completed', 'removed'), reports('completed', 'late'))
  lane.close('two')
  expect(await chat.commands()).toEqual(TWO_TURNS)
})

it('keeps the change each call made to the same file', async () => {
  const chat = await openChat()
  const lane = chat.lane('g1')
  for (const turn of ['one', 'two']) {
    lane.open(turn)
    lane.tell(starts(`edit ${turn}`), reports('completed', turn, '/repo/a.ts'))
    lane.close(turn)
  }
  const diffs = (await chat.items()).filter(({ body }) => body.kind === 'diff')
  expect(
    diffs.map(({ itemId, body }) => [
      companionDiffCallIdForItemId(itemId),
      body.kind === 'diff' && /^\+(\w+)$/m.exec(body.patch.head)?.[1]
    ])
  ).toEqual([
    [ID, 'one'],
    [ID, 'two']
  ])
})

const HISTORY = [
  say('user', 'msg_u1', 'Check it'),
  starts('git status'),
  reports('completed', 'clean'),
  say('agent', 'msg_a1', 'Clean'),
  say('user', 'msg_u2', 'Clean up'),
  starts('rm -rf build'),
  reports('completed', 'removed'),
  say('agent', 'msg_a2', 'Done')
]

it('replays a session it never saw with each command once, however often it is opened', async () => {
  const chat = await openChat()
  await chat.catchUp(HISTORY)
  const once = (await chat.commands()).map((line) => line.replace(/^\w+: /, ''))
  expect(once).toEqual(TWO_TURNS.map((line) => line.replace(/^\w+: /, '')))
  await chat.catchUp(HISTORY)
  expect(await chat.commands()).toHaveLength(2)
  expect(chat.warnings).toEqual([])
})

it('adds only what was said elsewhere when a chat it ran is replayed', async () => {
  const chat = await openChat()
  const lane = chat.lane('g1')
  lane.open('one')
  lane.tell(...HISTORY.slice(1, 4))
  lane.close('one')
  lane.open('two')
  lane.tell(...HISTORY.slice(5))
  lane.close('two')
  expect(await chat.commands()).toEqual(TWO_TURNS)
  await chat.catchUp([
    ...HISTORY,
    say('user', 'msg_u3', 'And again'),
    starts('ls'),
    reports('completed', 'src')
  ])
  expect(chat.warnings).toEqual([])
  const commands = await chat.commands()
  expect(commands.slice(0, 2)).toEqual(TWO_TURNS)
  expect(commands.slice(2)).toEqual([expect.stringContaining('ls = src [completed]')])
  const keys = (await chat.items()).map(({ itemId }) => itemId)
  expect(new Set(keys).size).toBe(keys.length)
})
