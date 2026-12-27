// Pause all and agent guards over the recovery of terminal agents a host reboot cut (BAD-2080,
// FORK.md "Pause all"). Upstream v1.4.320 starts each such pane again and types a continue prompt
// (`rebooted-terminal-turns.ts`). While the switch is engaged (or unreadable), or an agent guard has
// the pane paused, the pane is kept as an offer instead: asked before the start and again before
// the prompt, noted in `fork-pause-all-reboot-holds.json` (mode 0600), and recovered once when the
// switch is released or a person resumes the guard's pause, also after more restarts. The note is
// cleared before the recovery runs, so a crash in between never continues a turn twice.
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession
} from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { hookLeadTurnState } from '../../../shared/agent-status/lifecycle/hook-lead-turn-state'
import { forEachWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/rows/status-row-types'
import {
  forkAgentGuardHoldsRead,
  isForkAgentGuardHeld,
  onForkAgentGuardHoldsChanged
} from '../agent-guards/agent-guards-holds'
import { readSavedAgentGuardPauses } from '../agent-guards/agent-guards-state'
import { isForkPauseAllEngaged, onForkPauseAllChanged } from './pause-all-state'

export const PAUSE_ALL_REBOOT_HOLDS_FILE_NAME = 'fork-pause-all-reboot-holds.json'
const MAX_HELD = 500

/** A cut turn; once held it names the dead terminal its pane had, so a pane that moved on is left. */
export type RebootedTurn = EnrichedAgentHookEventPayload & { heldPtyId?: string }
type Hold = { turn: RebootedTurn; resume?: () => Promise<void> }

const HeldFile = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    held: z
      .array(
        z.object({
          paneKey: z.string().min(1).max(600),
          worktreeId: z.string().min(1),
          agent: z.string(),
          turn: z.enum(['working', 'permission']),
          providerSession: z.unknown(),
          receivedAt: z.number(),
          ptyId: z.string().min(1)
        })
      )
      .max(MAX_HELD)
  })
)

const holds = new Map<string, Hold>()
/** The panes the guards' file has paused, for a start whose guards are not running yet; null: unreadable. */
let savedPauses: ReadonlySet<string> | null = new Set()
let loaded = false
let saving: Promise<void> = Promise.resolve()
let unwatch: (() => void) | null = null

function heldBy(paneKey: string): 'pause-all' | 'agent-guard' | null {
  if (isForkPauseAllEngaged()) {
    return 'pause-all'
  }
  const guarded = forkAgentGuardHoldsRead()
    ? isForkAgentGuardHeld(paneKey)
    : isForkAgentGuardHeld(paneKey) || savedPauses === null || savedPauses.has(paneKey)
  return guarded ? 'agent-guard' : null
}

function notePath(): string | null {
  return hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), PAUSE_ALL_REBOOT_HOLDS_FILE_NAME)
    : null
}

function save(): Promise<void> {
  const path = notePath()
  if (!path) {
    return saving
  }
  // No prompt text: only what the recovery needs to find the pane and its conversation.
  const held = [...holds.values()].slice(-MAX_HELD).map(({ turn }) => ({
    paneKey: turn.paneKey,
    worktreeId: turn.worktreeId,
    agent: turn.payload.agentType,
    turn: hookLeadTurnState(turn.payload),
    providerSession: turn.providerSession,
    receivedAt: turn.receivedAt,
    ptyId: turn.heldPtyId
  }))
  saving = saving
    .then(async () => {
      if (held.length === 0) {
        await rm(path, { force: true })
        return
      }
      const temp = `${path}.${randomUUID()}.tmp`
      await writeFile(temp, JSON.stringify({ version: 1, held }), { mode: 0o600 })
      await rename(temp, path)
    })
    .catch((error: unknown) => {
      console.warn('[fork-pause-all] saving the held rebooted terminal agents failed', error)
    })
  return saving
}

async function readNote(path: string): Promise<RebootedTurn[]> {
  try {
    const parsed = HeldFile.safeParse(JSON.parse(await readFile(path, 'utf8')))
    return (parsed.success ? parsed.data.held : []).flatMap((row) => {
      const providerSession = normalizeAgentProviderSession(row.providerSession)
      return providerSession && isResumableTuiAgent(row.agent)
        ? [
            {
              paneKey: row.paneKey,
              worktreeId: row.worktreeId,
              connectionId: null,
              receivedAt: row.receivedAt,
              stateStartedAt: row.receivedAt,
              restoredUnconfirmed: true as const,
              providerSession,
              payload: {
                agentType: row.agent,
                state: row.turn === 'working' ? ('working' as const) : ('waiting' as const),
                prompt: ''
              },
              heldPtyId: row.ptyId
            }
          ]
        : []
    })
  } catch {
    // No note, or a damaged one: it releases nothing, and the panes keep their conversations.
    return []
  }
}

/**
 * Hook (`reboot-recovery.ts`, each start): the turns an earlier start held, to go through the
 * recovery again. One whose pane took a newer turn since (`rows`) is dropped, and with Resume work
 * on restart turned off meanwhile the note is cleared; those panes stay for the person to open.
 */
export async function loadForkRebootHolds(
  rows: readonly EnrichedAgentHookEventPayload[],
  resumeWorkOnRestart: boolean
): Promise<RebootedTurn[]> {
  const path = notePath()
  if (loaded || !path) {
    return []
  }
  loaded = true
  savedPauses = await readSavedAgentGuardPauses(getAppEnvironment().getPath('userData'))
  const noted = await readNote(path)
  const turns = noted.filter(
    (turn) =>
      resumeWorkOnRestart &&
      !rows.some(
        (row) =>
          row.paneKey === turn.paneKey &&
          row.receivedAt > turn.receivedAt &&
          !row.providerSessionOnly &&
          !row.payload.sessionBoundary
      )
  )
  for (const turn of turns) {
    holds.set(turn.paneKey, { turn })
  }
  if (turns.length !== noted.length) {
    await save()
  }
  return turns
}

/** Hook: before a noted turn is recovered with nothing holding it, it leaves the note. */
export async function forkClaimRebootedTurn(paneKey: string): Promise<void> {
  if (holds.has(paneKey) && heldBy(paneKey) === null) {
    holds.delete(paneKey)
    await save()
  }
}

/** Runs what nothing holds any more, once each. A noted turn this start has not reached yet waits for it. */
async function release(): Promise<void> {
  const due = [...holds].filter(([paneKey, hold]) => hold.resume && heldBy(paneKey) === null)
  if (due.length === 0) {
    return
  }
  due.forEach(([paneKey]) => holds.delete(paneKey))
  await save()
  console.info('[fork-pause-all] recovering terminal agents held after a reboot', {
    count: due.length
  })
  await forEachWithConcurrency(due, 3, async ([paneKey, hold]) => {
    try {
      await hold.resume?.()
    } catch (error) {
      console.warn('[fork-pause-all] a held rebooted terminal agent failed at release', {
        paneKey,
        error
      })
    }
  })
}

/** Hook: true when this pane may not be started or prompted now; `resume` then runs once at release. */
export function forkPauseAllHoldsRebootedTurn(
  turn: RebootedTurn & { heldPtyId: string },
  resume: () => Promise<void>
): boolean {
  const { paneKey } = turn
  const reason = heldBy(paneKey)
  if (reason === null) {
    // Released since it was claimed: it goes on now, so it leaves the note.
    if (holds.delete(paneKey)) {
      void save()
    }
    return false
  }
  holds.set(paneKey, { turn, resume })
  void save()
  if (!unwatch) {
    const stops = [
      onForkPauseAllChanged(() => void release()),
      onForkAgentGuardHoldsChanged(() => void release())
    ]
    unwatch = () => stops.forEach((stop) => stop())
  }
  console.info('[fork-pause-all] a terminal agent cut by a reboot is held', { paneKey, reason })
  return true
}

/** For `orca pause-status`: the panes resume-all recovers. A guard's pause waits for a person instead. */
export function forkPauseAllHeldRebootedTurns(): number {
  return [...holds.keys()].filter((paneKey) => !isForkAgentGuardHeld(paneKey)).length
}

/** Tests: resolves once every queued write has landed. */
export function forkRebootHoldsSaved(): Promise<void> {
  return saving
}

/** Tests: forget what this process holds, as a restart does. */
export function resetForkRebootHoldsForTests(): void {
  holds.clear()
  savedPauses = new Set()
  loaded = false
  unwatch?.()
  unwatch = null
}
