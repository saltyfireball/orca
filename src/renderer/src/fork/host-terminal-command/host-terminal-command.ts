// Fork BAD-1068/BAD-1069: a command for a new terminal in a workspace that lives on a paired server. That
// workspace's tabs are the server's: a tab made here is dropped at the server's next tab list, along with
// the command it was to paste. So the server is asked for the terminal, the way New Terminal does there.
// Run hands it the command (the server types it and presses Enter once its own shell is ready); type-only
// opens a plain terminal and, once its prompt is up, types the text through the server with no Enter.
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { createWebRuntimeSessionTerminal } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { resolveTerminalWorktreeRoute } from '@/lib/workspace/ownership/terminal-worktree-route'
import { getRemoteRuntimePtyOwner } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RuntimeTerminalRead } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'

/** The new terminal's tab here (null when the server named none), or why nothing opened or was typed. */
export type HostTerminalLaunch = { tabId: string | null } | { error: string }

const DESKTOP_RUNTIME_CLIENT = { id: 'orca-desktop', type: 'desktop' } as const
const TYPE_DEADLINE_MS = 15_000
const PROMPT_POLL_MS = 200
// A prompt is up once the screen has text and stops changing for this many reads in a row.
const PROMPT_STEADY_READS = 3

/** The paired server that owns the workspace, or null when this window makes its terminals. */
export function hostTerminalEnvironmentId(
  worktreeId: string,
  hostId?: ExecutionHostId
): string | null {
  const parsed = parseExecutionHostId(hostId)
  const environmentId =
    parsed?.kind === 'runtime'
      ? parsed.environmentId
      : (resolveTerminalWorktreeRoute(useAppStore.getState(), worktreeId)?.runtimeEnvironmentId ??
        null)
  return isWebRuntimeSessionActive(environmentId) ? environmentId : null
}

export async function openHostTerminalCommand(args: {
  environmentId: string
  worktreeId: string
  command: string
  groupId?: string
  /** Type the command and stop: no Enter. */
  typeOnly?: boolean
  /** The caller shows failures itself. */
  quiet?: boolean
}): Promise<HostTerminalLaunch> {
  try {
    const outcome = await createWebRuntimeSessionTerminal(
      {
        worktreeId: args.worktreeId,
        environmentId: args.environmentId,
        ...(args.groupId ? { targetGroupId: args.groupId } : {}),
        ...(args.typeOnly
          ? {}
          : { command: args.command, startupCommandDelivery: 'shell-ready' as const }),
        activate: true
      },
      { userAct: true, ...(args.quiet ? { notifyFailure: false } : {}) }
    )
    if (outcome.status === 'failed') {
      return { error: notOpened(outcome.message) }
    }
    const tabId = outcome.mirroredTabId ?? null
    if (!args.typeOnly) {
      return { tabId }
    }
    if (!tabId) {
      return { error: notTyped() }
    }
    const refused = await typeIntoHostTerminal(tabId, args.command)
    return refused ? { error: refused } : { tabId }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { error: notOpened(message) }
  }
}

/** Types `text` into the server's terminal behind `tabId` once its prompt is up; a sentence when it can't. */
async function typeIntoHostTerminal(tabId: string, text: string): Promise<string | null> {
  const deadline = Date.now() + TYPE_DEADLINE_MS
  const ptyId = await waitForTabPty(tabId, deadline)
  const owner = ptyId ? getRemoteRuntimePtyOwner(ptyId) : null
  if (!owner) {
    return notTyped()
  }
  await waitForSteadyPrompt(owner, deadline)
  const result = await callRuntimeRpc<{ send: RuntimeTerminalSend }>(
    owner.target,
    'terminal.send',
    { terminal: owner.terminal, text, client: DESKTOP_RUNTIME_CLIENT },
    { timeoutMs: 15_000 }
  )
  return result.send.accepted
    ? null
    : translate(
        'fork.hostTerminal.notTaken',
        'A terminal opened on that computer, but it did not take the command.'
      )
}

function notOpened(reason: string): string {
  return translate(
    'fork.hostTerminal.notOpened',
    'No terminal opened on that computer: {{reason}}',
    {
      reason
    }
  )
}

function notTyped(): string {
  return translate(
    'fork.hostTerminal.notTyped',
    'A terminal opened on that computer, but the command could not be typed.'
  )
}

function readTabPty(tabId: string): string | null {
  return useAppStore.getState().ptyIdsByTabId[tabId]?.[0] ?? null
}

/** The server names a new terminal's handle in a later tab list when its create answer had none. */
function waitForTabPty(tabId: string, deadline: number): Promise<string | null> {
  const now = readTabPty(tabId)
  if (now) {
    return Promise.resolve(now)
  }
  return new Promise((resolve) => {
    const finish = (ptyId: string | null): void => {
      clearTimeout(timer)
      unsubscribe()
      resolve(ptyId)
    }
    const unsubscribe = useAppStore.subscribe(() => {
      const ptyId = readTabPty(tabId)
      if (ptyId) {
        finish(ptyId)
      }
    })
    const timer = setTimeout(() => finish(null), Math.max(0, deadline - Date.now()))
  })
}

/** A shell still starting can drop or double-echo typed text; at the deadline it is typed anyway. */
async function waitForSteadyPrompt(
  owner: NonNullable<ReturnType<typeof getRemoteRuntimePtyOwner>>,
  deadline: number
): Promise<void> {
  let last: string | null = null
  let steady = 0
  while (Date.now() < deadline) {
    let screen: string
    try {
      const read = await callRuntimeRpc<{ terminal: RuntimeTerminalRead }>(
        owner.target,
        'terminal.read',
        { terminal: owner.terminal },
        { timeoutMs: 5_000 }
      )
      screen = read.terminal.tail.join('\n').trimEnd()
    } catch {
      return
    }
    steady = screen && screen === last ? steady + 1 : 0
    if (steady >= PROMPT_STEADY_READS - 1) {
      return
    }
    last = screen
    await new Promise((resolve) => setTimeout(resolve, PROMPT_POLL_MS))
  }
}
