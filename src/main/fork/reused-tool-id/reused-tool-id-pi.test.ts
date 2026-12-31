// Fork BAD-2315: a tool id a Pi model uses again in a later turn gets a row of its own.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createAtRestHistorySink } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-at-rest-history-sink'
import {
  recordingStructuredAgentSessionLogger,
  testEventSinkLogging
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { catchUpPiSession } from '../../pi/rpc/history/rpc-history-catch-up'
import { PiRpcTurns } from '../../pi/rpc/rpc-turns'

const SESSION = 'session-reused-pi-tool-id'
const ID = 'functions.bash:0'
const journals = createTrackedJournalOpener({ legacyInputs: true })
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function openChat() {
  const root = await mkdtemp(join(tmpdir(), 'orca-reused-pi-tool-id-'))
  const sessionFile = join(root, 'pi.jsonl')
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'pi',
      providerHandle: { transport: 'jsonl-rpc', agent: 'pi', nativeId: sessionFile }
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
  /** A new one is a relaunch: nothing of the earlier run is in memory. */
  const run = (generation: string) => {
    const lane = new JsonlRpcTimelineLane({
      sink: {
        ...deferred.sink,
        tryAppendTransition: (transition) => deferred.sink.tryAppendTransition!(transition)
      },
      sessionId: SESSION,
      agent: 'pi',
      generation,
      namespace: SESSION,
      pauseReading: () => {},
      resumeReading: () => {},
      onInputAccepted: () => {},
      onFailed: (reason) => {
        throw new Error(reason)
      }
    })
    const turns = new PiRpcTurns({
      lane,
      generation,
      request: async () => ({ sessionFile, isStreaming: false, isCompacting: false }),
      send: async () => {},
      settled: () => {},
      idle: () => {},
      showsIdleRow: () => false,
      failed: (error) => {
        throw error
      }
    })
    return {
      lane,
      turns,
      tell: (...frames: JsonlRpcRecord[]) => frames.forEach((frame) => turns.receive(frame)),
      settle: async () => {
        turns.receive({ type: 'agent_settled' })
        await expect.poll(() => turns.working).toBe(false)
      }
    }
  }
  const items = async () => {
    expect(await deferred.sink.written?.()).toEqual({ ok: true })
    return readTestJournalItems(journal)
  }
  /** Each command row as `command = output [state]`, and the turn it stands in. */
  const commands = async () =>
    (await items()).flatMap(({ body, turnScope }) =>
      body.kind === 'tool-call'
        ? [
            {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every call here is given a command.
              row: `${(body.input as { command: string }).command} = ${body.output?.head ?? ''} [${body.state}]`,
              turn: turnScope?.kind === 'turn' ? turnScope.turnItemId : null
            }
          ]
        : []
    )
  return { journal, sessionFile, run, items, commands }
}

// The frames Pi 1.5.2 sent over RPC for a stand-in model that named both calls `functions.bash:0`.
const starts = (command: string): JsonlRpcRecord => ({
  type: 'tool_execution_start',
  toolCallId: ID,
  toolName: 'bash',
  args: { command }
})
const call = (command: string, text: string): JsonlRpcRecord[] => [
  starts(command),
  {
    type: 'tool_execution_update',
    toolCallId: ID,
    toolName: 'bash',
    args: { command },
    partialResult: { content: [{ type: 'text', text }], details: {} }
  },
  {
    type: 'tool_execution_end',
    toolCallId: ID,
    toolName: 'bash',
    result: { content: [{ type: 'text', text }] },
    isError: false
  }
]

const BOTH = ['git status = clean [completed]', 'rm -rf build = removed [completed]']

it.each(['the same run', 'a relaunched app'])(
  'shows the command of each Pi turn that used the id, in %s',
  async (which) => {
    const chat = await openChat()
    const first = chat.run('g1')
    first.tell({ type: 'agent_start' }, ...call('git status', 'clean'))
    await first.settle()
    const second = which === 'the same run' ? first : chat.run('g2')
    second.tell({ type: 'agent_start' }, ...call('rm -rf build', 'removed'))
    await second.settle()
    const commands = await chat.commands()
    expect(commands.map(({ row }) => row)).toEqual(BOTH)
    expect(new Set(commands.map(({ turn }) => turn)).size).toBe(2)
  }
)

it('keeps one row for the call when a kept Pi is read again from the start of it', async () => {
  const chat = await openChat()
  const first = chat.run('g1')
  first.tell({ type: 'agent_start' }, ...call('git status', 'clean'))
  await first.settle()
  first.tell({ type: 'agent_start' }, starts('rm -rf build'))
  await chat.items()
  const again = chat.run('g2')
  expect(again.lane.adoptTurn('run:g1:2', 'user-2', 1)).toBe(true)
  again.turns.markAdopted('run:g1:2')
  again.tell(...call('rm -rf build', 'removed'))
  await again.settle()
  expect((await chat.commands()).map(({ row }) => row)).toEqual(BOTH)
})

it('imports a Pi history that used the id twice with each command once', async () => {
  const chat = await openChat()
  const said = (id: string, parentId: string | null, message: Record<string, unknown>) => ({
    id,
    parentId,
    type: 'message',
    message
  })
  const asks = (command: string) => ({
    role: 'assistant',
    content: [{ type: 'toolCall', id: ID, name: 'bash', arguments: { command } }],
    stopReason: 'toolUse'
  })
  const answers = (text: string) => ({
    role: 'toolResult',
    toolCallId: ID,
    toolName: 'bash',
    content: [{ type: 'text', text }]
  })
  const done = { role: 'assistant', content: [{ type: 'text', text: 'Done' }], stopReason: 'stop' }
  const entries = [
    said('u1', null, { role: 'user', content: 'Check it' }),
    said('c1', 'u1', asks('git status')),
    said('r1', 'c1', answers('clean')),
    said('a1', 'r1', done),
    said('u2', 'a1', { role: 'user', content: 'Clean up' }),
    said('c2', 'u2', asks('rm -rf build')),
    said('r2', 'c2', answers('removed')),
    said('a2', 'r2', done)
  ]
  const importAll = () =>
    catchUpPiSession({
      connection: { request: async () => ({ entries, leafId: 'a2' }) },
      sessionId: SESSION,
      sessionFile: chat.sessionFile,
      lineage: new Set([chat.sessionFile]),
      claim: null,
      sink: createAtRestHistorySink({ journal: chat.journal, record: { currentFence: 1 } }),
      signal: new AbortController().signal,
      assertCurrent: () => {},
      logger: recordingStructuredAgentSessionLogger().logger
    })
  await importAll()
  await importAll()
  expect(
    (await readTestJournalItems(chat.journal)).flatMap(({ body }) =>
      body.kind === 'tool-call'
        ? [body.input]
        : body.kind === 'message'
          ? body.blocks.flatMap((block) => (block.type === 'tool-result' ? [block.output] : []))
          : []
    )
  ).toEqual([{ command: 'git status' }, 'clean', { command: 'rm -rf build' }, 'removed'])
})
