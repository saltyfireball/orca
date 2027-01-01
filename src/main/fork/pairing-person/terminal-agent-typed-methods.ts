// BAD-1825 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): wraps
// upstream's terminal.send. A line an agent submits into a pane marks that pane on this host
// (terminal-agent-typed.ts); a line a person submits clears it. Pane starts are marked at the spawn
// itself since BAD-1862 (pane-starter-judge.ts). Nothing is refused here: the walk reads the mark.
// BAD-2303: what an agent of this computer submits into a plain terminal is also judged by the command
// guards, which may refuse it (command-guards-terminal-send.ts); then nothing is marked or typed.
// Keep electron out of this file: orcad loads it.
import type { RpcContext } from '../../runtime/rpc/core'
import { forkChatOfCaller } from '../session-caller/session-caller-process'
import {
  forkGuardTypedLine,
  forkKeepTypedPart
} from '../command-guards/command-guards-terminal-send'
import { keepLine } from '../command-guards/typed-lines'
import { forkPaneTypist } from './pane-starter-judge'
import { forkMaySubmitLine, forkSubmitsLine } from './pane-line-keys'
import {
  forkClearPaneAgentTyped,
  forkMarkPaneAgentTyped,
  forkPaneMarksKept
} from './terminal-agent-typed'

type Run = () => Promise<unknown>
type Watch = (params: unknown, ctx: RpcContext, run: Run) => Promise<unknown>

function ptyOf(ctx: RpcContext, handle: string | undefined): string | null {
  return handle ? (ctx.runtime.parts.records.resolveLiveLeafForHandle(handle)?.ptyId ?? null) : null
}

type SendParams = {
  terminal?: string
  text?: string
  enter?: boolean
  interrupt?: boolean
  inputKind?: string
  resolvedLaunchDraft?: { text?: string }
}

const send: Watch = async (params, ctx, run) => {
  const p = (params ?? {}) as SendParams
  const draft = p.resolvedLaunchDraft?.text
  // BAD-1870: an agent's control key may submit (Ctrl-O); only a person's return clears.
  const may = forkMaySubmitLine(p.text, p.enter) || forkMaySubmitLine(draft)
  const byCli = ctx.caller?.kind === 'local-cli'
  const ptyId = p.inputKind === 'query-reply' || !(may || byCli) ? null : ptyOf(ctx, p.terminal)
  if (!ptyId) {
    return run()
  }
  const agent = may ? await forkPaneTypist(ctx) : null
  if (agent) {
    const chat = await forkChatOfCaller(ctx).catch(() => undefined)
    const type = async (): Promise<unknown> => {
      await forkMarkPaneAgentTyped(ptyId, agent, Date.now(), chat)
      // BAD-2277: on disk before the line runs; at once when the mark did not change.
      await forkPaneMarksKept()
      return run()
    }
    if (byCli) {
      return forkGuardTypedLine(ctx, p, ptyId, chat, type)
    }
    keepLine(ptyId, '')
    return type()
  }
  if (forkSubmitsLine(p.text, p.enter) || forkSubmitsLine(draft)) {
    await forkClearPaneAgentTyped(ptyId)
    keepLine(ptyId, '')
  } else if (byCli) {
    return forkKeepTypedPart(p, ptyId, run)
  }
  return run()
}

const WATCHED: Readonly<Record<string, Watch>> = {
  'terminal.send': send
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watched method is a one-shot handler.
    const run = (method as unknown as { handler: (params: unknown, ctx: RpcContext) => unknown })
      .handler
    const handler = (params: unknown, ctx: RpcContext): Promise<unknown> =>
      watch(params, ctx, async () => run(params, ctx))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same params and result, awaited after the mark.
    return { ...method, handler, [FORK_AGENT_TYPING_WATCHED]: true } as unknown as T
  })
}
