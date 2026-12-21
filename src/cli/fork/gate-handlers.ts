// BAD-2016 (FORK.md "Build slots"): `orca gate run -- CMD` and `orca gate list`.
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { ForkGateEntry, ForkGateSnapshot } from '../../shared/fork/gate'
import { forkGateCommandTail } from './gate-specs'
import { runForkGate, startForkGateChild, type ForkGateChild } from './gate-run'

async function call<T>(ctx: HandlerContext, method: string, params: unknown): Promise<T> {
  try {
    return (await ctx.client.call<T>(method, params)).result
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host has no build slots. It needs a Blackfish build with BAD-2016.'
      )
    }
    throw error
  }
}

function ago(since: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000))
  return seconds < 120 ? `${seconds}s` : `${Math.round(seconds / 60)}m`
}

function entryLine(entry: ForkGateEntry, tag: string): string {
  return `  ${tag.padEnd(8)}${ago(entry.since).padStart(5)}  ${entry.label}`
}

export function formatForkGate(snapshot: ForkGateSnapshot): string {
  const head = `${snapshot.holders.length}/${snapshot.slots} build slots in use, ${snapshot.waiting.length} waiting`
  return [
    head,
    ...snapshot.holders.map((entry) => entryLine(entry, 'running')),
    ...snapshot.waiting.map((entry, index) => entryLine(entry, `#${index + 1}`))
  ].join('\n')
}

export const FORK_GATE_HANDLERS: Record<string, CommandHandler> = {
  'gate list': async (ctx) => {
    printResult(await ctx.client.call<ForkGateSnapshot>('fork.gate.list', {}), ctx.json, (value) =>
      formatForkGate(value)
    )
  },
  'gate run': async (ctx) => {
    const command = forkGateCommandTail(ctx.rawArgs ?? [])
    if (command.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Put the command after --, as in: orca gate run -- pnpm test'
      )
    }
    const label = (getOptionalStringFlag(ctx.flags, 'label') ?? command.join(' ')).slice(0, 200)
    let child: ForkGateChild | null = null
    let interrupt = (): void => {}
    const interrupted = new Promise<void>((resolve) => {
      interrupt = resolve
    })
    // Waiting, a signal gives up the place; running, it goes to the command, and the slot is
    // given back when the command exits.
    const onSignal = (signal: NodeJS.Signals): void => {
      if (child) {
        child.kill(signal)
      } else {
        interrupt()
      }
    }
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
    try {
      process.exitCode = await runForkGate(command, label, {
        call: (method, params) => call(ctx, method, params),
        start: (argv) => (child = startForkGateChild(argv, ctx.cwd)),
        note: (line) => process.stderr.write(`${line}\n`),
        interrupted
      })
    } finally {
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
    }
  }
}
