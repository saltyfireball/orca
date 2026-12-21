// BAD-2016 (FORK.md "Build slots"): `orca gate run`'s loop. Asks for a slot and checks in each
// second until it is granted, runs the command, checks in while it runs, and gives the slot back.
import { spawn } from 'node:child_process'
import {
  FORK_GATE_POLL_MS,
  FORK_GATE_RENEW_MS,
  type ForkGateAcquireResult
} from '../../shared/fork/gate'

export type ForkGateChild = { exit: Promise<number>; kill: (signal: NodeJS.Signals) => void }

export type ForkGateRunDeps = {
  call: <T>(method: string, params: unknown) => Promise<T>
  start: (command: string[]) => ForkGateChild
  note: (line: string) => void
  pollMs?: number
  renewMs?: number
  /** Resolves when the caller is interrupted while it waits; the run then gives up its place. */
  interrupted?: Promise<void>
}

export function startForkGateChild(command: string[], cwd: string): ForkGateChild {
  const child = spawn(command[0], command.slice(1), { cwd, stdio: 'inherit' })
  const exit = new Promise<number>((resolve) => {
    child.once('error', (error) => {
      process.stderr.write(`orca gate: could not start ${command[0]}: ${error.message}\n`)
      resolve(127)
    })
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 128 + signalNumber(signal) : 1)))
  })
  return { exit, kill: (signal) => child.kill(signal) }
}

function signalNumber(signal: NodeJS.Signals): number {
  return signal === 'SIGINT' ? 2 : signal === 'SIGTERM' ? 15 : signal === 'SIGKILL' ? 9 : 1
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Runs the command once it holds a slot and returns its exit code (130 if interrupted waiting). */
export async function runForkGate(
  command: string[],
  label: string,
  deps: ForkGateRunDeps
): Promise<number> {
  const pollMs = deps.pollMs ?? FORK_GATE_POLL_MS
  let stopped = false
  void deps.interrupted?.then(() => {
    stopped = true
  })
  let result = await deps.call<ForkGateAcquireResult>('fork.gate.acquire', { label })
  let shown: number | undefined
  while (!result.granted) {
    if (result.position !== shown) {
      shown = result.position
      deps.note(
        `orca gate: waiting for a build slot (position ${result.position}, ${result.inUse}/${result.slots} in use)`
      )
    }
    await Promise.race([delay(pollMs), deps.interrupted ?? new Promise<void>(() => {})])
    if (stopped) {
      await release(deps, result.ticket)
      return 130
    }
    result = await deps.call<ForkGateAcquireResult>('fork.gate.acquire', {
      ticket: result.ticket,
      label
    })
  }
  const ticket = result.ticket
  const renew = setInterval(() => {
    deps.call<{ held: boolean }>('fork.gate.renew', { ticket }).catch(() => undefined)
  }, deps.renewMs ?? FORK_GATE_RENEW_MS)
  try {
    return await deps.start(command).exit
  } finally {
    clearInterval(renew)
    await release(deps, ticket)
  }
}

async function release(deps: ForkGateRunDeps, ticket: string): Promise<void> {
  // A host that went away already dropped the slot; the command's own result still stands.
  await deps.call('fork.gate.release', { ticket }).catch(() => undefined)
}
