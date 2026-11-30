// BAD-1205: a chat-survive broker's provider started through upstream's native launcher
// (orca-provider-exec) instead of upstream's Node supervisor. The supervisor was a second
// Electron runtime per chat (about 17 MB private memory idle, twice that after a long chat, and
// 80 to 100 MB of RSS); the launcher is a small C program. The broker speaks the launcher's owner
// protocol as the app does for a chat without a broker (direct-provider-child.ts), minus the
// app's ownership journal:
//
//   broker -> orca-provider-exec (broker's group) -> provider (own session) + watcher
//
// The watcher holds the owner pipe (fd 3). Its EOF is the broker's death, and then the watcher
// stops the provider's whole tree itself: the provider dies with the broker, as it did with the
// supervisor. Loaded under plain Node by the broker entry: no Electron, no lazy loads.
import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { Duplex, Readable, Writable } from 'node:stream'
import {
  PROVIDER_BOOTSTRAP_DEADLINE_MS,
  readBootstrapStatus
} from '../../provider-process/provider-bootstrap-status'
import { readProviderLeaderOutcome } from '../../provider-process/provider-leader-outcome'
import { PROVIDER_GROUP_REAP_TIMEOUT_MS } from '../../provider-process/provider-process-supervisor'
import { signalTarget, type ChatSurviveProvider } from './chat-survive-broker-types'

export type ChatSurviveNativeLaunch = {
  /** The orca-provider-exec binary. */
  execPath: string
  command: string
  args: readonly string[]
  cwd: string
  /** The provider's own env: no supervisor spec, no ELECTRON_RUN_AS_NODE. */
  env: NodeJS.ProcessEnv
  stdinEndGraceMs: number
  sigtermGraceMs: number
  closeRequest: 'stdin-end' | 'stdin-end-and-sigterm'
}

export type ChatSurviveNativeStart =
  | { kind: 'started'; provider: ChatSurviveProvider }
  /** The launcher ran but the provider command could not be executed. */
  | { kind: 'exec-failed'; errno: number }
  /** The launcher itself did not come up; nothing of the provider started. */
  | { kind: 'unavailable' }

type Pipes = {
  control: Duplex
  gate: Writable
  status: Readable
  outcome: Readable
  input: Writable
}

function launcherPipes(child: ChildProcess): Pipes | null {
  const [control, gate, status, outcome, input] = child.stdio.slice(3)
  if (
    !(control instanceof Duplex) ||
    !(gate instanceof Writable) ||
    !(status instanceof Readable) ||
    !(outcome instanceof Readable) ||
    !(input instanceof Writable) ||
    !child.stdout ||
    !child.stderr
  ) {
    return null
  }
  return { control, gate, status, outcome, input }
}

function within<T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    promise,
    new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

/** Starts the provider; resolves once it runs, its exec failed, or the launcher gave up. */
export async function startNativeChatSurviveProvider(
  launch: ChatSurviveNativeLaunch
): Promise<ChatSurviveNativeStart> {
  let child: ChildProcess
  try {
    child = spawnProcess({
      program: launch.execPath,
      args: [
        '--cli-input-fd7',
        String(launch.stdinEndGraceMs),
        String(launch.sigtermGraceMs),
        'session',
        launch.closeRequest,
        '--',
        launch.command,
        ...launch.args
      ],
      cwd: launch.cwd,
      env: launch.env,
      // In the broker's group: the provider leads a session of its own.
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe']
    })
  } catch {
    return { kind: 'unavailable' }
  }
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  const spawned = await new Promise<boolean>((resolve) => {
    child.once('spawn', () => resolve(true))
    child.once('error', () => resolve(false))
  })
  const pipes = spawned ? launcherPipes(child) : null
  if (!pipes || child.pid === undefined) {
    child.kill('SIGKILL')
    return { kind: 'unavailable' }
  }
  const { control, gate, status, outcome, input } = pipes
  for (const stream of [control, gate, status, outcome, input, child.stdout, child.stderr]) {
    stream?.on('error', () => {})
  }
  // A closed gate cancels the launch: the leader never execs and the watcher sees its owner go.
  const cancel = (): ChatSurviveNativeStart => {
    gate.destroy()
    control.destroy()
    return { kind: 'unavailable' }
  }
  const bootstrap = readBootstrapStatus(status)
  const pids = await within(
    bootstrap.initial.catch(() => null),
    PROVIDER_BOOTSTRAP_DEADLINE_MS
  )
  if (pids === null || pids === 'timeout') {
    return cancel()
  }
  try {
    bootstrap.checkGated()
  } catch {
    return cancel()
  }
  gate.end('g\n')
  const errno = await within(
    bootstrap.ended.catch(() => -1),
    PROVIDER_BOOTSTRAP_DEADLINE_MS
  )
  if (errno === 'timeout' || errno === -1) {
    return cancel()
  }
  if (errno !== null) {
    return { kind: 'exec-failed', errno }
  }
  return { kind: 'started', provider: nativeProvider(child, pipes, pids.leaderPid, exited) }
}

function nativeProvider(
  child: ChildProcess,
  { control, outcome, input }: Pipes,
  leaderPid: number,
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
): ChatSurviveProvider {
  const send = (command: 'stdin-end' | 'term' | 'reap' | 'leader-exit'): boolean => {
    if (control.destroyed || !control.writable) {
      return false
    }
    control.write(`${command}\n`)
    return true
  }
  // The input's end is the close request: the watcher gives the stdin-end grace, then stops it.
  input.once('finish', () => send('stdin-end'))
  const leader = readProviderLeaderOutcome(outcome)
  // The leader is gone: the watcher stops what it left behind and then exits.
  void leader.then(() => send('leader-exit'))
  let leaderGone = false
  void leader.then(() => {
    leaderGone = true
  })
  // The launcher exits once the leader is reaped (and on Linux once the watcher is done too).
  const exit = Promise.all([exited, leader]).then(
    ([launcher, frame]) =>
      frame ?? { code: launcher.signal ? null : (launcher.code ?? 1), signal: launcher.signal }
  )
  return {
    pid: child.pid ?? -1,
    stdin: input,
    // launcherPipes checked both.
    stdout: child.stdout ?? Readable.from([]),
    stderr: child.stderr ?? Readable.from([]),
    onExit: (listener) => void exit.then(listener),
    onClose: (listener) => child.once('close', () => listener()),
    stop: () => {
      // Without its watcher, the stop is the broker's to make.
      if (!send('term') && !leaderGone) {
        signalTarget(leaderPid, 'SIGTERM', true)
      }
    },
    kill: () => {
      if (!send('reap') && !leaderGone) {
        signalTarget(leaderPid, 'SIGKILL', true)
      }
      // A watcher that cannot finish its reap in time leaves nothing the launcher waits on.
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL')
        }
      }, PROVIDER_GROUP_REAP_TIMEOUT_MS).unref()
    },
    // The watcher reaps after leader-exit; nothing left for the broker to signal.
    reapAfterExit: () => {}
  }
}
