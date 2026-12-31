// BAD-2303: a delete the guard refused in an agent's own shell does not run from a plain terminal the
// agent types it into. Through the real dispatcher, the real terminal.send and its watch, the process
// walk (over a made-up process table), the real guard and the bytes that reach the terminal.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import {
  createRuntime,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { TERMINAL_METHODS } from '../../runtime/rpc/methods/terminal/terminal'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'
import {
  forkForgetPaneMarks,
  forkNoteRendererPaneInput
} from '../pairing-person/terminal-agent-typed'
import { listCommandGuardAudit } from './command-guards-audit'
import { startForkCommandGuards, stopForkCommandGuards } from './command-guards-live'
import { typeInto } from './typed-lines'

vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const CLI = 900_101
const SHELL = 900_102
const AGENT = 900_103
/** The shell of the terminal the agent, or the person, works in. */
const OWN_PANE = 900_104

let root: string
let settings: Record<string, unknown>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'typed-lines-'))
  mkdirSync(join(root, 'agent-work'))
  settings = {}
  startForkCommandGuards({
    parts: { host: { requireStore: () => ({ getSettings: () => settings, getRepos: () => [] }) } }
  })
})
afterEach(() => {
  setForkCallerProcessRead(null)
  forkForgetPaneMarks(PTY_ID)
  unregisterPty('own-pane')
  stopForkCommandGuards(0)
  for (const folder of [root, ...temporaryDirectories.splice(0)]) {
    rmSync(folder, { recursive: true, force: true })
  }
})

type Pane = Parameters<typeof createRuntime>[1] & { cwd?: string }

/** The terminal typed into: a shell in /tmp/mailbox unless `pane` says otherwise. */
async function terminal(pane: Pane = {}) {
  const { runtime, write } = await createRuntime(null, {
    launchAgent: null,
    foregroundProcess: 'bash',
    ...pane
  })
  if (pane.cwd) {
    vi.spyOn(runtime.parts.queries, 'resolveTerminalCwd').mockResolvedValue(pane.cwd)
  }
  const rpc = new RpcDispatcher({ runtime, methods: TERMINAL_METHODS })
  const send = async (
    params: { text?: string; enter?: boolean; interrupt?: boolean },
    caller: RpcCallerIdentity = { kind: 'local-cli' }
  ) => {
    const reply = await rpc.dispatch(
      {
        id: '1',
        authToken: 't',
        method: 'terminal.send',
        params: { terminal: TERMINAL_HANDLE, ...params }
      },
      { caller, forkSocketCallerPid: CLI, forkSocketPeerPid: async () => CLI }
    )
    return reply.ok ? 'sent' : reply.error
  }
  const typed = () => write.mock.calls.map((args: unknown[]) => args[1]).join('')
  return { send, typed }
}

/** The CLI runs below an agent, or straight in a person's shell, in a terminal of `folder`. */
function calledBy(who: 'agent' | 'person', folder = join(root, 'agent-work')): void {
  registerPty({
    ptyId: 'own-pane',
    worktreeId: `repo-own::${folder}`,
    sessionId: null,
    paneKey: null,
    pid: OWN_PANE
  })
  const parents: Record<number, number> =
    who === 'agent'
      ? { [CLI]: SHELL, [SHELL]: AGENT, [AGENT]: OWN_PANE, [OWN_PANE]: process.pid }
      : { [CLI]: OWN_PANE, [OWN_PANE]: process.pid }
  setForkCallerProcessRead(async (pid) =>
    parents[pid] === undefined
      ? null
      : { ppid: parents[pid], command: pid === AGENT ? 'claude' : `program-${pid}` }
  )
}

const refused = (rule: string) => ({
  code: 'command_guard_refused',
  message: expect.stringMatching(
    new RegExp(`^Blocked by Orca's command guard \\(${rule}\\): .*Nothing was typed`)
  )
})
const OUTSIDE = 'rm -rf /srv/other/data'

describe('a line an agent types into a plain terminal', () => {
  it('is refused as in its own shell, with nothing typed, and audited', async () => {
    const pane = await terminal()
    calledBy('agent')
    expect(await pane.send({ text: OUTSIDE, enter: true })).toMatchObject(
      refused('delete-outside-workspace')
    )
    expect(await pane.send({ text: `${OUTSIDE}\n` })).toMatchObject(
      refused('delete-outside-workspace')
    )
    expect(await pane.send({ text: 'git push --force', enter: true })).toMatchObject(
      refused('force-push')
    )
    expect(pane.typed()).toBe('')
    expect(listCommandGuardAudit(1)[0]).toMatchObject({
      agent: 'terminal send',
      rule: 'force-push',
      command: 'git push --force'
    })
    expect(await pane.send({ text: 'npm test', enter: true })).toBe('sent')
    expect(pane.typed()).toBe('npm test\r')
  })

  it('is judged whole when it comes in parts', async () => {
    const pane = await terminal()
    calledBy('agent')
    expect(await pane.send({ text: 'rm -rf ' })).toBe('sent')
    expect(await pane.send({ text: '/srv/other/data' })).toBe('sent')
    const left = await pane.send({ enter: true })
    expect(left).toMatchObject(refused('delete-outside-workspace'))
    expect(left).toMatchObject({ message: expect.stringContaining('--interrupt') })
    // The line is still there: the next text would only be added to it.
    expect(await pane.send({ text: ' && ls', enter: true })).toMatchObject(
      refused('delete-outside-workspace')
    )
    expect(await pane.send({ interrupt: true })).toBe('sent')
    expect(await pane.send({ text: 'ls', enter: true })).toBe('sent')
    expect(pane.typed()).toBe('rm -rf /srv/other/data\x03ls\r')
  })

  it('starts anew after the person submitted what was there', async () => {
    const pane = await terminal()
    calledBy('agent')
    await pane.send({ text: 'echo rm -rf /srv/other/data; rm -rf ' })
    forkNoteRendererPaneInput(PTY_ID, 'driving', '\r')
    expect(await pane.send({ text: '/srv/x', enter: true })).toBe('sent')
  })

  it("follows the agent's own workspace and the folder the terminal is in", async () => {
    const own = join(root, 'agent-work')
    settings = { forkCommandGuardAllowTempDeletes: false }
    calledBy('agent', own)
    const there = await terminal({ cwd: '/tmp/mailbox' })
    expect(await there.send({ text: 'rm -rf build', enter: true })).toMatchObject(
      refused('delete-outside-workspace')
    )
    const here = await terminal({ cwd: own })
    expect(await here.send({ text: 'rm -rf build', enter: true })).toBe('sent')
  })

  it('goes when the guards or that rule are off', async () => {
    const pane = await terminal()
    calledBy('agent')
    settings = { forkCommandGuardDisabledRules: 'delete-outside-workspace' }
    expect(await pane.send({ text: OUTSIDE, enter: true })).toBe('sent')
    settings = { forkCommandGuards: false }
    expect(await pane.send({ text: OUTSIDE, enter: true })).toBe('sent')
  })
})

describe('what goes through as before', () => {
  it("a person's own send, from their shell or their window", async () => {
    const pane = await terminal()
    calledBy('person')
    expect(await pane.send({ text: OUTSIDE, enter: true })).toBe('sent')
    calledBy('agent')
    expect(await pane.send({ text: OUTSIDE, enter: true }, { kind: 'desktop' })).toBe('sent')
  })

  it.each<[string, Pane]>([
    ['an agent at work', { launchAgent: 'claude', foregroundProcess: 'claude' }],
    ['an agent started by hand', { foregroundProcess: 'codex' }],
    ['a terminal on an SSH host', { connectionId: 'ssh-1' }],
    ['a terminal in WSL', { isWsl: true }],
    ['an ssh login', { foregroundProcess: 'ssh' }],
    ['a program that cannot be told', { foregroundProcess: async () => null }]
  ])('text for %s that names a delete', async (_name, setup) => {
    const pane = await terminal(setup)
    calledBy('agent')
    const reply = await pane.send({ text: `Never run ${OUTSIDE}; ${OUTSIDE}`, enter: true })
    expect(reply).not.toMatchObject({ code: 'command_guard_refused' })
    expect(pane.typed()).toContain(OUTSIDE)
  })
})

describe('typeInto', () => {
  it.each([
    ['', 'ls', null, 'ls'],
    ['ls', '\r', 'ls', ''],
    ['', 'cd x\nrm y', 'cd x', 'rm y'],
    ['', 'cd x\nrm y\r', 'cd x\nrm y', ''],
    ['rm x', '\x15ls\r', 'ls', ''],
    ['rm x', '\x03', null, ''],
    ['rm xy', '\x7f\r', 'rm x', ''],
    ['rm x y', '\x17z\x0f', 'rm x z', ''],
    ['', '\x1b[200~rm x\x1b[201~\r', 'rm x', '']
  ])('%j then %j', (line, text, submitted, left) => {
    expect(typeInto(line, text)).toEqual({ submitted, left })
  })
})
