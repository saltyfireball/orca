// BAD-2122: limit resume's Esc for Codex's switch-model question looks at the screen again right
// before the write. The real sweep, ports, write guard and terminal runtime; only the PTY is a
// stand-in, and the foreground read is where the screen changes between the sweep's look and the key.
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { readLimitResumeSettings } from '../../../shared/fork/limit-resume'
import {
  createDatabase,
  createRuntime,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  WORKTREE_ID
} from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { liveLimitResumePorts } from './limit-resume-host'
import { LimitResumeSweep } from './limit-resume-sweep'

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

const SWITCH = [
  'Approaching rate limits',
  'Switch to a smaller model for lower credit usage?',
  '1. Switch to the smaller model',
  '2. Keep current model',
  '3. Keep current model (never show again)',
  'Press enter to confirm or esc to go back'
]
const APPROVAL = [
  'Would you like to run the following command?',
  '$ rm -rf build',
  '1. Yes, proceed (y)',
  '2. No, and tell Codex what to do differently (esc)',
  'Press enter to confirm or esc to cancel'
]

async function codexPane() {
  const db = createDatabase('orca-limit-switch-')
  cleanups.push(() => db.close())
  let duringProof: () => Promise<void> = async () => {}
  const { runtime, write } = await createRuntime(db, {
    connectionId: 'ssh-1',
    launchAgent: 'codex',
    foregroundProcess: async () => {
      await duringProof()
      return 'codex'
    },
    size: { cols: 100, rows: 30 }
  })
  await runtime.parts.queries.listTerminals()
  let sequence = 0
  const paint = async (lines: readonly string[]): Promise<void> => {
    runtime.parts.ingestion.onPtyData(PTY_ID, `\x1b[H\x1b[2J${lines.join('\r\n')}`, ++sequence)
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  const row = {
    paneKey: PANE_KEY,
    worktreeId: WORKTREE_ID,
    agent: 'codex',
    title: 'Codex',
    working: false,
    updatedAt: 1
  }
  const sweep = new LimitResumeSweep({
    ports: liveLimitResumePorts(
      () => runtime,
      async () => [row]
    ),
    memos: new Map(),
    saveMemos: async () => {},
    now: () => 10
  })
  return {
    runtime,
    paint,
    write,
    pass: () => sweep.pass(readLimitResumeSettings({})),
    whileProving: (act: () => Promise<void>) => (duringProof = act)
  }
}

it('presses Esc while the switch question shows', async () => {
  const pane = await codexPane()
  await pane.paint(SWITCH)
  await pane.pass()
  expect(pane.write.mock.calls.map(([, data]) => data)).toEqual(['\x1b'])
})

it('sends nothing when an approval took its place before the key, and tries again later', async () => {
  const pane = await codexPane()
  await pane.paint(SWITCH)
  pane.whileProving(() => pane.paint(APPROVAL))
  await pane.pass()
  await pane.pass()
  expect(pane.write).not.toHaveBeenCalled()

  pane.whileProving(async () => {})
  await pane.paint(SWITCH)
  await pane.pass()
  expect(pane.write.mock.calls.map(([, data]) => data)).toEqual(['\x1b'])
})

it('sends nothing when the screen cannot be read before the key', async () => {
  const pane = await codexPane()
  await pane.paint(SWITCH)
  pane.whileProving(async () => {
    vi.spyOn(pane.runtime.parts.queries, 'readTerminal').mockRejectedValue(new Error('gone'))
  })
  await pane.pass()
  expect(pane.write).not.toHaveBeenCalled()
})
