// BAD-2107: whose each process left running in a pane is after somebody else's line there.
import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { forkHeldAfterLine, forkRunsGivenScript } from './pane-held-owners'
import {
  forkProcessesBelow,
  setForkPaneProcessTable,
  type ProcessRow
} from './pane-process-snapshot'
import { setForkPaneMarksFile } from './pane-agent-marks-file'
import { forkRunAsPaneStarter, type PaneStarterJudge } from './pane-starter-context'
import {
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
      rows: () => rows,
      started: async (pid) => `s${pid}`,
      runs: () => true,
      command: () => 'bash'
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
})

describe.runIf(process.platform === 'linux')('a real terminal', () => {
  it('tells a background job from the shell that reads the line, and from a stopped one', async () => {
    // script(1) gives bash a terminal; it leaves a job, a stopped shell and a nested shell.
    const child = spawn('script', ['-qfc', 'bash --norc --noprofile -i', '/dev/null'], {
      stdio: ['pipe', 'pipe', 'ignore']
    })
    const started: number[] = []
    try {
      let out = ''
      child.stdout.on('data', (data) => (out += data))
      const until = async (seen: RegExp): Promise<RegExpExecArray> => {
        for (let i = 0; i < 400; i++) {
          const match = seen.exec(out)
          if (match) {
            return match
          }
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        throw new Error(`not seen: ${seen} in ${out}`)
      }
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
      const reads = (pid: number) =>
        forkProcessesBelow(own).find((proc) => proc.pid === pid)?.readsLine
      expect(reads(job)).toBe(false)
      expect(reads(nested)).toBe(true)
      child.stdin.write('suspend\n')
      await until(/Stopped/)
      expect(reads(nested)).toBe(true)
      expect(reads(job)).toBe(false)
    } finally {
      for (const pid of started) {
        process.kill(pid, 'SIGKILL')
      }
      child.kill('SIGKILL')
    }
  }, 30_000)
})
