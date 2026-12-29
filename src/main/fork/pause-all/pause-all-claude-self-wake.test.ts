// Pause all over a Claude chat worker's own background-exit turn (BAD-1378). Claude starts that
// turn by itself: the CLI turns its task notification into a prompt and runs its UserPromptSubmit
// hooks on it, with nothing written to its input and no Orca wake (seen with the real CLI; a hook
// that answers block stops the turn before any model call). Here the launch options come from the
// real Claude launch resolution and go to the real SDK query (as openClaudeStreamJsonConnection
// hands them over), and to the kept-agent responder that answers a chat kept over a restart. A
// stand-in for the CLI process reads the hook ids the SDK registers at initialize and asks each
// UserPromptSubmit callback about a prompt with a hook_callback request, as the CLI does. The
// worker's Dispatch, the background waits that install the hold and the switch (in a temporary
// data folder) are real. BAD-2158: a chat's own /loop wakeup or scheduled prompt, held for any chat;
// the stand-in sends the command_lifecycle frame Claude Code 2.1.356 writes just before the hook.
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real switch, kept in this test's own data folder.
const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => paths.userData, getVersion: () => '1.0.0' }),
  hasAppEnvironment: () => paths.userData !== ''
}))
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { BACKGROUND_WAKE_SENDER } from '../../../shared/orchestration/mailbox/background-wake-sender'
import { claudeStructuredLaunchPart } from '../../claude/structured/launch/claude-structured-launch-resolution'
import { ClaudeKeptAgentResponder } from '../../claude/relay/claude-kept-agent-responder'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import '../../runtime/orchestration/db/attempt-outcome-projection'
import { WorkerBackgroundWaits } from '../../runtime/orchestration/workers/turn-stops/worker-background-waits'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from './pause-all-state'
import { resetForkPauseAllWorkerWakesForTests } from './pause-all-worker-wakes'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { emitClaudeStructuredSessionEvent } from '../../claude/structured/lifecycle/claude-structured-event-delivery'
import { setForkAgentGuardHeld } from '../agent-guards/agent-guards-holds'
import { forkChatSleepIdleSweep } from '../chat-sleep/chat-sleep-sweep'
import { resetForkClaudeCommandFramesForTests } from './pause-all-claude-wakeup-frames'
import { resetForkClaudeWakeupsForTests } from './pause-all-wakeup-hold'
import {
  forkPauseAllHoldsSelfWakeOf,
  resetForkPauseAllSelfWakeForTests
} from './pause-all-self-wake-hold'

// An Orca session id, as a chat worker's.
const SESSION = '33333333-3333-4333-8333-333333333333'
const NOTIFICATION = [
  '<task-notification>',
  '<task-id>task-1</task-id>',
  '<output-file>/tmp/example/tasks/task-1.output</output-file>',
  '<status>completed</status>',
  '<summary>Background command "Sleep then echo done" completed (exit code 0)</summary>',
  '</task-notification>'
].join('\n')

let root: string
let db: OrchestrationDb
let dispatchId: string
let notified: string[]

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pause-all-claude-self-wake-'))
  for (const folder of ['data', 'repo', 'agent-home']) {
    mkdirSync(join(root, folder))
  }
  writeFileSync(join(root, 'agent-home', '.claude.json'), '{}')
  paths.userData = join(root, 'data')
  resetForkPauseAllCacheForTests()
  resetForkPauseAllWorkerWakesForTests()
  resetForkPauseAllSelfWakeForTests()
  resetForkClaudeCommandFramesForTests()
  resetForkClaudeWakeupsForTests()
  setForkAgentGuardHeld([])
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'watch',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:44444444-4444-4444-8444-444444444444'
  })
  if (!isOrcaSessionId(SESSION)) {
    throw new Error('the test session id must be an Orca session id')
  }
  dispatchId = db.dispatches.createDispatchContext({
    taskId: db.tasks.createTask({ spec: 'run the long check', runId: run.id }).id,
    assigneeHandle: formatOrcaSessionAddress(SESSION),
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  }).id
  notified = []
  // The runtime's background waits install the hold, here as on the server.
  new WorkerBackgroundWaits({
    getDb: () => db,
    isWaitingForMail: () => false,
    notify: (handle) => notified.push(handle),
    readHookRow: () => null,
    getHandle: () => null,
    getProcessIncarnation: () => null,
    setTimer: () => ({ cancel: () => {} })
  })
})

afterEach(() => {
  resetForkPauseAllSelfWakeForTests()
  resetForkPauseAllWorkerWakesForTests()
  resetForkPauseAllCacheForTests()
  paths.userData = ''
  db.close()
  rmSync(root, { recursive: true, force: true })
})

function basis(): StructuredAgentLaunchBasis {
  const env = { PATH: '/usr/bin', HOME: root }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record fields a fresh chat's launch reads.
  const record = {
    sessionId: SESSION,
    provider: 'claude',
    accountHome: {
      variable: 'CLAUDE_CONFIG_DIR',
      path: join(root, 'agent-home')
    },
    providerHandleChain: [],
    location: {},
    options: {}
  } as never
  return {
    record,
    launchDirectory: async () => join(root, 'repo'),
    baseEnvironment: async () => env,
    launchEnv: () => ({}),
    environment: async () => env,
    visuals: async () => null,
    instructions: async () => null,
    toolServers: async () => SessionMcpTools.none,
    linkedSkills: async () => NO_LINKED_SKILLS,
    ownSkills: async () => [],
    linkedSkillsRefused: () => undefined,
    commandSettings: () => ({}),
    readOnly: null,
    toolFree: false
  }
}

/** The chat's launch options, from the real launch resolution. */
async function launchOptions(): Promise<Options> {
  const part = claudeStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only the account kind.
    resolveAuthPolicy: () => ({ account: 'system' }) as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stock CLI path, never run.
    resolveCommand: () => ({ command: '/opt/claude/bin/claude', prefixArgs: [] }) as never,
    hasTranscript: async () => false
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch part reads only the session id.
  const { launch } = await part(basis(), { sessionId: SESSION } as never)
  return launch.options
}

type Line = Record<string, unknown>

/** A prompt Claude submits, with what it says about where it came from. */
type Asked = string | { prompt: string; source?: string; wakeup?: string }
const promptOf = (asked: Asked): string => (typeof asked === 'string' ? asked : asked.prompt)

/** The frames around one prompt, as the chat's connection hands them to the real delivery. */
function lifecycle(asked: Asked, index: number, state: 'started' | 'completed'): Line {
  const wakeup = typeof asked === 'string' ? undefined : asked.wakeup
  return {
    type: 'command_lifecycle',
    command_uuid: `command-${index}`,
    state,
    ...(wakeup && state === 'started' ? { wakeup_source: wakeup } : {}),
    session_id: 'provider-session'
  }
}

function deliverFrame(message: Line): void {
  emitClaudeStructuredSessionEvent({
    session: null,
    event: { type: 'message', sessionId: SESSION, message },
    deps: {},
    publishChildWork: () => {}
  })
}

/** The CLI's side of one hook_callback round: its request, and the answer read back. */
function hookCallback(callbackId: string, requestId: string, asked: Asked): Line {
  const source = typeof asked === 'string' ? undefined : asked.source
  return {
    type: 'control_request',
    request_id: requestId,
    request: {
      subtype: 'hook_callback',
      callback_id: callbackId,
      tool_use_id: null,
      input: {
        session_id: 'provider-session',
        hook_event_name: 'UserPromptSubmit',
        prompt: promptOf(asked),
        ...(source ? { source } : {})
      }
    }
  }
}

/** A reader of newline-framed JSON written to `stream`, by a predicate. */
function lines(stream: PassThrough): (match: (line: Line) => boolean) => Promise<Line> {
  const seen: Line[] = []
  const waiting: {
    match: (line: Line) => boolean
    resolve: (line: Line) => void
  }[] = []
  let text = ''
  stream.on('data', (chunk: Buffer) => {
    text += chunk.toString()
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n')) {
      const line = JSON.parse(text.slice(0, at)) as Line
      text = text.slice(at + 1)
      const waiter = waiting.find((each) => each.match(line))
      if (waiter) {
        waiting.splice(waiting.indexOf(waiter), 1)
        waiter.resolve(line)
      } else {
        seen.push(line)
      }
    }
  })
  return (match) => {
    const found = seen.find(match)
    if (found) {
      seen.splice(seen.indexOf(found), 1)
      return Promise.resolve(found)
    }
    return new Promise((resolve) => waiting.push({ match, resolve }))
  }
}

const answerTo = (requestId: string) => (line: Line) =>
  line.type === 'control_response' && (line.response as Line | undefined)?.request_id === requestId

/** How Orca answers each prompt's UserPromptSubmit hooks through the real SDK: the launch's options
 *  go to query() as the stream-json connection hands them over, and the stand-in plays the CLI. */
async function askThroughSdk(prompts: readonly Asked[]): Promise<Line[]> {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough(),
    killed: false,
    exitCode: null,
    kill: () => true
  })
  const next = lines(stdin)
  const open = Promise.withResolvers<void>()
  const session = query({
    // No prompt: the input stays open until the rounds are done, as a chat's does between turns.
    prompt: {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          await open.promise
          return { done: true as const, value: undefined }
        }
      })
    },
    options: {
      ...(await launchOptions()),
      pathToClaudeCodeExecutable: '/bin/false',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SDK only writes stdin and reads stdout of this stand-in.
      spawnClaudeCodeProcess: () => child as never
    }
  })
  // The chat reads the frames, as its connection does.
  void (async () => {
    for await (const message of session) {
      deliverFrame({ ...message })
    }
  })().catch(() => {})
  try {
    const init = await next((line) => (line.request as Line | undefined)?.subtype === 'initialize')
    stdout.write(
      `${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: init.request_id, response: {} } })}\n`
    )
    const hooks = (
      init.request as {
        hooks?: Record<string, { hookCallbackIds: string[] }[]>
      }
    ).hooks
    const ids = (hooks?.UserPromptSubmit ?? []).flatMap((matcher) => matcher.hookCallbackIds)
    expect(ids.length).toBeGreaterThan(0)
    const answers: Line[] = []
    for (const [index, prompt] of prompts.entries()) {
      const answer: Line = {}
      stdout.write(`${JSON.stringify(lifecycle(prompt, index, 'started'))}\n`)
      for (const id of ids) {
        const requestId = `cli-${index}-${id}`
        stdout.write(`${JSON.stringify(hookCallback(id, requestId, prompt))}\n`)
        const reply = await next(answerTo(requestId))
        Object.assign(answer, (reply.response as Line).response)
      }
      stdout.write(`${JSON.stringify(lifecycle(prompt, index, 'completed'))}\n`)
      answers.push(answer)
    }
    return answers
  } finally {
    open.resolve()
    session.close()
  }
}

/** The same rounds answered by the kept-agent responder, which serves a chat kept over a restart. */
async function askThroughKeptAgent(prompts: readonly Asked[]): Promise<Line[]> {
  const options = await launchOptions()
  const written = new PassThrough()
  const next = lines(written)
  const responder = new ClaudeKeptAgentResponder({}, options.hooks, (line) => written.write(line))
  const ids = [
    ...Array(
      Object.values(options.hooks ?? {})
        .flat()
        .flatMap((m) => m.hooks).length
    ).keys()
  ]
  const answers: Line[] = []
  for (const [index, prompt] of prompts.entries()) {
    const answer: Line = {}
    deliverFrame(lifecycle(prompt, index, 'started'))
    for (const id of ids) {
      const requestId = `kept-${index}-${id}`
      responder.observe(hookCallback(`hook_${id}`, requestId, prompt))
      Object.assign(answer, ((await next(answerTo(requestId))).response as Line).response)
    }
    deliverFrame(lifecycle(prompt, index, 'completed'))
    answers.push(answer)
  }
  return answers
}

const blocked = (answer: Line | undefined) => answer?.decision === 'block'

const workerMail = () =>
  db.db
    .prepare('SELECT from_handle, body FROM messages WHERE to_handle = ? ORDER BY sequence')
    .all(`dispatch:${dispatchId}`)
    .map((m) => ({ from: String(m.from_handle), body: String(m.body) }))

describe.each([
  { path: 'the SDK query a launch opens', ask: askThroughSdk },
  { path: 'the responder of a kept agent', ask: askThroughKeptAgent }
])("a Claude chat worker's own turn after its background task ended, through $path", ({ ask }) => {
  it('is blocked while Pause all is on and given once, as a wake, at resume-all', async () => {
    await writeForkPauseAll(true, { by: 'test' })
    // Two tasks end while paused: both notifications wait in one held wake.
    expect((await ask([NOTIFICATION, NOTIFICATION])).map(blocked)).toEqual([true, true])
    expect(forkPauseAllHoldsSelfWakeOf(dispatchId)).toBe(true)
    expect(workerMail()).toEqual([])
    expect(notified).toEqual([])
    await writeForkPauseAll(false, { by: 'test' })
    expect(workerMail()).toEqual([
      {
        from: BACKGROUND_WAKE_SENDER,
        body: expect.stringContaining('Output file: /tmp/example/tasks/task-1.output')
      }
    ])
    expect(notified).toEqual([`dispatch:${dispatchId}`])
    expect(forkPauseAllHoldsSelfWakeOf(dispatchId)).toBe(false)
    await writeForkPauseAll(true, { by: 'test' })
    await writeForkPauseAll(false, { by: 'test' })
    expect(workerMail()).toHaveLength(1)
  })

  it('runs as before when the switch is off', async () => {
    expect((await ask([NOTIFICATION])).map(blocked)).toEqual([false])
    expect(workerMail()).toEqual([])
  })

  it("lets a person's prompt through while paused", async () => {
    await writeForkPauseAll(true, { by: 'test' })
    expect((await ask(['Please read the build log.'])).map(blocked)).toEqual([false])
  })

  it('lets a chat that runs no open Dispatch take its turn while paused', async () => {
    db.db
      .prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?')
      .run('completed', dispatchId)
    await writeForkPauseAll(true, { by: 'test' })
    expect((await ask([NOTIFICATION])).map(blocked)).toEqual([false])
  })

  describe('and a chat that is no worker, whose own wakeup comes due (BAD-2158)', () => {
    let rig: QueuedMessageTestRig
    const LOOP = { prompt: '/loop look again', wakeup: 'loop_wakeup' }
    const CRON = { prompt: 'check the deploy', wakeup: 'schedule_wakeup' }
    const keptAwake = () =>
      forkChatSleepIdleSweep(
        () => ({}),
        () => null
      ).keepAwake(SESSION)
    const turns = () => rig.dispatch.mock.calls.map(([call]) => JSON.stringify(call.body))

    beforeEach(async () => {
      db.db
        .prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?')
        .run('completed', dispatchId)
      rig = await createQueuedMessageTestRig({ sessionId: SESSION })
      setStructuredAgentSessionHost(rig.host)
    })
    afterEach(async () => {
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    })

    it('starts no turn while paused, and gets one turn that names each missed wakeup', async () => {
      await writeForkPauseAll(true, { by: 'test' })
      expect((await ask([LOOP, CRON, CRON])).map(blocked)).toEqual([true, true, true])
      expect(turns()).toEqual([])
      expect(keptAwake()).toBe(true)
      await writeForkPauseAll(false, { by: 'test' })
      await vi.waitFor(() => expect(turns()).toHaveLength(1))
      expect(turns()[0]).toContain('- Loop wakeup: /loop look again')
      expect(turns()[0]).toContain('- Scheduled prompt (2 times): check the deploy')
      await vi.waitFor(() => expect(keptAwake()).toBe(false))
    })

    it('reads the source of the hook where Claude gives one', async () => {
      await writeForkPauseAll(true, { by: 'test' })
      const asked = [
        { prompt: 'check the deploy', source: 'schedule_wakeup' },
        { prompt: 'Please read the build log.', source: 'sdk' }
      ]
      expect((await ask(asked)).map(blocked)).toEqual([true, false])
    })

    it("lets a person's message through, also one Claude joined with a wakeup", async () => {
      await writeForkPauseAll(true, { by: 'test' })
      deliverFrame(lifecycle('Please read the build log.', 90, 'started'))
      expect((await ask([LOOP])).map(blocked)).toEqual([false])
      deliverFrame(lifecycle('Please read the build log.', 90, 'completed'))
      expect((await ask(['Please read the build log.', LOOP])).map(blocked)).toEqual([false, true])
    })

    it('runs its wakeup as before when the switch is off', async () => {
      expect((await ask([LOOP])).map(blocked)).toEqual([false])
      expect(keptAwake()).toBe(false)
    })

    it('waits for an agent guard that paused the chat too', async () => {
      await writeForkPauseAll(true, { by: 'test' })
      await ask([CRON])
      setForkAgentGuardHeld([SESSION])
      await writeForkPauseAll(false, { by: 'test' })
      expect(turns()).toEqual([])
      expect(keptAwake()).toBe(true)
      setForkAgentGuardHeld([])
      await vi.waitFor(() => expect(turns()).toHaveLength(1))
    })
  })
})
