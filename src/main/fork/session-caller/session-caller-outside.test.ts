// BAD-2115 (FORK.md "A chat is named only from its own process"): an agent outside Orca's terminals (in
// tmux, detached, in another terminal program or an ssh login) that names a chat is refused; a
// person's shell there, and all that a chat itself started, still goes. By a process table, and once
// in a real tmux over the real runtime socket.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => paths.userData, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))

import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { STAND_IN_COMMAND, standInCliEnv } from '../pairing-person/socket-cli-stand-in.test-fixture'
import { FINCH, WREN, WRITES } from './session-caller-writes.test-fixture'
import {
  actAs,
  AGENT,
  CLI,
  effectsOf,
  IN_TERMINAL,
  lines,
  METHODS,
  naming,
  openPane,
  OTHER_CHAT,
  processes,
  registerCallerRig,
  requestFrom,
  SECOND_PANE,
  send,
  SHELL,
  TOKEN,
  twoBots
} from './session-caller-rig.test-fixture'

registerCallerRig(paths)

const OUTSIDE_AGENT = 900_050
const [HOLDER, LOGIN] = [900_051, 900_052]
/** The CLI in a shell of `agent`, below the programs of `above`, the last of which init holds. */
function below(agent: string | null, above: readonly string[]): void {
  const chain = [SHELL, ...(agent ? [OUTSIDE_AGENT] : []), HOLDER, LOGIN].slice(
    0,
    1 + (agent ? 1 : 0) + above.length
  )
  const names = ['bash -c orca', ...(agent ? [agent] : []), ...above]
  processes(
    Object.fromEntries([CLI, ...chain].map((pid, at) => [pid, chain[at] ?? 1])),
    Object.fromEntries(chain.map((pid, at) => [pid, names[at]!]))
  )
}
const CLAUDE = 'claude --dangerously-skip-permissions'
const PLACES: Record<string, readonly string[]> = {
  'in tmux': ['-bash', 'tmux: server'],
  'detached by setsid': [],
  'in another terminal program': ['-zsh', '/usr/bin/ghostty'],
  'in an ssh login': ['-bash', 'sshd: robin@pts/3']
}

describe.each(Object.entries(PLACES))('%s', (_place, above) => {
  it.each([
    ...Object.entries(WRITES).map(([method, { params }]) => [method, params] as const),
    ['fork.deputy.status', {}] as const
  ])("an agent cannot use a chat's id for %s, and a person can", async (method, params) => {
    const two = await twoBots()
    for (const agent of [CLAUDE, 'node /usr/lib/node_modules/@openai/codex/bin/codex.js exec']) {
      below(agent, above)
      expect(await send(two, naming(FINCH, method, params))).toMatchObject({
        ok: false,
        code: OTHER_CHAT,
        why: expect.stringContaining("runs in an agent outside Orca's chats but names chat")
      })
    }
    expect(effectsOf(two)).toEqual([])
    below(null, above)
    expect(await send(two, naming(FINCH, method, params))).toEqual({ ok: true })
  })
})

const asFinch = actAs(FINCH)

describe('what a chat started still passes with its own id', () => {
  it.each([
    ['its own agent', 'bash'],
    ['an agent it ran', 'codex exec "Count the pears."']
  ])('a command below %s', async (_what, command) => {
    const two = await twoBots()
    processes(
      { [CLI]: SHELL, [SHELL]: AGENT[FINCH]!, [AGENT[FINCH]!]: 1 },
      { [AGENT[FINCH]!]: CLAUDE, [SHELL]: command }
    )
    for (const env of [{}, IN_TERMINAL]) {
      expect(await send(two, requestFrom(FINCH, FINCH, ...asFinch, env))).toEqual({ ok: true })
    }
    expect(lines.filter((line) => line.includes('[session-caller]'))).toEqual([])
  })

  it.each(['live', 'asleep'])('an agent it left running, while the chat is %s', async (state) => {
    const two = await twoBots()
    if (state === 'asleep') {
      const { lifetime } = two.rig.host.collaboratorsForTests()
      await lifetime.stopAgent(FINCH, { cause: 'evict', resting: true })
    }
    below('codex exec "Count the pears."', [])
    // The token of this start, and of one before it.
    for (const token of [TOKEN[FINCH], 'spawn-before']) {
      const env = { ORCA_AGENT_SESSION_SPAWN_TOKEN: token }
      expect(await send(two, requestFrom(FINCH, FINCH, ...asFinch, env))).toEqual({ ok: true })
    }
    // A plain job goes with no token too, as before.
    below(null, [])
    expect(await send(two, naming(FINCH, ...asFinch))).toEqual({ ok: true })
  })

  it('its agent, kept over a restart, before this run takes over its lease', async () => {
    const two = await twoBots()
    const { store } = two.rig.host.deps
    const kept = store.listLeaseHolders().map((record) => ({
      ...record,
      lease: { ...record.lease, unreconciled: true }
    }))
    vi.spyOn(store, 'listLeaseHolders').mockReturnValue(kept)
    const get = store.getRecord
    vi.spyOn(store, 'getRecord').mockImplementation(
      (id) => kept.find((record) => record.sessionId === id) ?? get(id)
    )
    processes({ [CLI]: AGENT[FINCH]!, [AGENT[FINCH]!]: 1 }, { [AGENT[FINCH]!]: CLAUDE })
    expect(await send(two, naming(FINCH, ...asFinch))).toEqual({ ok: true })
    // The same start of the other chat's agent proves nothing about whose it is, but it is no Finch.
    processes({ [CLI]: AGENT[WREN]!, [AGENT[WREN]!]: 1 }, { [AGENT[WREN]!]: CLAUDE })
    expect(await send(two, naming(FINCH, ...asFinch))).toMatchObject({ code: OTHER_CHAT })
  })

  it('an agent this host started, which may be a chat still starting', async () => {
    const two = await twoBots()
    processes({ [CLI]: OUTSIDE_AGENT, [OUTSIDE_AGENT]: process.pid }, { [OUTSIDE_AGENT]: CLAUDE })
    expect(await send(two, naming(FINCH, ...asFinch))).toEqual({ ok: true })
  })
})

it('cannot get round it with an Orca terminal it opens', async () => {
  const two = await twoBots()
  below(CLAUDE, PLACES['in tmux']!)
  expect(await openPane(two, IN_TERMINAL, 'pane-2', SECOND_PANE)).toEqual({ ok: true })
  processes({ [CLI]: SECOND_PANE, [SECOND_PANE]: process.pid })
  expect(await send(two, naming(FINCH, ...asFinch))).toMatchObject({ code: OTHER_CHAT })
  expect(two.effects).toEqual([])
})

function hasTmux(): boolean {
  try {
    execFileSync('tmux', ['-V'], { stdio: 'ignore' })
    return process.platform === 'linux' || process.platform === 'darwin'
  } catch {
    return false
  }
}

it.runIf(hasTmux())('is told from a person in a real tmux over the real socket', async () => {
  const two = await twoBots()
  const server = new OrcaRuntimeRpcServer({
    runtime: two.runtime,
    methods: METHODS,
    userDataPath: paths.userData,
    enableWebSocket: false
  })
  await server.start()
  const socket = join(paths.userData, 'tmux.sock')
  const tmux = (args: string[], env = {}) =>
    execFileSync('tmux', ['-S', socket, '-f', '/dev/null', ...args], {
      // tmux runs its windows in $SHELL or the account's own, which is nologin on a service account.
      env: { ...process.env, TMUX: '', SHELL: '/bin/sh', ...env }
    })
  const closeTmux = () => {
    try {
      tmux(['kill-server'])
    } catch (error) {
      // Already gone. Any other failure still fails the test.
      if (!/\n(no server running on |error connecting to .*\(No such file)/.test(String(error))) {
        throw error
      }
    }
  }
  try {
    const { transports, authToken } = readRuntimeMetadata(paths.userData)!
    const ask = { ...naming(FINCH, 'fork.deputy.status', {}), authToken }
    tmux(['new-session', '-d', '-s', 'keep', 'sleep 60'], {
      ...standInCliEnv(transports[0]!.endpoint, ask)
    })
    for (const [argv0, reply] of [
      ['claude', { ok: false, error: { code: OTHER_CHAT } }],
      ['bash', { ok: true }]
    ] as const) {
      const out = join(paths.userData, `${argv0}.json`)
      const run = join(paths.userData, 'run.sh')
      execFileSync('bash', ['-c', `cat > '${run}'`], {
        input: `${STAND_IN_COMMAND} > "$1.part"; mv "$1.part" "$1"\n`
      })
      tmux(['new-window', '-d', `bash -c 'exec -a ${argv0} bash "$0" "$1"' '${run}' '${out}'`])
      await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: 15_000 })
      expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject(reply)
    }
  } finally {
    closeTmux()
    await server.stop()
  }
})
