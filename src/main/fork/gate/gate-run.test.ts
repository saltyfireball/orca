// BAD-2016 (FORK.md "Build slots"): `orca gate run` through the real RPC methods and real child
// processes, the slot queue, and the parse of the words around `--`.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { FORK_GATE_METHODS } from '../../runtime/rpc/methods/fork/fork-gate'
import {
  forkGateAcquire,
  forkGateRelease,
  forkGateSnapshot,
  installForkGateSettings,
  onForkGateChanged
} from './gate-service'
import { ForkGateSlots } from './gate-slots'
import type { ForkGateSnapshot } from '../../../shared/fork/gate'
import {
  normalizeCommandPositionals,
  parseArgs,
  validateCommandAndFlags
} from '../../../cli/arguments/args'
import { COMMAND_SPECS } from '../../../cli/specs'
import { specPaths } from '../../../cli/discovery/command-spec'
import { forkGateCommandHead, forkGateCommandTail } from '../../../cli/fork/gate-specs'
import { runForkGate, startForkGateChild } from '../../../cli/fork/gate-run'

const dispatcher = new RpcDispatcher({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate methods read no runtime state.
  runtime: { getRuntimeId: () => 'test-runtime' } as unknown as OrcaRuntimeService,
  methods: [...FORK_GATE_METHODS]
})

async function call<T>(method: string, params: unknown): Promise<T> {
  const response = await dispatcher.dispatch({ id: 'req', authToken: 'tok', method, params })
  if (!response.ok) {
    throw new Error(`${method} refused: ${JSON.stringify(response)}`)
  }
  return response.result as T
}

/** Resolves on the gate's own change push once the test holds. */
function until(test: (snapshot: ForkGateSnapshot) => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (test(forkGateSnapshot())) {
      resolve()
      return
    }
    const off = onForkGateChanged((snapshot) => {
      if (test(snapshot)) {
        off()
        resolve()
      }
    })
  })
}

afterEach(() => {
  for (const entry of [...forkGateSnapshot().holders, ...forkGateSnapshot().waiting]) {
    forkGateRelease(entry.ticket)
  }
})

describe('orca gate run', () => {
  it('holds the second command until the first gives its only slot back', async () => {
    installForkGateSettings(() => ({ forkGateSlots: 1 }))
    const events: string[] = []
    const notes: string[] = []
    const run = (name: string, ms: number, code: number) =>
      runForkGate(
        [process.execPath, '-e', `setTimeout(() => process.exit(${code}), ${ms})`],
        name,
        {
          call,
          note: (line) => notes.push(`${name}: ${line}`),
          pollMs: 25,
          start: (argv) => {
            events.push(`start ${name}`)
            const child = startForkGateChild(argv, tmpdir())
            void child.exit.then(() => events.push(`exit ${name}`))
            return child
          }
        }
      )
    const first = run('first', 600, 3)
    await until((snapshot) => snapshot.holders.length === 1)
    const second = run('second', 10, 0)
    expect(await Promise.all([first, second])).toEqual([3, 0])
    expect(events).toEqual(['start first', 'exit first', 'start second', 'exit second'])
    expect(notes).toEqual(['second: orca gate: waiting for a build slot (position 1, 1/1 in use)'])
    expect(forkGateSnapshot()).toMatchObject({ holders: [], waiting: [] })
  })

  it('gives up its place when interrupted while it waits', async () => {
    installForkGateSettings(() => ({ forkGateSlots: 1 }))
    const holder = await call<{ ticket: string; granted: boolean }>('fork.gate.acquire', {
      label: 'holder'
    })
    expect(holder.granted).toBe(true)
    let interrupt = (): void => {}
    const interrupted = new Promise<void>((resolve) => (interrupt = resolve))
    const started: string[][] = []
    const waiting = runForkGate(['never'], 'waiter', {
      call,
      note: () => {},
      pollMs: 25,
      interrupted,
      start: (argv) => {
        started.push(argv)
        return { exit: Promise.resolve(0), kill: () => {} }
      }
    })
    await until((snapshot) => snapshot.waiting.length === 1)
    expect(forkGateSnapshot().waiting.map((entry) => entry.label)).toEqual(['waiter'])
    interrupt()
    expect(await waiting).toBe(130)
    expect(started).toEqual([])
    expect(forkGateSnapshot().waiting).toEqual([])
  })
})

describe('ForkGateSlots', () => {
  it('refuses past the slot count, grants in queue order, and frees a crashed holder', () => {
    let now = 0
    const slots = new ForkGateSlots(
      () => 1,
      () => now,
      15_000
    )
    const crashed = slots.acquire({ label: 'crashes' })
    const next = slots.acquire({ label: 'next' })
    const last = slots.acquire({ label: 'last' })
    expect([crashed.granted, next.granted, last.granted]).toEqual([true, false, false])
    expect([next.position, last.position]).toEqual([1, 2])
    // The waiters keep checking in; the holder never does again.
    for (now = 5_000; now <= 15_000; now += 5_000) {
      expect(slots.acquire({ ticket: next.ticket, label: 'next' }).granted).toBe(false)
      slots.acquire({ ticket: last.ticket, label: 'last' })
    }
    now = 16_000
    expect(slots.acquire({ ticket: next.ticket, label: 'next' })).toMatchObject({ granted: true })
    expect(slots.renew(crashed.ticket)).toBe(false)
    expect(slots.acquire({ ticket: last.ticket, label: 'last' })).toMatchObject({
      granted: false,
      position: 1
    })
  })
})

describe('the host', () => {
  it('frees a crashed holder at its lease end with nobody else calling, and tells the window', () => {
    vi.useFakeTimers()
    try {
      installForkGateSettings(() => ({ forkGateSlots: 1 }))
      const pushed: number[] = []
      const off = onForkGateChanged((snapshot) => pushed.push(snapshot.holders.length))
      forkGateAcquire({ label: 'crashes' })
      vi.advanceTimersByTime(14_000)
      expect(forkGateSnapshot().holders).toHaveLength(1)
      vi.advanceTimersByTime(2_000)
      off()
      expect(pushed).toEqual([1, 0])
      expect(forkGateSnapshot().holders).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('gate run argv', () => {
  it('parses only the words before -- and hands the rest to the command', () => {
    const argv = ['gate', 'run', '--label', 'tests', '--', 'pnpm', '--filter', 'app', 'test']
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const parsed = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(forkGateCommandHead(argv), paths, COMMAND_SPECS)
    )
    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()
    expect(parsed.commandPath).toEqual(['gate', 'run'])
    expect(parsed.flags.get('label')).toBe('tests')
    expect(forkGateCommandTail(argv)).toEqual(['pnpm', '--filter', 'app', 'test'])
  })
})
