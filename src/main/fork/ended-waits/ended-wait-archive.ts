// Fork (BAD-1499, FORK.md "Ended waits stay readable"): a `--once` wait is deleted when its run
// finishes (or it expires unrun), and the delete drops its run history with it. Here the wait's
// record (name, prompt, maker, target) and its runs are kept for ENDED_WAIT_KEEP_MS after it ended,
// in `fork-ended-waits.json` beside the automation store, mode 0600, written by temp file and rename,
// so `orca automations runs` and `automations show` still find it. Nothing here ever runs again.
// BAD-1647: read with fs/promises on first use, and written through one ordered async queue.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { ReadonlyAutomationRun } from '../../../shared/automations/history/automation-run'
import type { RuntimeAutomationCommands } from '../../runtime/integrations/automations/runtime-automation-commands'

export const ENDED_WAITS_FILE_NAME = 'fork-ended-waits.json'
export const ENDED_WAIT_KEEP_MS = 7 * 24 * 60 * 60 * 1000
/** Waits are few; the bound only stops a runaway from growing the file without end. */
const MAX_ENDED_WAITS = 500
const VERSION = 1

export type EndedWait = {
  automation: Automation
  runs: ReadonlyAutomationRun[]
  endedAt: number
}

type Archive = { path: string | null; waits: EndedWait[] }

let active: { path: string | null; archive: Promise<Archive> } | null = null
let saving: Promise<void> = Promise.resolve()

function archivePath(): string | null {
  return hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), ENDED_WAITS_FILE_NAME)
    : null
}

function isEndedWait(value: unknown): value is EndedWait {
  if (!value || typeof value !== 'object') {
    return false
  }
  if (!('endedAt' in value) || !('runs' in value) || !('automation' in value)) {
    return false
  }
  const { endedAt, runs, automation } = value
  return (
    typeof endedAt === 'number' &&
    Array.isArray(runs) &&
    typeof automation === 'object' &&
    automation !== null &&
    'id' in automation &&
    typeof automation.id === 'string'
  )
}

async function load(path: string | null): Promise<EndedWait[]> {
  if (!path) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    const waits =
      parsed && typeof parsed === 'object' && 'waits' in parsed ? parsed.waits : undefined
    return Array.isArray(waits) ? waits.filter(isEndedWait) : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Only history is lost: an unreadable file is replaced on the next save.
      console.warn('[automations] could not read the ended waits file:', error)
    }
    return []
  }
}

/** The archive for the app's data folder, read once; reopened when that folder changes (tests). */
function archive(): Promise<Archive> {
  const path = archivePath()
  if (!active || active.path !== path) {
    active = { path, archive: load(path).then((waits) => ({ path, waits })) }
  }
  return active.archive
}

function prune(waits: EndedWait[], now: number): EndedWait[] {
  return waits.filter((wait) => now - wait.endedAt < ENDED_WAIT_KEEP_MS).slice(-MAX_ENDED_WAITS)
}

function save(target: Archive): Promise<void> {
  const path = target.path
  if (!path) {
    return saving
  }
  const text = JSON.stringify({ version: VERSION, waits: target.waits })
  saving = saving.then(async () => {
    const temp = `${path}.${randomUUID()}.tmp`
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(temp, text, { mode: 0o600 })
      await rename(temp, path)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      console.warn('[automations] could not save the ended waits file:', error)
    }
  })
  return saving
}

/** Keeps an ended wait as it was when deleted: its record and its run history. */
export async function forkKeepEndedWait(
  automation: Automation,
  runs: readonly ReadonlyAutomationRun[],
  now: number = Date.now()
): Promise<void> {
  if (!automation.once) {
    return
  }
  const target = await archive()
  target.waits = prune(
    [
      ...target.waits.filter((wait) => wait.automation.id !== automation.id),
      { automation, runs: [...runs], endedAt: now }
    ],
    now
  )
  await save(target)
}

/** A wait's record and runs read before its delete drops them; null when they can't be read. */
export function forkReadEndedWait(
  runtime: {
    parts: { commands: { automations: Pick<RuntimeAutomationCommands, 'show' | 'listRuns'> } }
  },
  automationId: string
): { automation: Automation; runs: readonly ReadonlyAutomationRun[] } | null {
  const { automations } = runtime.parts.commands
  try {
    return { automation: automations.show(automationId), runs: automations.listRuns(automationId) }
  } catch {
    return null
  }
}

/** An ended wait kept within the last ENDED_WAIT_KEEP_MS, or null. */
export async function forkEndedWait(
  id: string,
  now: number = Date.now()
): Promise<EndedWait | null> {
  return prune((await archive()).waits, now).find((wait) => wait.automation.id === id) ?? null
}

/** Every kept ended wait's runs. */
export async function forkEndedWaitRuns(
  now: number = Date.now()
): Promise<ReadonlyAutomationRun[]> {
  return prune((await archive()).waits, now).flatMap((wait) => wait.runs)
}

/** Tests: resolves once every queued write has landed. */
export function forkEndedWaitsSaved(): Promise<void> {
  return saving
}

export function resetForkEndedWaitsForTests(): void {
  active = null
}
