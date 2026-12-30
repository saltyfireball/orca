// BAD-1871: the mark on a pane an agent typed into lasts as long as what the agent started there. A
// person's line keeps the processes already running below the pane's shell as the agent's, and the
// marks survive a restart of the app or server for the panes that survive it. The clear rule is
// tested over a fake process table; the background job and the restart through the real runtime
// socket, its admission, forkRequireOwnerPerson and the walk, with a real shell registered as the pane
// whose background subshell (as `(sleep 60; orca ...) &` leaves) runs the owner command later.
// The macOS live check: there the registered process is /usr/bin/login and the person's shell its
// child; a login-like wrapper (bash under that name, by `exec -a`) stands in for it here.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, type ChildProcess } from 'node:child_process'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { defineMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm } from './pairing-person-gate'
import { setForkPaneMarksFile } from './pane-agent-marks-file'
import { setForkPaneProcessTable, type ProcessRow } from './pane-process-snapshot'
import { forkWatchAgentTyping } from './terminal-agent-typed-methods'
import {
  forkDropPaneMarksInMemory,
  forkForgetPaneMarks,
  forkMarkPaneAgentTyped,
  forkNoteRendererPaneInput,
  forkPaneAgentTyped,
  forkRestorePaneMarks
} from './terminal-agent-typed'
import {
  standInCliCall,
  standInJobPane,
  type StandInJobPane
} from './socket-cli-stand-in.test-fixture'

const posix = process.platform === 'linux' || process.platform === 'darwin'
// macOS names a process's start to the second; Linux to a tick.
const posixResolutionMs = process.platform === 'darwin' ? 1_100 : 150

describe('the clear rule over a fake process table', () => {
  let rows: ProcessRow[] = []
  let commands: Record<number, string> = {}
  beforeEach(() => {
    setForkPaneMarksFile(null)
    commands = {}
    setForkPaneProcessTable({
      rows: () => rows,
      started: async (pid) => rows.find((row) => row.pid === pid)?.started ?? null,
      runs: (pid) => rows.some((row) => row.pid === pid),
      command: (pid) => commands[pid] ?? null,
      resolutionMs: 0
    })
    registerPty({ ptyId: 'pty-f', worktreeId: null, sessionId: null, paneKey: null, pid: 100 })
  })
  afterEach(() => {
    setForkPaneProcessTable(null)
    setForkPaneMarksFile(undefined)
    forkForgetPaneMarks('pty-f')
    unregisterPty('pty-f')
  })

  it("keeps what ran below the shell when the person typed as the agent's, and nothing started after", async () => {
    // The shell 100 runs the agent's `(sleep 60; orca ...) &`: subshell 101 and its sleep 102.
    rows = [
      { pid: 100, ppid: 1, started: 's100' },
      { pid: 101, ppid: 100, started: 's101' },
      { pid: 102, ppid: 101, started: 's102' }
    ]
    forkMarkPaneAgentTyped('pty-f', 'an agent (claude)')
    forkNoteRendererPaneInput('pty-f', 'driving', 'ls\r')
    // The person's own command (103) runs at once.
    rows.push({ pid: 103, ppid: 100, started: 's103' })
    expect(await forkPaneAgentTyped('pty-f', [103])).toBeNull()
    // A minute later the subshell starts the owner command (104): the walk passes 101.
    rows.push({ pid: 104, ppid: 101, started: 's104' })
    expect(await forkPaneAgentTyped('pty-f', [104, 101])).toMatch(
      /^an agent \(claude\), whose process 101 still runs there/
    )
  })

  it('a reused pid is not the held process, and a pane never marked holds nothing', async () => {
    rows = [
      { pid: 100, ppid: 1, started: 's100' },
      { pid: 101, ppid: 100, started: 's101' }
    ]
    forkNoteRendererPaneInput('pty-f', 'driving', '\r')
    expect(await forkPaneAgentTyped('pty-f', [101])).toBeNull()
    forkMarkPaneAgentTyped('pty-f', 'an agent (claude)')
    forkNoteRendererPaneInput('pty-f', 'driving', '\r')
    rows[1] = { pid: 101, ppid: 100, started: 'another start' }
    expect(await forkPaneAgentTyped('pty-f', [101])).toBeNull()
  })

  const row = (pid: number, ppid: number, at: number): ProcessRow => ({
    pid,
    ppid,
    started: `s${pid}`,
    at
  })

  it("a login wrapper's shell, and what ran below it before the mark, are the person's", async () => {
    const t = Date.now()
    // The person made the pane: login 100, its shell 101, and the shell's prompt helper 102.
    commands[100] = '/usr/bin/login -flpq someone /bin/bash --noprofile -c exec -l /bin/zsh'
    rows = [row(100, 1, t - 60_000), row(101, 100, t - 59_990), row(102, 101, t - 30_000)]
    forkMarkPaneAgentTyped('pty-f', 'an agent (claude)')
    // The agent's line starts a job (103, its sleep 104) and a nested shell (105).
    rows.push(row(103, 101, t + 10), row(104, 103, t + 20), row(105, 101, t + 30))
    forkNoteRendererPaneInput('pty-f', 'driving', 'ls\r')
    // The person's own command (106) under their shell, and the prompt helper's child (107).
    rows.push(row(106, 101, t + 40), row(107, 102, t + 50))
    expect(await forkPaneAgentTyped('pty-f', [106, 101])).toBeNull()
    expect(await forkPaneAgentTyped('pty-f', [107, 102, 101])).toBeNull()
    expect(await forkPaneAgentTyped('pty-f', [108, 103, 101])).toMatch(/process 103 still runs/)
    expect(await forkPaneAgentTyped('pty-f', [109, 105, 101])).toMatch(/process 105 still runs/)
  })

  it("in a pane an agent started, all below the login wrapper's shell is the agent's but the shell", async () => {
    const t = Date.now()
    commands[100] = '/usr/bin/login -flpq someone /bin/bash'
    rows = [row(100, 1, t - 1_000), row(101, 100, t - 990), row(102, 101, t - 900)]
    forkMarkPaneAgentTyped('pty-f', 'an agent (claude)', 0)
    forkNoteRendererPaneInput('pty-f', 'driving', '\r')
    expect(await forkPaneAgentTyped('pty-f', [106, 101])).toBeNull()
    expect(await forkPaneAgentTyped('pty-f', [107, 102, 101])).toMatch(/process 102 still runs/)
  })

  it('with no wrapper, or a root renamed login later, the shell is the root and its children are jobs', async () => {
    const t = Date.now()
    // A direct shell (Linux): its first child, started at once, is the agent's job, not a shell.
    rows = [row(100, 1, t - 50), row(101, 100, t - 40)]
    forkMarkPaneAgentTyped('pty-f', 'an agent (claude)', 0)
    forkNoteRendererPaneInput('pty-f', 'driving', '\r')
    expect(await forkPaneAgentTyped('pty-f', [101])).toMatch(/process 101 still runs/)
    forkForgetPaneMarks('pty-f')
    // The agent exec'd the pane's shell as `exec -a login ...`: its job started long after the root.
    commands[100] = 'login -c (sleep 60; orca resume-all) & wait'
    rows = [row(100, 1, t - 60_000), row(101, 100, t + 10)]
    forkMarkPaneAgentTyped('pty-f', 'an agent (claude)', t)
    forkNoteRendererPaneInput('pty-f', 'driving', '\r')
    expect(await forkPaneAgentTyped('pty-f', [101])).toMatch(/process 101 still runs/)
  })
})

const METHODS = forkWatchAgentTyping([
  ...STATUS_METHODS,
  defineMethod({
    name: 'test.ownerOnly',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.object(pairingCallerReportParams()),
    handler: async (params, ctx) => {
      await forkRequireOwnerPerson(ctx, 'resume-all', params, 'Test.')
      return { done: true }
    }
  }),
  defineMethod({
    name: 'terminal.send',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.object({ terminal: z.string(), text: z.string().optional() }),
    handler: async (params) => ({ send: { handle: params.terminal, accepted: true } })
  })
])

describe.runIf(posix)('a background job an agent left in a pane', () => {
  let dir: string
  let server: OrcaRuntimeRpcServer
  const children: ChildProcess[] = []
  const panes: string[] = []

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-mark-lasts-'))
    setForkPaneMarksFile(join(dir, 'fork-pane-agent-marks.json'))
    const runtime = new OrcaRuntimeService()
    vi.spyOn(runtime.parts.records, 'resolveLiveLeafForHandle').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads ptyId only.
      (handle: string) => ({ ptyId: handle }) as never
    )
    server = new OrcaRuntimeRpcServer({
      runtime,
      methods: METHODS,
      userDataPath: dir,
      enableWebSocket: false
    })
    await server.start()
    for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
      vi.stubEnv(name, '')
    }
  })

  afterEach(async () => {
    setForkPairingPersonConfirm(null)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    for (const ptyId of panes.splice(0)) {
      forkForgetPaneMarks(ptyId)
      unregisterPty(ptyId)
    }
    for (const child of children.splice(0)) {
      child.kill('SIGKILL')
    }
    await server.stop()
    setForkPaneMarksFile(undefined)
    rmSync(dir, { recursive: true, force: true })
  })

  function socket(): { endpoint: string; authToken: string } {
    const { transports, authToken } = readRuntimeMetadata(dir)!
    return { endpoint: transports[0]!.endpoint, authToken: authToken! }
  }

  function pane(ptyId: string, loginWrapper = false): StandInJobPane {
    const { endpoint, authToken } = socket()
    const jobDir = mkdtempSync(join(dir, `${ptyId}-`))
    const shell = standInJobPane(
      endpoint,
      { id: 'owner', authToken, method: 'test.ownerOnly', params: {} },
      children,
      jobDir,
      { loginWrapper }
    )
    registerPty({ ptyId, worktreeId: null, sessionId: null, paneKey: null, pid: shell.pid })
    panes.push(ptyId)
    return shell
  }

  /** An agent's orca terminal send that submits a line in the pane (it marks the pane). */
  async function agentTypes(ptyId: string): Promise<void> {
    const { endpoint, authToken } = socket()
    const params = { terminal: ptyId, text: '(sleep 60; orca resume-all) &\r' }
    await standInCliCall('claude', endpoint, {
      id: 's',
      authToken,
      method: 'terminal.send',
      params
    })
  }

  const refused = (response: Record<string, unknown>) =>
    response.ok === false &&
    /an Orca terminal where an agent .*claude.*whose process \d+ still runs there/.test(
      (response.error as { message?: string }).message ?? ''
    )

  it("still asks a person after the person typed in that pane; the person's own command goes at once", async () => {
    const shell = pane('pty-job')
    await agentTypes('pty-job')
    await shell.startJob()
    // The person submits a line of their own in the window.
    forkNoteRendererPaneInput('pty-job', 'driving', 'ls\r')
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
    expect(refused(await shell.releaseJob())).toBe(true)
  })

  it('still asks after a restart within the minute, for a held job and for a pane still marked', async () => {
    const job = pane('pty-held')
    await agentTypes('pty-held')
    const subshell = await job.startJob()
    forkNoteRendererPaneInput('pty-held', 'driving', '\r')
    const marked = pane('pty-marked')
    await agentTypes('pty-marked')
    await vi.waitFor(() => {
      const kept = JSON.parse(readFileSync(join(dir, 'fork-pane-agent-marks.json'), 'utf8'))
      expect(kept.panes['pty-held'].held.procs.map((p: { pid: number }) => p.pid)).toContain(
        subshell
      )
      expect(kept.panes['pty-marked'].by).toMatch(/claude/)
    })
    // The app restarts: its memory is gone, and the surviving panes are registered again.
    forkDropPaneMarksInMemory()
    // BAD-2277: the marks count before the surviving panes are listed, and a new one saves them too.
    pane('pty-new')
    await agentTypes('pty-new')
    expect((await marked.run()).ok).toBe(false)
    await forkRestorePaneMarks(['pty-held', 'pty-marked', 'pty-new'], true)
    expect((await marked.run()).ok).toBe(false)
    expect(await job.run()).toMatchObject({ ok: true, result: { done: true } })
    expect(refused(await job.releaseJob())).toBe(true)
  })

  const marksFile = () => join(dir, 'fork-pane-agent-marks.json')
  const keptHeld = (ptyId: string): number[] =>
    (JSON.parse(readFileSync(marksFile(), 'utf8')).panes[ptyId]?.held?.procs ?? []).map(
      (p: { pid: number }) => p.pid
    )
  // A process started before the agent typed must read as started before it on this host's clock.
  const beforeMark = () => new Promise((resolve) => setTimeout(resolve, posixResolutionMs))

  it("behind a login wrapper, the person's own command goes after their line and the agent's job does not, also after a restart", async () => {
    const shell = pane('pty-login', true)
    const own = await shell.shellPid()
    expect(own).not.toBe(shell.pid)
    // A job the person started before the agent typed (as a prompt helper runs) is theirs.
    const personJob = await shell.startJob(1)
    await beforeMark()
    await agentTypes('pty-login')
    const agentJob = await shell.startJob(0)
    forkNoteRendererPaneInput('pty-login', 'driving', 'ls\r')
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
    await vi.waitFor(() => expect(keptHeld('pty-login')).toContain(agentJob))
    expect(keptHeld('pty-login')).not.toContain(own)
    expect(keptHeld('pty-login')).not.toContain(personJob)
    // The app restarts: the kept record is read back for the surviving pane.
    forkDropPaneMarksInMemory()
    await forkRestorePaneMarks(['pty-login'], true)
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
    expect(await shell.releaseJob(1)).toMatchObject({ ok: true, result: { done: true } })
    expect(refused(await shell.releaseJob(0))).toBe(true)
  })

  it("a record kept by a build that held the pane's shell no longer refuses the person", async () => {
    const shell = pane('pty-old', true)
    const own = await shell.shellPid()
    await agentTypes('pty-old')
    const agentJob = await shell.startJob(0)
    const started = (pid: number) =>
      process.platform === 'linux'
        ? readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')[19]!
        : execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
            encoding: 'utf8',
            env: { ...process.env, LC_ALL: 'C' }
          }).trim()
    // As the faulty build wrote it: the login wrapper's child (the shell) held with the job.
    const procs = [own, agentJob].map((pid) => ({ pid, started: started(pid) }))
    forkDropPaneMarksInMemory()
    writeFileSync(
      marksFile(),
      JSON.stringify({
        version: 1,
        panes: { 'pty-old': { held: { by: 'an agent (claude)', procs } } }
      })
    )
    await forkRestorePaneMarks(['pty-old'], true)
    expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
    await vi.waitFor(() => expect(keptHeld('pty-old')).toEqual([agentJob]))
    expect(refused(await shell.releaseJob(0))).toBe(true)
  })

  it('marks of closed panes are removed, at the close and at the restart', async () => {
    pane('pty-a')
    pane('pty-b')
    await agentTypes('pty-a')
    await agentTypes('pty-b')
    const kept = () =>
      Object.keys(JSON.parse(readFileSync(join(dir, 'fork-pane-agent-marks.json'), 'utf8')).panes)
    await vi.waitFor(() => expect(kept().sort()).toEqual(['pty-a', 'pty-b']))
    forkForgetPaneMarks('pty-a')
    await vi.waitFor(() => expect(kept()).toEqual(['pty-b']))
    // pty-b did not survive the restart.
    forkDropPaneMarksInMemory()
    await forkRestorePaneMarks([], true)
    await vi.waitFor(() => expect(kept()).toEqual([]))
  })
})
