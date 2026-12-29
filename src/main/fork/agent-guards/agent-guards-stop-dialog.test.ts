// BAD-2095: the agent guard's stop holds its Esc while Orca's own Stop would, and presses it once the
// dialog is gone. The real engine, live ports, write guard and terminal runtime; only the PTY and the
// agent status rows are stand-ins.
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { readAgentGuardSettings } from '../../../shared/fork/agent-guards'
import {
  createDatabase,
  createRuntime,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { liveAgentGuardActPorts } from './agent-guards-act'
import { AgentGuardEngine } from './agent-guards-engine'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Ahead of any real clock, so no row reads as stale.
const AT = Date.UTC(2100, 0, 1)
const META = { kind: 'terminal' as const, agent: 'codex', title: 'Codex', worktreeId: WORKTREE_ID }
const WORKING = '\x1b]0;\u280b Codex\x07'
// More lines than Orca's blocked-text read looks back, so an answered dialog is out of its window.
const IN_TURN = [
  ...Array.from({ length: 14 }, (_, line) => `compiled module ${line}`),
  'Working (12s, esc to interrupt)'
]
const TRUST = ['Do you trust the contents of this directory?', '1. Yes, continue', '2. No, quit']

async function guardedPane(title = WORKING) {
  const db = createDatabase('orca-agent-guard-stop-')
  const row: AgentStatusIpcPayload = {
    paneKey: PANE_KEY,
    worktreeId: WORKTREE_ID,
    terminalHandle: TERMINAL_HANDLE,
    connectionId: 'ssh-1',
    agentType: 'codex',
    state: 'working',
    prompt: '',
    receivedAt: AT,
    stateStartedAt: AT
  }
  // A remote pane: its relay's foreground name is the proof the write guard asks for.
  const { runtime, write } = await createRuntime(db, {
    connectionId: 'ssh-1',
    launchAgent: 'codex',
    foregroundProcess: 'codex',
    size: { cols: 100, rows: 30 }
  })
  const rows = () => [{ ...row, updatedAt: row.receivedAt }]
  const rowsChanged: (() => void)[] = []
  const detach = runtime.attachAgentStatusStore({
    getStatusSnapshot: rows,
    getStatusSnapshotForPane: (key) => (key === PANE_KEY ? rows() : []),
    subscribeStatusRowMutations: (listener) => {
      rowsChanged.push(() => listener({ before: rows()[0], after: rows()[0] }))
      return () => {}
    },
    subscribeStatusFreshness: () => () => {}
  })
  cleanups.push(detach, () => db.close())
  await runtime.parts.queries.listTerminals()
  let sequence = 0
  const paint = async (lines: readonly string[]): Promise<void> => {
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      `\x1b[H\x1b[2J${title}${lines.join('\r\n')}`,
      ++sequence
    )
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  const engine = new AgentGuardEngine({
    ports: liveAgentGuardActPorts(() => runtime),
    records: new Map(),
    save: async () => {},
    now: () => AT,
    settings: () =>
      readAgentGuardSettings({
        forkAgentGuardSpendCapUsd: 1,
        forkAgentGuardSpendCapScope: 'all'
      }),
    spend: () => ({ totalUsd: 2, isWorker: false }),
    notify: () => {},
    changed: () => {},
    startedAt: 0
  })
  return {
    runtime,
    paint,
    engine,
    escapes: () => write.mock.calls.filter(([, data]) => data === '\x1b').length,
    writes: () => write.mock.calls.length,
    endTurn: () => {
      row.state = 'done'
      row.receivedAt = AT + 1
      rowsChanged.forEach((notify) => notify())
    }
  }
}

it('presses Esc on an agent in an ordinary turn', async () => {
  const pane = await guardedPane()
  await pane.paint(IN_TURN)
  await pane.engine.observeTerminalSpend(PANE_KEY, META)
  expect(pane.escapes()).toBe(1)
  expect(pane.engine.entries()[0]).toMatchObject({ state: 'paused' })
  expect(pane.engine.entries()[0]?.notInterrupted).toBeUndefined()
})

it('writes nothing on a trust dialog, stays marked, and stops the agent once it is gone', async () => {
  const pane = await guardedPane()
  await pane.paint(TRUST)
  await pane.engine.observeTerminalSpend(PANE_KEY, META)
  expect(pane.writes()).toBe(0)
  expect(pane.engine.entries()[0]).toMatchObject({ state: 'paused', notInterrupted: true })

  await pane.engine.owedStops.retry(PANE_KEY)
  expect(pane.writes()).toBe(0)

  await pane.paint(IN_TURN)
  await pane.engine.owedStops.retry(PANE_KEY)
  expect(pane.escapes()).toBe(1)
  expect(pane.engine.entries()[0]?.notInterrupted).toBeUndefined()
  await pane.engine.owedStops.retry(PANE_KEY)
  expect(pane.escapes()).toBe(1)
})

it('writes nothing while the terminal is unsettled', async () => {
  const pane = await guardedPane('')
  await pane.paint(['Loading'])
  expect(pane.runtime.parts.mail['admission'].refusal(PTY_ID)).toEqual({ kind: 'unsettled' })
  await pane.engine.observeTerminalSpend(PANE_KEY, META)
  expect(pane.writes()).toBe(0)
  expect(pane.engine.owedStops.has(PANE_KEY)).toBe(true)
})

it('gives the stop up when the turn ends or the pause is lifted first', async () => {
  for (const end of ['turn', 'prompt', 'resume'] as const) {
    const pane = await guardedPane()
    await pane.paint(TRUST)
    await pane.engine.observeTerminalSpend(PANE_KEY, META)
    if (end === 'turn') {
      pane.endTurn()
    } else if (end === 'prompt') {
      pane.engine.owedStops.noteHook(PANE_KEY, 'UserPromptSubmit')
    } else {
      await pane.engine.resume(PANE_KEY)
    }
    await pane.paint(IN_TURN)
    await pane.engine.owedStops.retry(PANE_KEY)
    expect(pane.writes()).toBe(0)
    expect(pane.engine.owedStops.has(PANE_KEY)).toBe(false)
  }
})
