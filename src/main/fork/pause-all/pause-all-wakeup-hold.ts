// Pause all over a Claude chat's own wakeups (BAD-2158, FORK.md "Pause all"): a /loop wakeup or a
// scheduled prompt that comes due while the switch is engaged. Claude runs it as a prompt by itself;
// the launch hook (pause-all-claude-self-wake.ts) blocks it and it is noted here, for any chat. At
// resume-all the chat gets one turn that names what it missed. In memory: a restart drops it.
import {
  isForkAgentGuardHeld,
  onForkAgentGuardHoldsChanged
} from '../agent-guards/agent-guards-holds'
import { forkPauseAllHoldsWorkerWake } from './pause-all-worker-wakes'

export type ForkClaudeWakeupKind = 'loop_wakeup' | 'schedule_wakeup'

type Missed = { kind: ForkClaudeWakeupKind; prompt: string; times: number }

const MAX_NAMED = 20
const MAX_PROMPT = 2_000
const SEND_TRIES = 3
const SEND_RETRY_MS = 2_000

/** Per chat, the wakeups that did not run, one entry per kind and prompt. */
const missed = new Map<string, Map<string, Missed>>()

const wakeupKey = (sessionId: string): string => `claude-wakeup:${sessionId}`

/** Holds a wakeup of `sessionId`: false when the switch is off, and the wakeup runs. */
export function holdForkClaudeWakeup(
  sessionId: string,
  kind: ForkClaudeWakeupKind,
  prompt: string
): boolean {
  if (!forkPauseAllHoldsWorkerWake(wakeupKey(sessionId), () => releaseWakeups(sessionId))) {
    return false
  }
  const chat = missed.get(sessionId) ?? new Map<string, Missed>()
  missed.set(sessionId, chat)
  const key = `${kind}:${prompt}`
  const known = chat.get(key)
  if (known) {
    known.times += 1
  } else if (chat.size < MAX_NAMED) {
    chat.set(key, { kind, prompt: prompt.slice(0, MAX_PROMPT), times: 1 })
  }
  return true
}

/** The idle stop leaves this chat awake: its turn at resume-all is still owed. */
export function forkChatOwesMissedWakeup(sessionId: string): boolean {
  return missed.has(sessionId)
}

/** The one turn's text. */
export function forkMissedWakeupText(wakeups: readonly Missed[]): string {
  const lines = wakeups.map(({ kind, prompt, times }) => {
    const what = kind === 'loop_wakeup' ? 'Loop wakeup' : 'Scheduled prompt'
    return `- ${what}${times > 1 ? ` (${times} times)` : ''}: ${prompt}`
  })
  const loop = wakeups.some(({ kind }) => kind === 'loop_wakeup')
  return [
    '[Orca] Pause all was on, so these wakeups of this chat did not run:',
    ...lines,
    `Pause all is off now. Do what is still needed, once.${loop ? ' A loop goes on only if you schedule its next wakeup.' : ''}`
  ].join('\n')
}

function releaseWakeups(sessionId: string): void {
  if (!missed.has(sessionId)) {
    return
  }
  if (isForkAgentGuardHeld(sessionId)) {
    // An agent guard paused this chat too: its turn waits for the person who resumes it.
    const stop = onForkAgentGuardHoldsChanged(() => {
      if (!isForkAgentGuardHeld(sessionId)) {
        stop()
        releaseWakeups(sessionId)
      }
    })
    return
  }
  void sendMissed(sessionId).catch((error: unknown) =>
    console.warn('[fork-pause-all] a missed wakeup could not be given at resume-all', error)
  )
}

async function sendMissed(sessionId: string): Promise<void> {
  const { idleRecoveryChatPort } = await import('../idle-recovery/idle-recovery-ports')
  const port = idleRecoveryChatPort()
  for (let attempt = 1; ; attempt += 1) {
    // Pressed again meanwhile, or a guard's pause: asked before each try.
    if (forkPauseAllHoldsWorkerWake(wakeupKey(sessionId), () => releaseWakeups(sessionId))) {
      return
    }
    if (isForkAgentGuardHeld(sessionId)) {
      releaseWakeups(sessionId)
      return
    }
    const chat = missed.get(sessionId)
    const facts = port.read(sessionId)
    // A chat whose process ended meanwhile was closed or stopped, and its wakeups went with it.
    if (!chat || !facts?.loaded) {
      missed.delete(sessionId)
      return
    }
    const text = forkMissedWakeupText([...chat.values()])
    // Taken first: a wakeup held while this send settles belongs to the next turn.
    missed.delete(sessionId)
    if ((await port.send(sessionId, text, facts.fence)) !== 'refused' || attempt === SEND_TRIES) {
      return
    }
    missed.set(sessionId, new Map([...chat, ...(missed.get(sessionId) ?? [])]))
    await new Promise((resolve) => setTimeout(resolve, SEND_RETRY_MS).unref())
  }
}

/** Tests. */
export function resetForkClaudeWakeupsForTests(): void {
  missed.clear()
}
