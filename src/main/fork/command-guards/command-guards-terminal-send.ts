// BAD-2303 (FORK.md "Command guards"): what an agent types into a plain terminal with `orca terminal
// send`. No agent's hook looks at that shell, so the host judges the line when Enter is sent, by the
// rules of the workspace the agent itself works in. A message to an agent's terminal, a person's own
// send and a terminal on another machine go through as before. Keep electron out of this file.
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcContext } from '../../runtime/rpc/core'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { forkMovedAgentPlace, forkMovedChatPlace } from '../moved-agents/moved-agent-place'
import { walkUp } from '../session-caller/caller-walk'
import {
  forkChatWorkspace,
  forkLocalWorkspaceFolder
} from '../workspace-folder/workspace-folder-path'
import { forkCommandGuardsReady, guardShellCommand } from './command-guards-live'
import { keepLine, lineIn, typeInto } from './typed-lines'

type TerminalSendParams = {
  terminal?: string
  text?: string
  enter?: boolean
  interrupt?: boolean
}

type Place = { workspaceId: string; root: string; sessionId?: string; paneKey?: string }

const REFUSED = 'command_guard_refused'

class TypedCommandRefusedError extends Error {
  readonly code = REFUSED
}

/** Programs that hand what is typed to another machine or a container, whose paths are not this one's. */
const ELSEWHERE =
  /^(ssh|mosh|mosh-client|docker|podman|nerdctl|kubectl|lxc|incus|limactl|multipass|vagrant|adb|telnet)(\.exe)?$/i

function placeOf(workspaceId: string | null | undefined, paneKey?: string | null): Place | null {
  const moved = paneKey ? forkMovedAgentPlace(paneKey, workspaceId) : null
  const root = moved?.folder ?? forkLocalWorkspaceFolder(workspaceId)
  return workspaceId && root
    ? { workspaceId: moved?.workspaceId ?? workspaceId, root, ...(paneKey ? { paneKey } : {}) }
    : null
}

/** Where the agent that called works: its chat's folder, or its terminal's workspace. */
async function placeOfCaller(
  ctx: RpcContext,
  chat: string | null | undefined
): Promise<Place | null> {
  if (chat) {
    const record = getStructuredAgentSessionHost()?.deps.store.getRecord(chat)
    const filed = record ? forkChatWorkspace(record) : null
    const root = record?.launchDirectory ?? filed?.path
    return filed?.path && root
      ? {
          workspaceId: forkMovedChatPlace(filed.id, root)?.workspaceId ?? filed.id,
          root,
          sessionId: chat
        }
      : null
  }
  const peer = await ctx.forkSocketPeerPid?.()
  const ptyId = peer ? (await walkUp(peer, null)).ptyId : undefined
  const pane = listRegisteredPtys().find((pty) => pty.ptyId === ptyId)
  return pane ? placeOf(pane.worktreeId, pane.paneKey) : null
}

/** Whether a shell of this computer reads what is typed there. Unknown counts as no. */
async function shellReads(ctx: RpcContext, terminal: string, ptyId: string): Promise<boolean> {
  const { agents } = ctx.runtime.parts
  const front = await agents.ptyForegroundAgent.read(ptyId)
  const program = front?.available ? front.process : null
  return (
    program !== null &&
    !ELSEWHERE.test(program.split(/[\\/]/).at(-1) ?? '') &&
    !(await agents.isTerminalRunningAgent(terminal))
  )
}

/** The refusal for a line an agent submits with this send, or null to let it through. */
async function refusalOf(
  ctx: RpcContext,
  terminal: string,
  ptyId: string,
  command: string,
  chat: string | null | undefined
): Promise<string | null> {
  const pty = ctx.runtime.parts.records.getLivePtyForHandle(terminal)?.pty
  if (!pty || pty.connectionId || pty.isWsl || pty.wslDistro || !(await forkCommandGuardsReady())) {
    return null
  }
  const own = placeOf(pty.worktreeId)
  const place = own && ((await placeOfCaller(ctx, chat).catch(() => null)) ?? own)
  if (!own || !place) {
    return null
  }
  const cwd = await ctx.runtime.parts.queries.resolveTerminalCwd(terminal)
  return guardShellCommand({
    agent: 'terminal send',
    surface: 'terminal',
    command,
    ...place,
    cwd: cwd ?? own.root,
    applies: () => shellReads(ctx, terminal, ptyId)
  })
}

const partOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined

const wasTaken = (result: unknown): boolean => partOf(partOf(result, 'send'), 'accepted') !== false

const keysOf = ({ text = '', enter, interrupt }: TerminalSendParams): string =>
  `${text}${enter ? '\r' : ''}${interrupt ? '\x03' : ''}`

/** Sends, and keeps `left` as the prompt's line once the terminal took it. */
async function sendKeeping(
  ptyId: string,
  left: string,
  run: () => Promise<unknown>
): Promise<unknown> {
  const before = lineIn(ptyId)
  // Before the send: the next one may come before this one is answered.
  keepLine(ptyId, left)
  let taken = false
  try {
    const result = await run()
    taken = wasTaken(result)
    return result
  } finally {
    if (!taken && lineIn(ptyId) === left) {
      keepLine(ptyId, before)
    }
  }
}

/** A send that submits nothing: what it leaves on the prompt is judged with the Enter that comes. */
export const forkKeepTypedPart = (
  params: TerminalSendParams,
  ptyId: string,
  run: () => Promise<unknown>
): Promise<unknown> => sendKeeping(ptyId, typeInto(lineIn(ptyId), keysOf(params)).left, run)

/** Runs an agent's `terminal.send`, unless the line it submits breaks a rule; then nothing is typed. */
export async function forkGuardTypedLine(
  ctx: RpcContext,
  params: TerminalSendParams,
  ptyId: string,
  chat: string | null | undefined,
  run: () => Promise<unknown>
): Promise<unknown> {
  const before = lineIn(ptyId)
  const { submitted, left } = typeInto(before, keysOf(params))
  const refusal =
    submitted?.trim() && params.terminal
      ? await refusalOf(ctx, params.terminal, ptyId, submitted, chat)
      : null
  if (refusal) {
    const waiting = before.trim()
      ? ' The part typed before is still on that prompt: clear it with `orca terminal send --interrupt`.'
      : ''
    throw new TypedCommandRefusedError(`${refusal} Nothing was typed.${waiting}`)
  }
  return sendKeeping(ptyId, left, run)
}
