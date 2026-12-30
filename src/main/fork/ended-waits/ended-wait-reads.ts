// Fork (BAD-1499): `automation.runs` and `automation.show` read an ended wait from the archive once
// the store no longer has it. Null means the store's own answer stands (upstream's path).
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  compareAutomationRunsNewestFirst,
  paginateAutomationRuns
} from '../../../shared/automations/history/automation-run-cursor'
import type {
  AutomationRunsPage,
  ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
import type { RuntimeAutomationCommands } from '../../runtime/integrations/automations/runtime-automation-commands'
import { ENDED_WAIT_KEEP_MS, forkEndedWait, forkEndedWaitRuns } from './ended-wait-archive'

type RunsQuery = {
  automationId?: string
  runId?: string
  limit?: number
  cursor?: string
  preview?: boolean
}

type RunsRead =
  | { run: ReadonlyAutomationRun }
  | AutomationRunsPage
  | { runs: readonly ReadonlyAutomationRun[] }

type Runtime<Used extends keyof RuntimeAutomationCommands> = {
  parts: { commands: { automations: Pick<RuntimeAutomationCommands, Used> } }
}

function storeHas(runtime: Runtime<'show'>, id: string): boolean {
  try {
    runtime.parts.commands.automations.show(id)
    return true
  } catch {
    return false
  }
}

/** The runs a query reads when an ended wait is part of it; null for the store's own answer. */
export async function forkEndedWaitRunsRead(
  runtime: Runtime<'show' | 'listRuns'>,
  query: RunsQuery,
  preview: (page: AutomationRunsPage) => AutomationRunsPage
): Promise<RunsRead | null> {
  let runs: readonly ReadonlyAutomationRun[]
  if (query.automationId) {
    const wait = storeHas(runtime, query.automationId)
      ? null
      : await forkEndedWait(query.automationId)
    if (!wait) {
      return null
    }
    if (query.runId !== undefined) {
      const run = wait.runs.find((entry) => entry.id === query.runId)
      if (!run) {
        throw new Error('Automation run not found.')
      }
      return { run }
    }
    runs = [...wait.runs].sort(compareAutomationRunsNewestFirst)
  } else {
    const kept = await forkEndedWaitRuns()
    if (kept.length === 0) {
      return null
    }
    runs = [...runtime.parts.commands.automations.listRuns(), ...kept].sort(
      compareAutomationRunsNewestFirst
    )
  }
  if (query.preview) {
    return preview(paginateAutomationRuns(runs, query.limit, query.cursor))
  }
  return query.limit !== undefined || query.cursor !== undefined
    ? paginateAutomationRuns(runs, query.limit, query.cursor)
    : { runs }
}

/** `automation.show` for an ended wait the store no longer has: the record, and when it ended. */
export async function forkEndedWaitShow(
  runtime: Runtime<'show'>,
  id: string
): Promise<{
  automation: Automation
  forkEndedWait: { endedAt: number; keptUntil: number }
} | null> {
  const wait = storeHas(runtime, id) ? null : await forkEndedWait(id)
  return wait
    ? {
        automation: wait.automation,
        forkEndedWait: { endedAt: wait.endedAt, keptUntil: wait.endedAt + ENDED_WAIT_KEEP_MS }
      }
    : null
}
