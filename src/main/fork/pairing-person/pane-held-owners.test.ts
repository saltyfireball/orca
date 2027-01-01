// BAD-2107: whose each process left running in a pane is after somebody else's line there.
import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import {
  FORK_TYPIST_PENDING,
  forkHeldAfterLine,
  forkRunsGivenScript,
  type PaneAgent
} from './pane-held-owners'
import {
  forkProcessesBelow,
  setForkPaneProcessTable,
  type ProcessRow
} from './pane-process-snapshot'
import { setForkPaneMarksFile } from './pane-agent-marks-file'
import { forkRunAsPaneStarter, type PaneStarterJudge } from './pane-starter-context'
import {
  forkClearPaneAgentTyped,
  forkForgetPaneMarks,
  forkMarkPaneAgentTyped,
  forkNoteRuntimePaneWrite,
  forkPaneAgentMark
} from './terminal-agent-typed'

const wren = { by: 'agent Wren', chat: 'wren' }
const finch = { by: 'agent Finch', chat: 'finch' }

describe('the held processes after a line', () => {
  it("keep their agents, but one that may run the line becomes the typing agent's", () => {
    const job = { pid: 1, started: 'a' }
    const below = [
      { ...job, readsLine: false },
      { pid: 2, started: 'b', readsLine: true }
    ]
    const byFinch = forkHeldAfterLine([], below, wren, finch)
    expect(byFinch).toEqual([
      { ...job, ...wren },
      { pid: 2, started: 'b', ...finch }
    ])
    // A person's line hands nothing over, and a line with nothing read hands all to its agent.
    expect(forkHeldAfterLine(byFinch, below, undefined, null)).toEqual(byFinch)
    expect(forkHeldAfterLine([{ ...job, ...wren }], null, wren, finch)).toEqual([
      { ...job, ...finch }
    ])
    // Another process under a reused id is the last agent's, not the first one's.
    const reused = [{ pid: 1, started: 'c', readsLine: false }]
    expect(forkHeldAfterLine(byFinch.slice(0, 1), reused, finch, wren)).toEqual([
      { pid: 1, started: 'c', ...finch }
    ])
  })

  it.each([
    ['bash ./watch.sh', true],
    ['/usr/bin/python3.12 job.py', true],
    ['sh -c sleep 60', true],
    ['-zsh', false],
    ['bash -i', false],
    ['node', false],
    ['vim notes.txt', false],
    ['ssh host', false],
    [null, false]
  ])('%s runs a given script: %s', (command, runs) => {
    expect(forkRunsGivenScript(command)).toBe(runs)
  })
})

describe('a pane two agents type in', () => {
  const row = (pid: number, ppid: number, foreground: boolean): ProcessRow => ({
    pid,
    ppid,
    started: `s${pid}`,
    foreground
  })
  afterEach(() => {
    setForkPaneProcessTable(null)
    setForkPaneMarksFile(undefined)
    forkForgetPaneMarks('pty-two')
    unregisterPty('pty-two')
  })

  it('gives a shell waiting for its own foreground command to the agent that types ahead', async () => {
    // Wren left a nested shell (101) running sleep (102), and a job (103).
    const rows = [
      row(100, 1, false),
      row(101, 100, false),
      row(102, 101, true),
      row(103, 100, false)
    ]
    setForkPaneMarksFile(null)
    setForkPaneProcessTable({
      rows: async () => [...rows],
      started: async (pid) => `s${pid}`,
      runs: () => true,
      command: async () => 'bash'
    })
    registerPty({ ptyId: 'pty-two', worktreeId: null, sessionId: null, paneKey: null, pid: 100 })
    forkMarkPaneAgentTyped('pty-two', wren.by, 0, wren.chat)
    // The writer notes a line once its caller is judged.
    const noted = () => new Promise((resolve) => setImmediate(resolve))
    // Finch's line comes through the runtime's writer, as the tmux shim's does.
    const judge: PaneStarterJudge = Object.assign(async () => finch.by, { chat: finch.chat })
    forkRunAsPaneStarter(judge, () => forkNoteRuntimePaneWrite('pty-two', 'driving', 'ls\r'))
    await noted()
    const chatAt = async (...path: number[]) => (await forkPaneAgentMark('pty-two', path))?.chat
    expect(await chatAt(105)).toBe('finch')
    expect(await chatAt(105, 101)).toBe('finch')
    expect(await chatAt(105, 103)).toBe('wren')
    // An escape key is not looked at: what Wren left is no longer taken as Wren's.
    forkRunAsPaneStarter(judge, () => forkNoteRuntimePaneWrite('pty-two', 'driving', '\x1ba'))
    await noted()
    expect(await chatAt(105, 103)).toBe('finch')
  })

  // BAD-2277: the order the lines were typed in counts, not the order their typists are found out.
  function twoLines() {
    const rows = [{ ...row(100, 1, false), at: 0 }]
    setForkPaneMarksFile(null)
    setForkPaneProcessTable({
      rows: async () => [...rows],
      started: async (pid) => `s${pid}`,
      runs: () => true,
      command: async () => 'bash'
    })
    registerPty({ ptyId: 'pty-two', worktreeId: null, sessionId: null, paneKey: null, pid: 100 })
    const typed = (agent: PaneAgent, read: () => Promise<string | null>) =>
      forkRunAsPaneStarter(Object.assign(read, { chat: agent.chat }), () =>
        forkNoteRuntimePaneWrite('pty-two', 'driving', 'ls\r')
      )
    const chatAt = async (...path: number[]) => (await forkPaneAgentMark('pty-two', path))?.chat
    return { rows, typed, chatAt }
  }

  it("keeps an agent's command its own when the next agent is known first", async () => {
    const { rows, typed, chatAt } = twoLines()
    forkMarkPaneAgentTyped('pty-two', wren.by, 0, wren.chat)
    const finchKnown = Promise.withResolvers<string | null>()
    typed(finch, () => finchKnown.promise)
    rows.push({ ...row(104, 100, false), at: Date.now() + 5_000 })
    forkMarkPaneAgentTyped('pty-two', wren.by, Date.now(), wren.chat)
    finchKnown.resolve(finch.by)
    expect(await chatAt(105, 104)).toBe('finch')
    expect(await chatAt(105)).toBe('wren')
  })

  it('refuses for certain once a typist stays unknown, and a judgment never waits for its own line', async () => {
    const { typed, chatAt } = twoLines()
    forkMarkPaneAgentTyped('pty-two', wren.by, 0, wren.chat)
    const seen: unknown[] = []
    typed(finch, async () => {
      seen.push(await chatAt(105))
      return finch.by
    })
    expect(await chatAt(105)).toBe('finch')
    expect(seen).toEqual(['wren'])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      typed(wren, () => new Promise(() => {}))
      const asked = forkPaneAgentMark('pty-two', [105])
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await asked).toMatchObject(FORK_TYPIST_PENDING)
      // A line nobody can be found for is no chat's from then on, until the next one.
      await vi.advanceTimersByTimeAsync(25_000)
      expect(await chatAt(105)).toBeNull()
      forkMarkPaneAgentTyped('pty-two', wren.by, Date.now(), wren.chat)
      expect(await chatAt(105)).toBe('wren')
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives a shell held since an earlier line to each agent that types at it', async () => {
    const { rows, chatAt } = twoLines()
    rows.push({ ...row(101, 100, true), at: 1_000 })
    forkMarkPaneAgentTyped('pty-two', wren.by, 0, wren.chat)
    forkClearPaneAgentTyped('pty-two')
    forkMarkPaneAgentTyped('pty-two', finch.by, 5_000, finch.chat)
    forkMarkPaneAgentTyped('pty-two', wren.by, 6_000, wren.chat)
    expect(await chatAt(105, 101)).toBe('wren')
  })
})

describe.runIf(process.platform === 'linux')('a real terminal', () => {
  // A real shell prompts four times, each slow on a loaded machine.
  it('tells a background job from the shell that reads the line, and from a stopped one', async () => {
    // script(1) gives bash a terminal; it leaves a job, a stopped shell and a nested shell.
    const child = spawn('script', ['-qfc', 'bash --norc --noprofile -i', '/dev/null'], {
      stdio: ['pipe', 'pipe', 'ignore']
    })
    const started: number[] = []
    try {
      let out = ''
      child.stdout.on('data', (data) => (out += data))
      const until = (seen: RegExp): Promise<RegExpExecArray> =>
        vi.waitFor(
          () => {
            const match = seen.exec(out)
            expect(match, out).not.toBeNull()
            return match!
          },
          { timeout: 10_000 }
        )
      child.stdin.write('echo own=$$.\n')
      const own = Number((await until(/own=(\d+)\./))[1])
      started.push(own)
      child.stdin.write('(sleep 30; :) & echo job=$!.\n')
      const job = Number((await until(/job=(\d+)\./))[1])
      started.unshift(job)
      child.stdin.write('bash --norc --noprofile -i\n')
      child.stdin.write('echo nested=$$.\n')
      const nested = Number((await until(/nested=(\d+)\./))[1])
      started.unshift(nested)
      const reads = async (pid: number) =>
        (await forkProcessesBelow(own))?.find((proc) => proc.pid === pid)?.readsLine
      expect(await reads(job)).toBe(false)
      expect(await reads(nested)).toBe(true)
      child.stdin.write('suspend\n')
      await until(/Stopped/)
      expect(await reads(nested)).toBe(true)
      expect(await reads(job)).toBe(false)
    } finally {
      for (const pid of started) {
        process.kill(pid, 'SIGKILL')
      }
      child.kill('SIGKILL')
    }
  }, 30_000)
})
