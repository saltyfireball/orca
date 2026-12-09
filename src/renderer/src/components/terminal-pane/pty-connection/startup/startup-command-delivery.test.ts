import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const pastes: string[] = []
let sent: string[] = []

vi.mock('@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler', () => ({
  waitForTerminalOutputParsed: () => Promise.resolve()
}))
vi.mock('@/lib/workspace/creation/new-workspace', () => ({ CLIENT_PLATFORM: 'darwin' }))
vi.mock('../../input/paste/terminal-paste-runtime', () => ({
  resolveTerminalPasteRuntime: () => ({})
}))
// The stub pty: a paste takes a while and its echo comes back as live output meanwhile.
vi.mock('../../input/paste/terminal-startup-command-paste', () => ({
  executeTerminalStartupCommandPaste: async ({
    command,
    transport
  }: {
    command: string
    transport: { sendInput: (data: string, kind: string) => boolean }
  }) => {
    pastes.push(command)
    transport.sendInput(command, 'launch')
    // ast-grep-ignore: test-no-real-time-wait -- 200 ms of the fake clock each test installs, not real time.
    await new Promise((resolve) => setTimeout(resolve, 200))
    return { status: 'pasted' }
  }
}))

import { bindStartupCommandDelivery } from './startup-command-delivery'

beforeEach(() => {
  vi.useFakeTimers()
  pastes.length = 0
  sent = []
})
afterEach(() => vi.useRealTimers())

function makeSession(startup: { command: string; typeOnly?: true }): ConnectPanePtySession {
  const transport = {
    getPtyId: () => 'pty-1',
    sendInput: (data: string) => {
      sent.push(data)
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery reads only these fields.
  const session = {
    disposed: false,
    transport,
    pane: { id: 1, leafId: 'leaf', terminal: {} },
    deps: { paneTransportsRef: { current: new Map([[1, transport]]) } },
    transportStreamGeneration: 1,
    startupInjectTimer: null,
    shouldDeliverStartupViaTerminalPaste: true,
    pendingStartupCommand: startup,
    armStartupDraftReadinessObservation: vi.fn(),
    releaseUnattemptedStartupDraftPasteDelivery: vi.fn()
  } as unknown as ConnectPanePtySession
  bindStartupCommandDelivery(session)
  return session
}

async function echoWhilePasting(session: ConnectPanePtySession): Promise<void> {
  session.schedulePendingStartupCommandDelivery()
  await vi.advanceTimersByTimeAsync(60)
  // Output arrives while the paste is still going: the live-data callback schedules delivery again.
  for (let i = 0; i < 3; i += 1) {
    session.schedulePendingStartupCommandDelivery()
    await vi.advanceTimersByTimeAsync(60)
  }
  await vi.advanceTimersByTimeAsync(500)
}

it('types a typed-only startup once and presses no Enter, however much output arrives meanwhile', async () => {
  const session = makeSession({ command: 'make build', typeOnly: true })
  await echoWhilePasting(session)
  expect(pastes).toEqual(['make build'])
  expect(sent).toEqual(['make build'])
  expect(session.pendingStartupCommand).toBeNull()
})

it('types a run startup once and presses Enter once', async () => {
  const session = makeSession({ command: 'make build' })
  await echoWhilePasting(session)
  expect(pastes).toEqual(['make build'])
  expect(sent).toEqual(['make build', '\r'])
})
