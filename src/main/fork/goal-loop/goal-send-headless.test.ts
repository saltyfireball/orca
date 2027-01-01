// BAD-682: the goal loop's send to a terminal agent on a runtime with no window (`orca serve`).
// The real headless runtime and its real PTY wiring start a stand-in agent (a program named
// `claude` that takes lines at a prompt and reports no status of its own); the loop's real send
// and the real idle-recovery ports write to it. Before the fix a terminal this process never saw
// change status live was refused as "unverified" and the text was never typed.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  idleRecoveryChatPort,
  idleRecoveryTerminalPort,
  type IdleRecoveryPorts
} from '../idle-recovery/idle-recovery-ports'
import { sendGoalText } from './goal-send'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const AGENT_SOURCE = `process.stdout.write('> ')
process.stdin.on('data', (d) => process.stdout.write('got: ' + String(d).trim() + '\\r\\n> '))
setInterval(() => {}, 1000)
`

const started: number[] = []
let work = ''
let home = ''

beforeEach(() => {
  // Opening a terminal installs Orca's Pi extension and OpenCode plugin in the home folder.
  home = mkdtempSync(join(tmpdir(), 'goal-send-home-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  // BAD-2346: GitHub's Linux image sets this to the real ~/.config, and OpenCode's folder follows it.
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  testState.dir = mkdtempSync(join(tmpdir(), 'goal-send-data-'))
  work = mkdtempSync(join(tmpdir(), 'goal-send-work-'))
  writeFileSync(join(work, 'agent.js'), AGENT_SOURCE)
})

afterEach(async () => {
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid)
    } catch {
      // Already gone.
    }
  }
  // The PTY IPC session is process-wide since v1.4.310; each test's runtime installs its own.
  const { disposePtyIpc } = await import('../../ipc/pty/register-handlers')
  disposePtyIpc()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

async function headlessRuntime() {
  const store = createStore()
  store.addRepo({
    id: 'r1',
    path: work,
    displayName: 'demo',
    badgeColor: '#fff',
    addedAt: 1,
    kind: 'folder'
  } as never)
  const { OrcaRuntimeService } = await import('../../runtime/orca-runtime')
  const { registerHeadlessPtyRuntime } = await import('../../ipc/pty/register-headless-runtime')
  const runtime = new OrcaRuntimeService(store as never)
  await registerHeadlessPtyRuntime(
    runtime,
    undefined,
    () => store.getSettings() as never,
    undefined,
    store as never
  )
  runtime.parts.crew.setOrchestrationDb(new OrchestrationDb(':memory:'))
  return runtime
}

type Created = { paneKey: string; processId: number; handle: string }

/** A terminal on the headless runtime; `command` runs in it, or the shell stays at its prompt. */
async function openTerminal(
  runtime: Awaited<ReturnType<typeof headlessRuntime>>,
  command?: string
): Promise<Created> {
  const made = (await runtime.parts.launches.createTerminal(
    `id:r1::${work}`,
    command ? { command } : {}
  )) as unknown as Created
  started.push(made.processId)
  // The agent runs a Run's coordinator, so its terminal is a mailbox terminal, as a launched one is.
  runtime.parts.orchestration.getOrchestrationDb().runs.createRun({
    objective: 'goal',
    coordinatorHandle: made.handle,
    coordinatorPaneKey: made.paneKey as never
  })
  return made
}

async function screenOf(
  runtime: Awaited<ReturnType<typeof headlessRuntime>>,
  handle: string,
  until: RegExp
): Promise<string> {
  let text = ''
  await vi.waitFor(
    async () => {
      const read = await runtime.parts.queries.readTerminal(handle, { screen: true, limit: 40 })
      text = read.tail.join('\n')
      expect(text).toMatch(until)
    },
    { timeout: 10_000, interval: 250 }
  )
  return text
}

// No key is typed in either terminal, so any time before the send serves as the idle start.
const IDLE_SINCE = 1_000

function portsFor(runtime: Awaited<ReturnType<typeof headlessRuntime>>): IdleRecoveryPorts {
  return {
    chat: idleRecoveryChatPort(() => null),
    terminal: idleRecoveryTerminalPort(() => runtime)
  }
}

describe('the goal loop sends to a terminal agent on a headless runtime', () => {
  // Starts the real headless runtime and a stand-in agent in a real PTY.
  it('types the continue text into an idle agent whose status was never seen change live', async () => {
    const runtime = await headlessRuntime()
    const agent = await openTerminal(
      runtime,
      `exec -a claude "${process.execPath}" "${join(work, 'agent.js')}"`
    )
    // The screen drops the trailing space of the "> " prompt.
    await screenOf(runtime, agent.handle, /^>\s*$/m)

    const taken = await sendGoalText(
      { chatId: agent.paneKey, kind: 'terminal', agent: 'claude', idleSince: IDLE_SINCE },
      'The check failed: done.txt is missing. Keep going.',
      portsFor(runtime)
    )

    expect(taken).toBe(true)
    expect(await screenOf(runtime, agent.handle, /got: The check failed/)).toContain(
      'got: The check failed: done.txt is missing. Keep going.'
    )
  }, 60_000)

  // Starts the real headless runtime and a stand-in agent in a real PTY.
  it('still types nothing into a terminal where a shell, not the agent, is in front', async () => {
    const runtime = await headlessRuntime()
    const shell = await openTerminal(runtime)
    // The shell is in front once it has drawn its prompt.
    await screenOf(runtime, shell.handle, /\S/)

    const taken = await sendGoalText(
      { chatId: shell.paneKey, kind: 'terminal', agent: 'claude', idleSince: IDLE_SINCE },
      'echo should-not-run-1234',
      portsFor(runtime)
    )

    expect(taken).toBe(false)
    // ast-grep-ignore: test-no-real-time-wait -- gives a stray write time to echo; nothing signals none.
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const read = await runtime.parts.queries.readTerminal(shell.handle, { screen: true, limit: 40 })
    expect(read.tail.join('\n')).not.toContain('should-not-run-1234')
  }, 60_000)
})
