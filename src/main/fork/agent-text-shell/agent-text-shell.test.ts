// BAD-2348: text meant for an agent never reaches the shell the agent left, and is never typed over a box
// Orca can't read. The real runtime, mail, dispatch and prompt writer over a scripted terminal.
import { rmSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { dispatchTaskToWorker } from '../../runtime/orchestration/coordinator/dispatch/coordinator-task-dispatch'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  isMailboxPointer,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { sendRestartContinuePrompt } from '../../runtime/orchestration/workers/restart-resume/restart-continue-prompt'
import { eraseRpcMethods, isStreamingMethod } from '../../runtime/rpc/core'
import { ORCHESTRATION_SEND_METHODS } from '../../runtime/rpc/methods/orchestration/messaging/send-methods'
import { ORCHESTRATION_DISPATCH_METHODS } from '../../runtime/rpc/methods/orchestration/runs/dispatch-methods'

const AGENT = { foregroundKind: 'non-shell' as const, processName: 'codex' }
const SHELL = { foregroundKind: 'shell' as const, processName: 'zsh' }
const COORDINATOR = 'term_coord'
const COORDINATOR_PANE = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const box = (draft: string): string =>
  `\x1b[H\x1b[2J\x1b[1m\u203a\x1b[0m ${draft}\x1b7\r\n\r\n  gpt-5.4 high \u00b7 ~/repo\x1b8`

let db: OrchestrationDb
beforeEach(() => {
  vi.useFakeTimers()
  db = createDatabase('agent-text-shell-')
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  db.close()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

type Front = { foregroundKind: 'shell' | 'non-shell'; processName: string | null }

/** An idle Codex whose title outlives it; `front` is what the host sees in front, read live. */
async function startPane(onWrite?: (data: string, front: Front) => void) {
  const front: Front = { ...AGENT }
  const { runtime, write } = await createRuntime(db, { foregroundObservation: front })
  const written: string[] = []
  write.mockImplementation((_ptyId: string, data: string) => {
    written.push(data)
    onWrite?.(data, front)
    return true
  })
  const { records } = runtime.parts
  const paneKeyOf = records.getTerminalPaneKey.bind(records)
  vi.spyOn(records, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === COORDINATOR ? COORDINATOR_PANE : paneKeyOf(handle)
  )
  await driveToLiveIdle(runtime)
  runtime.parts.ingestion.onPtyData(PTY_ID, box(''), 2)
  await runtime.parts.screens.headlessTerminals.get(PTY_ID)!.writeChain
  return { runtime, written, front }
}
type Pane = Awaited<ReturnType<typeof startPane>>

const methods = eraseRpcMethods([...ORCHESTRATION_SEND_METHODS, ...ORCHESTRATION_DISPATCH_METHODS])
async function call(
  name: string,
  params: Record<string, unknown>,
  { runtime }: Pane
): Promise<unknown> {
  const method = methods.find((candidate) => candidate.name === name)
  if (!method || isStreamingMethod(method)) {
    throw new Error(`No method ${name}`)
  }
  return await method.handler(method.params?.parse(params), { runtime })
}

const createTask = () =>
  db.tasks.createTask({
    spec: 'Carry out the task.',
    runId: db.runs.createRun({
      objective: 'Sample',
      coordinatorHandle: COORDINATOR,
      coordinatorPaneKey: COORDINATOR_PANE
    }).id
  })

const writers: Record<string, (pane: Pane) => Promise<unknown>> = {
  'a dispatch': (pane) =>
    call(
      'orchestration.dispatch',
      { task: createTask().id, from: COORDINATOR, to: TERMINAL_HANDLE, inject: true },
      pane
    ),
  "the coordinator's dispatch": ({ runtime }) =>
    dispatchTaskToWorker({
      db,
      runtime,
      task: createTask(),
      targetHandle: TERMINAL_HANDLE,
      baseDrift: null,
      coordinatorHandle: COORDINATOR,
      worktree: undefined,
      onLog: () => undefined,
      onCircuitBroken: () => undefined,
      nestedWorkerMaxDepth: 2,
      starter: null
    }),
  'the prompt after a restart': ({ runtime }) =>
    sendRestartContinuePrompt(runtime.parts.input, TERMINAL_HANDLE, 'Continue.', 'restart-1')
}

/** What the sender gets: 'sent', or the code it was refused with. */
async function outcomeOf(name: string, pane: Pane): Promise<unknown> {
  const sent = writers[name](pane).then(
    () => 'sent',
    (error: { code?: unknown }) => error.code ?? error
  )
  await vi.advanceTimersByTimeAsync(60_000)
  return await sent
}
const names = Object.keys(writers)
const readTasks = (): string[] => db.tasks.listTasks({}).map((task) => task.status)

it.each(names)('%s is not typed into the shell an agent left', async (name) => {
  const pane = await startPane()
  Object.assign(pane.front, SHELL)
  expect(await outcomeOf(name, pane)).toBe(
    name === 'a dispatch' ? 'inject_rejected' : 'agent_not_in_foreground'
  )
  expect(pane.written).toEqual([])
  expect(readTasks().every((status) => status === 'ready')).toBe(true)
})

it.each(
  names.flatMap((name) => ['codex', 'my-own-wrapper', null].map((program) => ({ name, program })))
)('$name reaches a running agent seen as $program', async ({ name, program }) => {
  const pane = await startPane()
  Object.assign(pane.front, { processName: program })
  expect(await outcomeOf(name, pane)).toBe('sent')
  expect(pane.written.at(0)).toContain('\x1b[200~')
  expect(pane.written.at(-1)).toBe('\r')
})

it.each(names)('%s reaches an agent whose host cannot tell what is in front', async (name) => {
  const pane = await startPane()
  vi.spyOn(pane.runtime.parts.agents, 'readLaunchedAgentForeground').mockResolvedValue('unknown')
  expect(await outcomeOf(name, pane)).toBe('sent')
  expect(pane.written.at(-1)).toBe('\r')
})

it.each(names)('%s gets no Enter when the agent exits after the paste', async (name) => {
  const pane = await startPane((_data, front) => void Object.assign(front, SHELL))
  expect(await outcomeOf(name, pane)).toBe('agent_not_in_foreground')
  expect(pane.written).toHaveLength(1)
  expect(pane.written[0]).not.toContain('\r')
})

const sendMail = (pane: Pane): Promise<unknown> =>
  call(
    'orchestration.send',
    { from: COORDINATOR, to: TERMINAL_HANDLE, subject: 'Look at this', body: 'echo hello' },
    pane
  )

it('mail waits unread while a shell is in front, tells its sender, and comes once the agent is back', async () => {
  const pane = await startPane()
  Object.assign(pane.front, SHELL)
  const sent = await sendMail(pane)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(pane.written).toEqual([])
  expect(db.inbox.getUnreadMessages(TERMINAL_HANDLE)).toHaveLength(1)
  expect(sent).toMatchObject({
    warnings: expect.arrayContaining([
      expect.objectContaining({
        message: 'Queued. Re-run Codex in that terminal; the message is waiting.'
      })
    ])
  })

  Object.assign(pane.front, AGENT)
  pane.runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;\u280b Codex\x07', 3)
  pane.runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;Codex done\x07', 4)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pane.written.filter(isMailboxPointer)).toHaveLength(1)
  expect(pane.written).toContain('\r')
})

const mark = (code: number): string => `\x1b]133;D;${code}\x07\x1b]133;A\x07~/repo $ `
const exits: Record<string, string[]> = {
  'its title stayed': [`\r\n${mark(0)}`],
  'the exit cleared the title': [`\x1b]0;\x07\r\n${mark(0)}`],
  'the shell set its own title': [`\x1b]0;me@box: ~/repo\x07\r\n${mark(0)}`],
  'the agent was killed in a turn': ['\x1b]0;\u280b Codex\x07', `\r\nKilled\r\n${mark(137)}`],
  'the shell reports no exit': ['\x1b]0;\x07\r\n~/repo $ ']
}
const SENT = z.object({ warnings: z.array(z.object({ message: z.string() })).default([]) })
const warningsOf = async (pane: Pane): Promise<string[]> => {
  const { warnings } = SENT.parse(await sendMail(pane))
  return warnings.map(({ message }) => message).filter((text) => text.startsWith('Queued'))
}
const RERUN = 'Queued. Re-run Codex in that terminal; the message is waiting.'

async function leavePane(pane: Pane, output: string[]): Promise<void> {
  Object.assign(pane.front, SHELL)
  for (const [index, data] of output.entries()) {
    pane.runtime.parts.ingestion.onPtyData(PTY_ID, data, 3 + index)
  }
  await pane.runtime.parts.screens.headlessTerminals.get(PTY_ID)!.writeChain
}

it.each(Object.keys(exits))('a sender hears which agent to run again when %s', async (name) => {
  const pane = await startPane()
  await leavePane(pane, exits[name])
  expect(await warningsOf(pane)).toContain(RERUN)
  await vi.advanceTimersByTimeAsync(25_000)
  expect(await warningsOf(pane)).toContain(RERUN)
  expect(pane.written).toEqual([])
  expect(db.inbox.getUnreadMessages(TERMINAL_HANDLE)).toHaveLength(2)
})

it('a sender still hears of an unsettled agent, a pressed Stop and an unread mailbox', async () => {
  const pane = await startPane()
  await leavePane(pane, exits['its title stayed'])
  Object.assign(pane.front, AGENT)
  expect(await warningsOf(pane)).toEqual([expect.stringContaining('has not settled at its prompt')])

  Object.assign(pane.front, SHELL)
  const stop = vi.spyOn(pane.runtime.parts.input.terminalTurnStops, 'holds').mockReturnValue(true)
  expect(await warningsOf(pane)).toEqual([expect.stringContaining('current turn to end')])
  stop.mockRestore()
  expect(await warningsOf(pane)).toEqual([RERUN])
  const { id } = db.runs.createRun({
    objective: 'Read from another pane',
    coordinatorHandle: TERMINAL_HANDLE,
    coordinatorPaneKey: COORDINATOR_PANE
  })
  expect(pane.runtime.parts.mail.readTerminalMailHold(`run:${id}`)?.kind).toBe('not-read')
})

it('a mail notice whose agent exits before its Enter stays unsent, and the mail unread', async () => {
  const pane = await startPane((_data, front) => void Object.assign(front, SHELL))
  await sendMail(pane)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pane.written.filter(isMailboxPointer)).toHaveLength(1)
  expect(pane.written).not.toContain('\r')
  expect(db.inbox.getUnreadMessages(TERMINAL_HANDLE)).toHaveLength(1)
})

/** As after a restart: only the terminal's owner has the whole screen, and gives `draft` or nothing. */
function holdScreenAtOwner({ runtime }: Pane, draft: string | null): void {
  vi.spyOn(runtime.parts.screens, 'prefersProviderSnapshot').mockReturnValue(true)
  runtime.parts.ptyHost.ptyController!.serializeProviderBuffer = async () =>
    draft === null
      ? null
      : {
          data: box(draft),
          cols: 80,
          rows: 24,
          seq: Number.MAX_SAFE_INTEGER,
          source: 'headless'
        }
}

it.each(names)('%s waits for a box Orca can read, and is not typed over a draft', async (name) => {
  for (const [draft, outcome] of [
    [null, 'agent_prompt_composer_not_empty'],
    ['my unsent note', 'agent_prompt_composer_not_empty'],
    ['', 'sent']
  ] as const) {
    const pane = await startPane()
    holdScreenAtOwner(pane, draft)
    expect(await outcomeOf(name, pane), `draft ${draft}`).toBe(outcome)
    expect(pane.written.length > 0, `draft ${draft}`).toBe(outcome === 'sent')
  }
})

it.each(names)('%s reaches an agent whose terminal keeps no screen at its owner', async (name) => {
  const pane = await startPane()
  vi.spyOn(pane.runtime.parts.screens, 'prefersProviderSnapshot').mockReturnValue(true)
  expect(await outcomeOf(name, pane)).toBe('sent')
  expect(pane.written.at(-1)).toBe('\r')
})
