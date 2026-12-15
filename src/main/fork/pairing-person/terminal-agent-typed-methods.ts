// BAD-1825 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): wraps
// upstream's terminal.send, terminal.create and terminal.split. A line an agent submits into a pane,
// or a pane it starts with a command, marks that pane on this host (terminal-agent-typed.ts); a line
// a person submits clears it. Nothing is refused here: the walk of the person check reads the mark.
// Keep electron out of this file: orcad loads it.
import type { RpcContext } from '../../runtime/rpc/core'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { forkPairingAgentCaller } from './pairing-person-gate'
import {
  forkClearPaneAgentTyped,
  forkMarkPaneAgentTyped,
  forkSubmitsLine,
  forkTrackAgentCreate
} from './terminal-agent-typed'

type Run = () => Promise<unknown>
type Watch = (params: unknown, ctx: RpcContext, run: Run) => Promise<unknown>

// A created pane's process is looked up this long after the create answers.
const LIVE_WAIT_MS = 3_000

/** The agent behind a terminal call, in words; null for a person (the window, a phone, a paired
 *  window, or the orca CLI in a person's own shell by its process tree). */
async function typist(ctx: RpcContext): Promise<string | null> {
  if (isPersonCaller(ctx)) {
    return null
  }
  if (ctx.caller?.kind === 'local-cli') {
    return forkPairingAgentCaller(ctx, {})
  }
  return 'a caller that is not a person (a paired computer, an orchestration run or a plugin)'
}

function ptyOf(ctx: RpcContext, handle: string | undefined): string | null {
  return handle ? (ctx.runtime.resolveLiveLeafForHandle(handle)?.ptyId ?? null) : null
}

async function markWhenLive(ctx: RpcContext, handle: string, by: string): Promise<void> {
  const until = Date.now() + LIVE_WAIT_MS
  for (;;) {
    const ptyId = ptyOf(ctx, handle)
    if (ptyId) {
      forkMarkPaneAgentTyped(ptyId, by)
      return
    }
    if (Date.now() > until) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

type SendParams = {
  terminal?: string
  text?: string
  enter?: boolean
  inputKind?: string
  resolvedLaunchDraft?: { text?: string }
}

const send: Watch = async (params, ctx, run) => {
  const p = (params ?? {}) as SendParams
  const submits = forkSubmitsLine(p.text, p.enter) || forkSubmitsLine(p.resolvedLaunchDraft?.text)
  const ptyId = p.inputKind === 'query-reply' || !submits ? null : ptyOf(ctx, p.terminal)
  if (ptyId) {
    const agent = await typist(ctx)
    if (agent) {
      forkMarkPaneAgentTyped(ptyId, agent)
    } else {
      forkClearPaneAgentTyped(ptyId)
    }
  }
  return run()
}

type CreateResult = { terminal?: { handle?: string }; split?: { handle?: string } }

const startsWithCommand: Watch = async (params, ctx, run) => {
  const command = (params as { command?: unknown } | null)?.command
  const agent = typeof command === 'string' && command.trim() ? await typist(ctx) : null
  if (!agent) {
    return run()
  }
  return forkTrackAgentCreate(
    (async () => {
      const result = await run()
      const reply = result as CreateResult | null
      const handle = reply?.terminal?.handle ?? reply?.split?.handle
      if (handle) {
        await markWhenLive(ctx, handle, agent)
      }
      return result
    })()
  )
}

const WATCHED: Readonly<Record<string, Watch>> = {
  'terminal.send': send,
  'terminal.create': startsWithCommand,
  'terminal.split': startsWithCommand
}

/** Marks that a method list's terminal writers are watched (read by the wiring test). */
export const FORK_AGENT_TYPING_WATCHED = Symbol('forkAgentTypingWatched')

/** Wraps upstream's terminal method list; methods it does not watch are returned as they are. The
 *  constraint is plain `object` so each `defineMethod` name keeps its literal type. */
export function forkWatchAgentTyping<M extends readonly object[]>(methods: M): M[number][] {
  type T = M[number]
  return methods.map((method) => {
    const name = 'name' in method && typeof method.name === 'string' ? method.name : ''
    const watch = Object.hasOwn(WATCHED, name) ? WATCHED[name] : undefined
    if (!watch) {
      return method
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the three watched methods are one-shot handlers.
    const run = (method as unknown as { handler: (params: unknown, ctx: RpcContext) => unknown })
      .handler
    const handler = (params: unknown, ctx: RpcContext): Promise<unknown> =>
      watch(params, ctx, async () => run(params, ctx))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same params and result, awaited after the mark.
    return { ...method, handler, [FORK_AGENT_TYPING_WATCHED]: true } as unknown as T
  })
}
