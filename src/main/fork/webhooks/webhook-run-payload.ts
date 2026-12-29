// BAD-2166 (FORK.md "Webhook automations"): a webhook run's payload block is kept for its Rerun, in a
// user-only file of its own, never in the run record: records go to phones, paired windows and the CLI,
// and a payload can hold a token. The record names only the file (`forkWebhookPayloadId`, the first
// run's id, which every Rerun inherits), and the file goes when no kept run names it any more. The run
// store imports this module, so it stays small.
import { AsyncLocalStorage } from 'node:async_hooks'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'

const FOLDER = 'fork-webhook-payloads'
const FILE = /^([\w-]{1,100})\.txt$/

type PayloadRef = Pick<AutomationRun, 'forkWebhookPayloadId'>

let folder: string | null = null

/** The automation a delivery is starting now. */
export const forkWebhookDeliveryAutomation = new AsyncLocalStorage<string>()

/** Run store hook: the new run's payload reference, its own for a delivery's run, a Rerun's source's. */
export function forkWebhookRunFields(
  run: { id: string; automationId: string; trigger: AutomationRun['trigger'] },
  rerunOf: PayloadRef | undefined
): PayloadRef {
  const delivered =
    run.trigger === 'manual' &&
    !rerunOf &&
    forkWebhookDeliveryAutomation.getStore() === run.automationId
  const id = delivered ? run.id : rerunOf?.forkWebhookPayloadId
  return id === undefined ? {} : { forkWebhookPayloadId: id }
}

export function forkWebhookPayloadPath(id: string): string | null {
  return folder !== null && FILE.test(`${id}.txt`) ? join(folder, `${id}.txt`) : null
}

export async function readForkWebhookPayload(id: string): Promise<string | null> {
  const path = forkWebhookPayloadPath(id)
  try {
    return path === null ? null : await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[webhooks] could not read a kept payload:', error)
    }
    return null
  }
}

function idsOf(runs: readonly PayloadRef[] | undefined): Set<string> {
  return new Set(runs?.flatMap((run) => run.forkWebhookPayloadId ?? []))
}

/** Run store hook: runs left the history; a payload no kept run names goes with them. */
export function forkWebhookRunsRemoved(
  before: readonly PayloadRef[] | undefined,
  after: readonly PayloadRef[]
): void {
  const named = idsOf(before)
  if (named.size === 0) {
    return
  }
  for (const id of named.difference(idsOf(after))) {
    void drop(id)
  }
}

async function drop(id: string): Promise<void> {
  const path = forkWebhookPayloadPath(id)
  try {
    if (path !== null) {
      await rm(path, { force: true })
    }
  } catch (error) {
    console.warn('[webhooks] could not remove a kept payload:', error)
  }
}

/** At start: where the profile's payloads are, and the ones whose runs left while nothing watched
 *  (a crash, history moved to another host) go. */
export async function openForkWebhookPayloads(
  profileFolder: string,
  runs: () => readonly PayloadRef[] | undefined
): Promise<void> {
  folder = join(profileFolder, FOLDER)
  try {
    const names = await readdir(folder)
    // A write the app died in leaves its staged copy.
    const staged = names.filter((name) => name.endsWith('.tmp'))
    await Promise.all(staged.map((name) => rm(join(profileFolder, FOLDER, name), { force: true })))
    const kept = names.flatMap((name) => FILE.exec(name)?.[1] ?? [])
    // Read after the folder: a run made meanwhile is in the history before its payload is a file.
    const history = kept.length > 0 ? runs() : undefined
    if (history) {
      const named = idsOf(history)
      await Promise.all(kept.filter((id) => !named.has(id)).map(drop))
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[webhooks] could not check the kept payloads:', error)
    }
  }
}
