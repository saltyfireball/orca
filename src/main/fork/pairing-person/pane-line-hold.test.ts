// BAD-2383: a person's line in a pane an agent typed into waits for the process read without holding
// the main thread, and no key overtakes it. Through upstream's own key handler.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  driveWrite,
  setupDriverWriteHarness
} from '../../ipc/pty/delivery/pty-window-holder-test-harness'
import { writePtyFromRuntimeController } from '../../ipc/pty/runtime/runtime-pty-write'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { setForkPaneMarksFile } from './pane-agent-marks-file'
import {
  forkParseDarwinRows,
  setForkPaneProcessTable,
  type ProcessRow
} from './pane-process-snapshot'
import {
  forkForgetPaneMarks,
  forkMarkPaneAgentTyped,
  forkPaneAgentTyped,
  forkRunAsPaneStarter
} from './terminal-agent-typed'

const PTY = 'pty-hold'
const AGENT = 'an agent (claude)'
const rows: ProcessRow[] = [
  { pid: 100, ppid: 1, started: 's100' },
  { pid: 101, ppid: 100, started: 's101' }
]
let harness: ReturnType<typeof setupDriverWriteHarness>

function table(read: () => Promise<ProcessRow[]>): void {
  setForkPaneProcessTable({
    rows: read,
    started: async (pid) => `s${pid}`,
    runs: () => true,
    resolutionMs: 0
  })
}

const key = (data: string): void =>
  harness.ipc.emitFrom(harness.main.webContents, 'pty:write', driveWrite(PTY, data))
const written = (): string => harness.fakeProvider.writes.map(({ data }) => data).join('')

beforeEach(async () => {
  setForkPaneMarksFile(null)
  harness = setupDriverWriteHarness(PTY, 'desktop')
  registerPty({ ptyId: PTY, worktreeId: null, sessionId: null, paneKey: null, pid: 100 })
  table(async () => rows)
})
afterEach(() => {
  vi.useRealTimers()
  setForkPaneProcessTable(null)
  forkForgetPaneMarks(PTY)
  setForkPaneMarksFile(undefined)
  unregisterPty(PTY)
  harness.cleanup()
})

it('writes the line only once the read is done, the next keys after it, and never waits in a pane no agent touched', async () => {
  key('ls\r')
  expect(written()).toBe('ls\r')
  await forkMarkPaneAgentTyped(PTY, AGENT)
  const read = Promise.withResolvers<ProcessRow[]>()
  table(() => read.promise)
  key('a')
  key('b\r')
  key('c')
  await new Promise((resolve) => setImmediate(resolve))
  expect(written()).toBe('ls\ra')
  read.resolve(rows)
  await vi.waitFor(() => expect(written()).toBe('ls\rab\rc'))
  expect(await forkPaneAgentTyped(PTY, [102])).toBeNull()
  expect(await forkPaneAgentTyped(PTY, [102, 101])).toMatch(/whose process 101 still runs/)
})

it.each([
  ['never answers', () => new Promise<ProcessRow[]>(() => {})],
  ['fails', () => Promise.reject(new Error('ps'))]
])("writes the line and leaves the pane the agent's when the read %s", async (_name, read) => {
  await forkMarkPaneAgentTyped(PTY, AGENT)
  table(read)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  key('ls\r')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(written()).toBe('ls\r')
  expect(await forkPaneAgentTyped(PTY, [102])).toBe(AGENT)
  // The next line that can be looked at makes it theirs.
  table(async () => rows)
  key('ls\r')
  await vi.advanceTimersByTimeAsync(0)
  expect(await forkPaneAgentTyped(PTY, [102])).toBeNull()
})

it('holds a line typed from a phone or another window the same way', async () => {
  await forkMarkPaneAgentTyped(PTY, AGENT)
  const read = Promise.withResolvers<ProcessRow[]>()
  table(() => read.promise)
  const { pendingHeldInputWriteByPty } = harness.session
  const person = Object.assign(async () => null, { chat: null })
  const write = (data: string): boolean =>
    forkRunAsPaneStarter(person, () =>
      writePtyFromRuntimeController({ pendingHeldInputWriteByPty }, PTY, data, 'driving')
    )
  write('b\r')
  write('c')
  await new Promise((resolve) => setImmediate(resolve))
  expect(written()).toBe('')
  read.resolve(rows)
  await vi.waitFor(() => expect(written()).toBe('b\rc'))
  expect(await forkPaneAgentTyped(PTY, [102])).toBeNull()
})

it("reads macOS's one process list with each command line", () => {
  const text = [
    '  501     1   501   777 Ss   Fri Jan  1 13:20:00 2027     /usr/bin/login -flpq someone /bin/bash',
    '  502   501   777   777 S+   Fri Jan  1 13:20:01 2027     bash -c sleep 60; orca resume-all',
    '  503   501   503     0 Z    Fri Jan  1 13:20:02 2027     '
  ].join('\n')
  expect(forkParseDarwinRows(text)).toMatchObject([
    { pid: 501, ppid: 1, foreground: false, command: '/usr/bin/login -flpq someone /bin/bash' },
    {
      pid: 502,
      ppid: 501,
      started: 'Fri Jan  1 13:20:01 2027',
      at: new Date(2027, 0, 1, 13, 20, 1).getTime(),
      foreground: true,
      command: 'bash -c sleep 60; orca resume-all'
    },
    { pid: 503, ppid: 501, foreground: false }
  ])
})
