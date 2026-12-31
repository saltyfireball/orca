// BAD-2115 (FORK.md "A chat is named only from its own process"): an agent outside Orca's terminals (in
// tmux, detached, in another terminal program or an ssh login) that names a chat is refused; a
// person's shell there, and all that a chat itself started, still goes. By a process table, and once
// in a real tmux over the real runtime socket.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => paths.userData, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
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

import {
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { QUEUED_RIG_CALLER } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { STAND_IN_COMMAND, standInCliEnv } from '../pairing-person/socket-cli-stand-in.test-fixture'
import {
  forkRestartGivenSpawnTokens,
  GIVEN_SPAWN_TOKENS_FILE,
  GIVEN_TOKEN_KEPT_MS
} from './given-spawn-tokens'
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
const LEFT_RUNNING = 'codex exec "Count the pears."'
const holding = (token: string) =>
  requestFrom(FINCH, FINCH, ...asFinch, { ORCA_AGENT_SESSION_SPAWN_TOKEN: token })
const tokensFile = () => join(paths.userData, GIVEN_SPAWN_TOKENS_FILE)
/** The spawn token Finch's chat holds now, after its agent was stopped and started again. */
async function startAgain(two: Awaited<ReturnType<typeof twoBots>>, chat: string, token: string) {
  const { host } = two.rig
  await host.collaboratorsForTests().lifetime.stopAgent(chat, { cause: 'evict', resting: true })
  host.deps.mintSpawnToken = () => token
  const { location, lease, providerHandleChain } = host.deps.store.getRecord(chat)!
  const again = await host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      location,
      providerHandle: { kind: 'codex', threadId: providerHandleChain.at(-1)!.handle.nativeId },
      envelope: {
        sessionId: chat,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: lease.runtimeFence,
        payloadFingerprint: ''
      }
    })
  )
  expect(again.ok ? null : again.refusal).toBeNull()
  expect(host.deps.store.getRecord(chat)!.lease.ownerProcess?.spawnToken).toBe(token)
}

describe('a spawn token below an agent outside (BAD-2142)', () => {
  it('goes when an earlier start of the named chat had it, over a restart of Orca too', async () => {
    const two = await twoBots()
    await startAgain(two, FINCH, 'spawn-finch-2')
    await startAgain(two, WREN, 'spawn-wren-2')
    below(LEFT_RUNNING, PLACES['in tmux']!)
    for (const restarted of [false, true]) {
      if (restarted) {
        await forkRestartGivenSpawnTokens()
      }
      expect(await send(two, holding(TOKEN[FINCH]!))).toEqual({ ok: true })
      for (const other of [TOKEN[WREN]!, 'made-up']) {
        const before = two.effects.length
        expect(await send(two, holding(other))).toMatchObject({ ok: false, code: OTHER_CHAT })
        expect(two.effects.length).toBe(before)
      }
    }
    const saved = readFileSync(tokensFile(), 'utf8')
    expect(Object.keys(JSON.parse(saved).given)).toHaveLength(4)
    expect(saved).not.toMatch(/spawn-(finch|wren)/)
  })

  it('is dropped a set time after its chat last held it', async () => {
    const two = await twoBots()
    await startAgain(two, FINCH, 'spawn-finch-2')
    below(LEFT_RUNNING, [])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + GIVEN_TOKEN_KEPT_MS + 1000)
    expect(await send(two, holding(TOKEN[FINCH]!))).toMatchObject({ code: OTHER_CHAT })
    await startAgain(two, WREN, 'spawn-wren-2')
    await forkRestartGivenSpawnTokens()
    // Finch's live chat held its second token at that start, so its time began again; both first
    // tokens are gone from the file.
    expect(Object.keys(JSON.parse(readFileSync(tokensFile(), 'utf8')).given)).toHaveLength(2)
  })

  it.runIf(process.platform === 'linux')(
    'goes unknown when the job began with it before Orca kept tokens',
    async () => {
      const two = await twoBots()
      await forkRestartGivenSpawnTokens()
      const env = { ...process.env, ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-older' }
      const job = spawn('sleep', ['60'], { env, stdio: 'ignore' })
      try {
        const keptSince = (since: number) =>
          writeFileSync(tokensFile(), JSON.stringify({ version: 1, since, given: {} }))
        processes({ [CLI]: job.pid!, [job.pid!]: 1 }, { [job.pid!]: LEFT_RUNNING })
        keptSince(Date.now() + 60_000)
        expect(await send(two, holding('spawn-older'))).toEqual({ ok: true })
        expect(await send(two, holding('made-up'))).toMatchObject({ code: OTHER_CHAT })
        await forkRestartGivenSpawnTokens()
        keptSince(Date.now() - 60_000)
        expect(await send(two, holding('spawn-older'))).toMatchObject({ code: OTHER_CHAT })
      } finally {
        job.kill()
      }
    }
  )
})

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
    below(LEFT_RUNNING, [])
    expect(await send(two, requestFrom(FINCH, FINCH, ...asFinch))).toEqual({ ok: true })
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
