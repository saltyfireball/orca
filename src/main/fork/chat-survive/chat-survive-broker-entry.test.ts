import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  CHAT_SURVIVE_SPEC_ENV,
  encodeChatSurviveBrokerSpec,
  parseChatSurviveBrokerSpec,
  supervisorEnvOwnedBy
} from './chat-survive-broker-spec'
import { ChatSurviveRefusedError, connectChatSurviveBroker } from './chat-survive-client'
import {
  chatSurviveSocketDir,
  isProviderSupervisorSpawn,
  planChatSurviveBrokerSpawn
} from './chat-survive-launch'
import { supervisorSpawnSpec } from './chat-survive-supervisor-spec.test-fixture'

const TOKEN = 'a'.repeat(64)
const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
const FIXTURE = join(import.meta.dirname, 'chat-survive-owner.test-fixture.ts')
const SOURCE = join(import.meta.dirname, '../../../../native/provider-exec/provider-exec.c')

// Says its pid, then echoes each stdin line; it exits by itself when stdin ends.
const PROVIDER = `
process.stderr.write('pid ' + process.pid + '\\n')
const rl = require('node:readline').createInterface({ input: process.stdin })
rl.on('line', (line) => process.stdout.write('echo:' + line + '\\n'))
`

function supervisorSpawn() {
  const spec = supervisorSpawnSpec({ command: process.execPath, args: ['-e', PROVIDER] })
  return { ...spec, args: spec.args ?? [], env: spec.env ?? {} }
}

function decodeSupervisorOwner(env: NodeJS.ProcessEnv): unknown {
  const raw = env.ORCA_PROVIDER_SUPERVISOR_SPEC ?? ''
  const spec: unknown = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
  return typeof spec === 'object' && spec !== null && 'ownerPid' in spec ? spec.ownerPid : null
}

const dirs: string[] = []
// Removed after the whole file: the native launcher built once for every test.
const dirsKept: string[] = []
const pids = new Set<number>()

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

afterEach(() => {
  // Only processes these tests started, by their own pids.
  for (const pid of pids) {
    if (alive(pid)) {
      process.kill(pid, 'SIGKILL')
    }
  }
  pids.clear()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

afterAll(() => {
  for (const dir of dirsKept.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cs-'))
  dirs.push(dir)
  return dir
}

function waitFor(check: () => boolean, timeout = 8000): Promise<void> {
  return vi.waitFor(() => expect(check()).toBe(true), { timeout, interval: 20 })
}

type Chain = {
  owner: ChildProcess
  out: () => string
  err: () => string
  broker: { brokerPid: number; socketPath: string; token: string }
  providerPid: number
}

function isIdentity(value: unknown): value is Chain['broker'] {
  return (
    typeof value === 'object' &&
    value !== null &&
    'brokerPid' in value &&
    typeof value.brokerPid === 'number' &&
    'socketPath' in value &&
    typeof value.socketPath === 'string' &&
    'token' in value &&
    typeof value.token === 'string'
  )
}

type ChainOptions = { providerExec?: string; provider?: string; command?: string }

function startOwner(options: ChainOptions): ChildProcess {
  const owner = spawn(process.execPath, ['--import', tsxLoader, FIXTURE], {
    env: {
      ...process.env,
      FIXTURE_PROVIDER: options.provider ?? PROVIDER,
      FIXTURE_SOCKET_BASE: tempDir(),
      FIXTURE_PROVIDER_EXEC: options.providerExec ?? '',
      FIXTURE_PROVIDER_COMMAND: options.command ?? ''
    },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  if (owner.pid) {
    pids.add(owner.pid)
  }
  return owner
}

async function startChain(options: ChainOptions = {}): Promise<Chain> {
  const owner = startOwner(options)
  let out = ''
  let err = ''
  owner.stdout?.on('data', (chunk: Buffer) => {
    out += chunk.toString('utf8')
  })
  owner.stderr?.on('data', (chunk: Buffer) => {
    err += chunk.toString('utf8')
  })
  await waitFor(() => /pid \d+/.test(err), 15_000)
  const identity: unknown = JSON.parse(err.split('\n')[0] ?? '')
  if (!isIdentity(identity)) {
    throw new Error(`no broker identity: ${err}`)
  }
  const providerPid = Number(/pid (\d+)/.exec(err)?.[1])
  pids.add(identity.brokerPid)
  pids.add(providerPid)
  return { owner, out: () => out, err: () => err, broker: identity, providerPid }
}

describe('chat-survive broker spec', () => {
  it('round-trips and refuses anything short of a full spec', () => {
    const spec = {
      v: 1 as const,
      socketPath: '/tmp/x.sock',
      token: TOKEN,
      ownerPid: 42,
      orphanTimeoutMs: 1000
    }
    expect(parseChatSurviveBrokerSpec(encodeChatSurviveBrokerSpec(spec))).toEqual(spec)
    expect(parseChatSurviveBrokerSpec(undefined)).toBeNull()
    expect(parseChatSurviveBrokerSpec('not base64 json')).toBeNull()
    for (const bad of [
      { ...spec, v: 2 },
      { ...spec, token: 'short' },
      { ...spec, ownerPid: 0 },
      { ...spec, orphanTimeoutMs: 1.5 },
      { ...spec, socketPath: '' }
    ]) {
      expect(parseChatSurviveBrokerSpec(Buffer.from(JSON.stringify(bad)).toString('base64'))).toBe(
        null
      )
    }
  })

  it('hands the supervisor to the broker and leaves the rest of its spec alone', () => {
    const { env } = supervisorSpawn()
    expect(decodeSupervisorOwner(env)).toBe(process.pid)
    const owned = supervisorEnvOwnedBy(env, 4242)
    expect(owned && decodeSupervisorOwner(owned)).toBe(4242)
    expect(owned?.ELECTRON_RUN_AS_NODE).toBe(env.ELECTRON_RUN_AS_NODE)
    expect(supervisorEnvOwnedBy({}, 4242)).toBeNull()
    expect(supervisorEnvOwnedBy({ ORCA_PROVIDER_SUPERVISOR_SPEC: 'e30=' }, 4242)).toBeNull()
  })
})

describe('chat-survive launch plan', () => {
  it('wraps only a provider supervisor spawn', () => {
    const supervisor = supervisorSpawn()
    expect(isProviderSupervisorSpawn(supervisor)).toBe(true)
    expect(isProviderSupervisorSpawn({ args: [] })).toBe(false)
    const dir = tempDir()
    expect(
      planChatSurviveBrokerSpawn(
        { program: 'claude', args: ['--print'] },
        { entryPath: '/e.js', socketDir: dir }
      )
    ).toBeNull()
    expect(planChatSurviveBrokerSpawn(supervisor, { entryPath: '/e.js', socketDir: null })).toBe(
      null
    )
    expect(
      planChatSurviveBrokerSpawn(supervisor, {
        entryPath: '/e.js',
        socketDir: `/${'x'.repeat(90)}`
      })
    ).toBeNull()

    const plan = planChatSurviveBrokerSpawn(supervisor, {
      entryPath: '/e.js',
      socketDir: dir,
      ownerPid: 77,
      execPath: '/electron'
    })
    expect(plan?.spawn.program).toBe('/electron')
    expect(plan?.spawn.args).toEqual(['/e.js', '--', supervisor.program, ...supervisor.args])
    expect(plan?.spawn.detached).toBe(true)
    expect(plan?.spawn.env?.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(plan?.token).toMatch(/^[0-9a-f]{64}$/)
    expect(plan?.socketPath.startsWith(`${dir}/`)).toBe(true)
    const spec = parseChatSurviveBrokerSpec(plan?.spawn.env?.[CHAT_SURVIVE_SPEC_ENV])
    expect(spec).toMatchObject({ ownerPid: 77, token: plan?.token, socketPath: plan?.socketPath })
  })

  it('uses a socket folder only when it is private', async () => {
    const base = tempDir()
    const dir = await chatSurviveSocketDir(base)
    expect(dir).toBe(join(base, 'orca-chat-survive'))
    chmodSync(join(base, 'orca-chat-survive'), 0o755)
    expect(await chatSurviveSocketDir(base)).toBeNull()
  })
})

// BAD-1205: the same chain with the broker running the provider through upstream's native
// launcher instead of the Node supervisor. The launcher is built from source here, as upstream's
// own launcher tests do.
const posix = process.platform === 'darwin' || process.platform === 'linux'
let launcher = ''

beforeAll(() => {
  if (!posix) {
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'cs-exec-'))
  dirsKept.push(dir)
  launcher = join(dir, 'orca-provider-exec')
  execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [
    '-std=c11',
    '-O2',
    SOURCE,
    '-o',
    launcher
  ])
}, 60_000)

const MODES: readonly { name: string; options: () => ChainOptions }[] = [
  { name: 'supervisor', options: () => ({}) },
  { name: 'native launcher', options: () => ({ providerExec: launcher }) }
]

describe.each(MODES)('chat-survive broker process ($name)', ({ options }) => {
  // Real processes: tsx compiles the owner and broker on first start, which can take seconds.
  it('is a transparent pipe while the app lives and ends with the provider', async () => {
    const chain = await startChain(options())
    chain.owner.stdin?.write('hi\n')
    await waitFor(() => chain.out().includes('echo:hi'))
    // A second app instance cannot attach while this one holds the chat.
    await expect(
      connectChatSurviveBroker({
        socketPath: chain.broker.socketPath,
        token: chain.broker.token,
        fence: 9
      })
    ).rejects.toThrow(ChatSurviveRefusedError)
    chain.owner.stdin?.end()
    await waitFor(() => chain.err().includes('exit 0 null'))
    expect(alive(chain.providerPid)).toBe(false)
  }, 30_000)

  // Real processes: tsx compiles the owner and broker on first start, which can take seconds.
  it('stops the provider on a stop signal and reports it as the exit', async () => {
    const chain = await startChain(options())
    process.kill(chain.broker.brokerPid, 'SIGTERM')
    await waitFor(() => /exit \S+ \S+/.test(chain.err()))
    expect(chain.err()).not.toContain('exit 0 null')
    expect(alive(chain.providerPid)).toBe(false)
  }, 30_000)

  // Real processes: tsx compiles the owner and broker on first start, which can take seconds.
  it('stops the provider when the app dies without handing it off', async () => {
    const chain = await startChain(options())
    chain.owner.stdin?.write('before\n')
    await waitFor(() => chain.out().includes('echo:before'))
    // A crash or a forced exit: no hand-off, so nobody could resume it.
    chain.owner.kill('SIGKILL')
    await waitFor(() => !alive(chain.providerPid) && !alive(chain.broker.brokerPid))
  }, 30_000)

  // Real processes: tsx compiles the owner and broker on first start, which can take seconds.
  it('lets the app that spawned it move to the socket and leave the provider running', async () => {
    const chain = await startChain(options())
    chain.owner.stdin?.write('before\n')
    await waitFor(() => chain.out().includes('echo:before'))
    const socket = { socketPath: chain.broker.socketPath, token: chain.broker.token }
    const quitting = await connectChatSurviveBroker({ ...socket, fence: 4, takeover: true })
    // The old stdio is cut off: its input and its end no longer reach the provider.
    chain.owner.stdin?.write('ignored\n')
    chain.owner.stdin?.end()
    await expect(connectChatSurviveBroker({ ...socket, fence: 3 })).rejects.toThrow(
      ChatSurviveRefusedError
    )
    quitting.detach()
    const next = await connectChatSurviveBroker({ ...socket, fence: 5 })
    let text = ''
    next.stdout.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8')
    })
    next.write('after\n')
    await waitFor(() => text.includes('echo:after'))
    expect(text).not.toContain('echo:ignored')
    expect(alive(chain.providerPid)).toBe(true)
    next.stop()
    await waitFor(() => !alive(chain.providerPid) && !alive(chain.broker.brokerPid))
  }, 30_000)

  // Real processes: tsx compiles the owner and broker on first start, which can take seconds.
  it('takes the provider down with it when the broker itself dies', async () => {
    const chain = await startChain(options())
    process.kill(chain.broker.brokerPid, 'SIGKILL')
    await waitFor(() => !alive(chain.providerPid))
  }, 30_000)
})

/** Every process's pid, parent pid and command line, from ps (macOS has no /proc). */
function processTable(): { pid: number; ppid: number; args: string }[] {
  return execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], {
    encoding: 'utf8',
    // A busy machine's command lines pass the default 1 MB.
    maxBuffer: 64 * 1024 * 1024
  })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] ?? '' }))
}

// Starts a helper in its own process group of the provider, says both pids, and ignores its
// stdin's end: only a stop of the provider's tree ends either.
const STUBBORN_PROVIDER = `
const helper = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
process.stderr.write('pid ' + process.pid + '\\n')
process.stderr.write('helper ' + helper.pid + '\\n')
process.stdin.resume()
setInterval(() => {}, 1000)
`

describe.skipIf(!posix)('chat-survive broker with the native launcher (BAD-1205)', () => {
  // Real processes: tsx compiles the owner and broker on first start, which can take seconds.
  it('runs the provider under the launcher, with no second Node runtime under the broker', async () => {
    const chain = await startChain({ providerExec: launcher })
    const table = processTable()
    // tsx's compiler process belongs to this test's way of running the broker, not to the broker.
    const underBroker = table.filter(
      (row) => row.ppid === chain.broker.brokerPid && !/\/bin\/esbuild /.test(`${row.args} `)
    )
    expect(underBroker.map((row) => row.args.split(' ')[0])).toEqual([launcher])
    const launcherPid = underBroker[0]?.pid
    // The provider is the launcher's leader, not a child of a supervisor.
    expect(table.find((row) => row.pid === chain.providerPid)?.ppid).toBe(launcherPid)
    chain.owner.stdin?.end()
    await waitFor(() => chain.err().includes('exit 0 null'))
  }, 30_000)

  // Real processes: tsx compiles the owner and broker on first start, which can take seconds.
  it("stops the provider's whole tree when the broker is killed outright", async () => {
    const chain = await startChain({ providerExec: launcher, provider: STUBBORN_PROVIDER })
    await waitFor(() => /helper \d+/.test(chain.err()))
    const helperPid = Number(/helper (\d+)/.exec(chain.err())?.[1])
    pids.add(helperPid)
    // No supervisor is left to notice: the launcher's watcher sees its owner pipe close.
    process.kill(chain.broker.brokerPid, 'SIGKILL')
    await waitFor(() => !alive(chain.providerPid) && !alive(helperPid), 10_000)
  }, 30_000)

  // Real processes: tsx compiles the owner and broker on first start, which can take seconds.
  it('reports a provider that cannot start the way the supervisor does', async () => {
    const owner = startOwner({ providerExec: launcher, command: join(tempDir(), 'no-such-cli') })
    let err = ''
    owner.stderr?.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8')
    })
    await waitFor(() => err.includes('exit 127 null'), 15_000)
    expect(err).toContain('[orca-provider-supervisor] spawn failed: ')
    expect(err).toContain('"code":"ENOENT"')
  }, 30_000)
})
