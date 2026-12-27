// BAD-1731: an agent that clears its markers (`env -u CLAUDECODE ... orca`) is still an agent. The
// orca CLI sends its process id over the runtime socket and the host reads who started it. Through
// the real runtime socket, its admission, the dispatcher and forkRequireOwnerPerson; the agent is a
// real process named claude (`exec -a`), the person a plain shell. Since BAD-1761 the stand-in CLI
// is a node process that connects to the socket itself, as the host walks from the socket's peer.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { defineMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { RuntimeClient } from '../../../cli/runtime/client'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import {
  forkCallerProcessAgent,
  setForkCallerProcessRead,
  type CallerProcess
} from './caller-process-tree'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { setForkSocketPeerPidRead } from './socket-peer-pid'
import {
  idleProcessUnder,
  standInCliCall,
  standInOrphanCliCall,
  standInOrphanSupported,
  standInPane,
  type StandInClaim
} from './socket-cli-stand-in.test-fixture'

const posix = process.platform === 'linux' || process.platform === 'darwin'

const METHODS = [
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
    name: 'test.socketCaller',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, ctx) => ({
      pid: ctx.forkSocketCallerPid ?? 'none',
      peer: (await ctx.forkSocketPeerPid?.()) ?? 'none'
    })
  })
]

let userDataPath: string
let server: OrcaRuntimeRpcServer
const children: ChildProcess[] = []

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-caller-tree-'))
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods: METHODS,
    userDataPath,
    enableWebSocket: false
  })
  await server.start()
  // The test itself may run inside an agent: every call below reports no marker.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setForkCallerProcessRead(null)
  setForkSocketPeerPidRead(null)
  vi.unstubAllEnvs()
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

/** The call as the orca CLI makes it, from a stand-in CLI under `argv0`: no marker, no terminal,
 *  and the process id it sends (its own unless the test forges one). */
function ownerOnly(argv0: string, claim: StandInClaim = 'own'): Promise<Record<string, unknown>> {
  const { transports, authToken } = readRuntimeMetadata(userDataPath)!
  return standInCliCall(
    argv0,
    transports[0]!.endpoint,
    { id: 'req-1', authToken, method: 'test.ownerOnly', params: {} },
    claim
  )
}

const refusal = (response: Record<string, unknown>) =>
  (response.error as { message?: string } | undefined)?.message ?? ''

describe.runIf(posix)('the person check reads the process tree of the orca CLI', () => {
  it('reads a CLI under an agent with its markers cleared as an agent', async () => {
    const response = await ownerOnly('claude')
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(/^Refused: .*an agent \(the orca CLI runs under claude/)
  })

  it('asks the person for it in the app, and goes on their yes', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const response = await ownerOnly('codex')
    expect(response).toMatchObject({ ok: true, result: { done: true } })
    expect(asks).toHaveLength(1)
    expect(asks[0]!.askedBy).toMatch(/runs under codex/)
  })

  it("lets a person's plain shell in an Orca pane through at once", async () => {
    const { transports, authToken } = readRuntimeMetadata(userDataPath)!
    const shell = standInPane(
      transports[0]!.endpoint,
      { id: 'req-pane', authToken, method: 'test.ownerOnly', params: {} },
      children
    )
    registerPty({
      ptyId: 'pty-1731',
      worktreeId: null,
      sessionId: null,
      paneKey: null,
      pid: shell.pid
    })
    try {
      expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
    } finally {
      unregisterPty('pty-1731')
    }
  })

  it('reads a plain shell this host started itself as no person (BAD-1863)', async () => {
    expect(refusal(await ownerOnly('bash'))).toMatch(/a program this host started itself/)
  })

  it('reads a call with no process id, or one of no running process, as no person', async () => {
    expect(refusal(await ownerOnly('bash', 'none'))).toMatch(/spoke the runtime socket without/)
    const gone = spawn('true')
    await new Promise((resolve) => gone.once('exit', resolve))
    expect(refusal(await ownerOnly('bash', gone.pid!))).toMatch(
      new RegExp(`named process ${gone.pid} while process \\d+ connected`)
    )
  })

  it('reads a CLI detached from the shell that started it as no person', async () => {
    setForkCallerProcessRead(async (pid) =>
      pid === 5000 ? { ppid: 1, command: 'node orca devices deny x' } : null
    )
    expect(await forkCallerProcessAgent(5000)).toMatch(/detached/)
  })

  it('the orca CLI sends its process id, which the host reads from the socket', async () => {
    const client = new RuntimeClient(userDataPath, 10_000, null, null)
    const reply = await client.call<{ pid: number | string; peer: number | string }>(
      'test.socketCaller',
      {}
    )
    expect(reply.result.pid).toBe(process.pid)
    // BAD-1761: and the kernel names the same process as the socket's peer.
    expect(reply.result.peer).toBe(process.pid)
  })
})

// BAD-1761: the sent process id is the caller's own word. The host walks from the process the
// kernel names as the socket's peer, and reads a request naming any other process as an agent's.
describe.runIf(posix)('the person check walks from the socket peer, not the sent pid', () => {
  it("refuses an agent that names a person's plain shell", async () => {
    const person = await idleProcessUnder('bash', children)
    const response = await ownerOnly('claude', person)
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(
      new RegExp(`^Refused: .*named process ${person} while process \\d+ connected`)
    )
  })

  it("refuses an agent that names the host's own process", async () => {
    const response = await ownerOnly('claude', process.pid)
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(new RegExp(`named process ${process.pid} while process`))
  })

  it('asks the person when a forged pid comes with a window, and goes on their yes', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const person = await idleProcessUnder('bash', children)
    const response = await ownerOnly('codex', person)
    expect(response).toMatchObject({ ok: true, result: { done: true } })
    expect(asks[0]!.askedBy).toMatch(new RegExp(`named process ${person} while process`))
  })

  it('reads a socket whose peer cannot be read as no person, even from a plain shell', async () => {
    setForkSocketPeerPidRead(async () => null)
    const response = await ownerOnly('bash')
    expect(refusal(response)).toMatch(/whose socket peer could not be read/)
  })

  it('walks from the peer the kernel names (a stubbed peer under an agent)', async () => {
    // The stand-in sends its own pid; the stubbed peer reader names a process under claude instead.
    const agent = await idleProcessUnder('claude', children)
    setForkSocketPeerPidRead(async () => agent)
    const response = await ownerOnly('bash', agent)
    expect(refusal(response)).toMatch(/an agent \(the orca CLI runs under claude/)
  })
})

// BAD-1821: an agent's wrapper shell left in the background outlives its command and is adopted by
// init, systemd or launchd. A process below every terminal or login whose parent is gone is an
// agent's at any step; a person's terminal reaches those adopters too, through the program that
// holds it, so the chain is read from the CLI (5000) up.
const CLI = { command: 'node /opt/orca/cli.js devices approve 1234' }
type Row = [command: string, executable?: string, terminal?: boolean]
/** Rows with no executable are macOS's (named by their command line); the rest are Linux's. */
function chain(...rows: Row[]): void {
  const table = new Map<number, CallerProcess>()
  const all: Row[] = [[CLI.command, 'node'], ...rows]
  all.forEach(([command, executable, terminal], index) => {
    const pid = 5000 + index
    const last = index === all.length - 1
    table.set(pid, {
      ppid: last ? 1 : pid + 1,
      command,
      ...(executable ? { executable } : {}),
      ...(terminal ? { terminal } : {})
    })
  })
  const platform = rows.every((row) => row[1]) ? 'linux' : 'darwin'
  setForkCallerProcessRead(async (pid) => table.get(pid) ?? null, platform)
}

describe('a shell detached from what started it, at any step above the CLI', () => {
  it.each([
    ['CLI -> sh -> pid 1 (macOS launchd, Linux init)', [['sh', 'dash']]],
    [
      'CLI -> sh -> systemd --user',
      [
        ['sh', 'dash'],
        ['/usr/lib/systemd/systemd --user', 'systemd']
      ]
    ],
    [
      'CLI -> sh -> sh -> pid 1',
      [
        ['sh -c orca', 'dash'],
        ['sh', 'dash']
      ]
    ],
    [
      'CLI -> sh -> sh -> systemd --user',
      [
        ['sh -c orca', 'dash'],
        ['bash', 'bash'],
        ['/lib/systemd/systemd --user', 'systemd']
      ]
    ],
    ['a wrapper renamed as sshd (argv only)', [['sshd: alex@pts/0', 'bash']]],
    [
      'a cron job',
      [
        ['sh -c orca', 'dash'],
        ['/usr/sbin/cron -f', 'cron']
      ]
    ]
  ] as [string, Row[]][])('%s reads as an agent', async (_name, rows) => {
    chain(...rows)
    expect(await forkCallerProcessAgent(5000)).toMatch(/detached/)
  })

  it.each([
    [
      'Terminal.app',
      [
        ['-zsh'],
        ['login -pf alex'],
        ['/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal']
      ]
    ],
    [
      'iTerm2 with no login',
      [['-zsh'], ['/Users/alex/Library/Application Support/iTerm2/iTermServer-3.5.4 /tmp/s']]
    ],
    [
      'a Linux desktop terminal',
      [
        ['bash', 'bash'],
        ['/usr/libexec/gnome-terminal-server', 'gnome-terminal-server'],
        ['/usr/lib/systemd/systemd --user', 'systemd']
      ]
    ],
    [
      'a Linux terminal named by comm alone',
      [
        ['bash', 'bash'],
        ['/usr/libexec/gnome-terminal-server', 'gnome-terminal-'],
        ['/usr/lib/systemd/systemd --user', 'systemd']
      ]
    ],
    [
      'an ssh login',
      [
        ['-bash', 'bash', true],
        ['sshd-session: alex@pts/0', 'sshd-session'],
        ['sshd-session: alex [priv]', 'sshd-session'],
        ['sshd: /usr/sbin/sshd -D [listener]', 'sshd']
      ]
    ],
    [
      "Orca's own terminal host",
      [
        ['bash --rcfile x', 'bash'],
        ['/opt/orca/orca-terminal-host --listen s', 'orca-terminal-host']
      ]
    ]
  ] as [string, Row[]][])("a person's shell in %s goes at once", async (_name, rows) => {
    chain(...rows)
    expect(await forkCallerProcessAgent(5000)).toBeNull()
  })

  it("a person's shell in an Orca pane goes at once, though the pane's host was detached", async () => {
    chain(['bash', 'bash'], ['sh', 'dash'])
    registerPty({ ptyId: 'pty-1821', worktreeId: null, sessionId: null, paneKey: null, pid: 5001 })
    try {
      expect(await forkCallerProcessAgent(5000)).toBeNull()
    } finally {
      unregisterPty('pty-1821')
    }
  })

  it('an agent above a terminal program is still an agent', async () => {
    chain(['sh', 'dash'], ['xterm -e orca', 'xterm'], ['claude', 'claude'])
    expect(await forkCallerProcessAgent(5000)).toMatch(/runs under claude/)
  })

  it('a parent that went away under the walk reads as detached', async () => {
    setForkCallerProcessRead(async (pid) =>
      pid === 5000
        ? { ppid: 5001, command: CLI.command }
        : pid === 5001
          ? { ppid: 5002, command: 'sh' }
          : null
    )
    expect(await forkCallerProcessAgent(5000)).toMatch(/detached/)
  })
})

// BAD-1874: the walk took any sshd above the CLI for a person's login, so `ssh HOST 'orca ...'`
// from an agent elsewhere (or `ssh localhost` from one here) went at once. A login is a person's only
// when the shell sshd started has a terminal.
describe('an orca CLI below an ssh login', () => {
  const LISTENER: Row = ['sshd: /usr/sbin/sshd -D [listener]', 'sshd']
  it.each([
    [
      'a command with no terminal (OpenSSH 9.8 and later)',
      [
        ['bash -c orca devices deny x', 'bash'],
        ['sshd-session: alex@notty', 'sshd-session'],
        ['sshd-session: alex [priv]', 'sshd-session'],
        LISTENER
      ]
    ],
    [
      'a command with no terminal (before 9.8)',
      [['bash -c orca devices deny x', 'bash'], ['sshd: alex@notty', 'sshd'], LISTENER]
    ],
    ['a command sshd runs as the CLI itself', [['sshd: alex@notty', 'sshd'], LISTENER]],
    ['a command run through sh', [['sh -c orca', 'dash'], ['sshd: alex@notty', 'sshd'], LISTENER]]
  ] as [string, Row[]][])('%s asks a person', async (_name, rows) => {
    chain(...rows)
    expect(await forkCallerProcessAgent(5000)).toMatch(
      /^the orca CLI in a command sent over ssh with no terminal \(process \d+\)/
    )
  })

  it.each([
    [
      'an interactive login',
      [['-bash', 'bash', true], ['sshd-session: alex@pts/0', 'sshd-session'], LISTENER]
    ],
    [
      'a command sent with ssh -t (the documented limit)',
      [['bash -c orca devices deny x', 'bash', true], ['sshd: alex@pts/1', 'sshd'], LISTENER]
    ]
  ] as [string, Row[]][])('%s goes at once', async (_name, rows) => {
    chain(...rows)
    expect(await forkCallerProcessAgent(5000)).toBeNull()
  })

  it('an agent above the login is still an agent', async () => {
    chain(['-bash', 'bash', true], ['sshd: alex@pts/0', 'sshd'], ['claude', 'claude'])
    expect(await forkCallerProcessAgent(5000)).toMatch(/runs under claude/)
  })
})

// BAD-1874: the .app rule named a person's terminal on every platform, so on Linux a process that
// gave itself a Mac app path ended the walk as a person.
describe('a program named like a Mac app', () => {
  const APP = '/x.app/Contents/MacOS/y'
  it('is no terminal on Linux', async () => {
    chain(['sh', 'dash'], [APP, 'y'])
    expect(await forkCallerProcessAgent(5000)).toMatch(/detached/)
  })

  it('is one on macOS', async () => {
    chain(['-zsh'], [APP])
    expect(await forkCallerProcessAgent(5000)).toBeNull()
  })
})

describe.runIf(posix && standInOrphanSupported())(
  'an orca CLI whose wrapper shell outlived its parent, through the real socket',
  () => {
    it('is refused with no window', async () => {
      const { transports, authToken } = readRuntimeMetadata(userDataPath)!
      const response = await standInOrphanCliCall(
        transports[0]!.endpoint,
        { id: 'req-1821', authToken, method: 'test.ownerOnly', params: {} },
        children
      )
      expect(response.ok).toBe(false)
      expect(refusal(response)).toMatch(/^Refused: .*was detached from what started it/)
    })
  }
)
