// Automations a deleted workspace or an archived chat leaves behind (BAD-2329, FORK.md): the person is
// told their names and may pause them; nothing here pauses one by itself.
import type { Automation } from '../automations/automation-definition'
import type { AutomationListResult } from '../automations/ownership/automation-list-scope'
import type { AutomationOwnerPrecondition } from '../automations/ownership/automation-owner-precondition'

export type AutomationLeft = { id: string; name: string }

/** What is going away: workspaces by id, or one chat by its Orca session. */
export type AutomationsLeftBy = { workspaceIds: readonly string[] } | { chat: string }

/** Only what the rule reads, so a phone's looser rows fit too. */
type Row = Pick<Automation, 'id' | 'name' | 'enabled' | 'workspaceMode' | 'workspaceId'> & {
  once?: unknown
  forkMaker?: { kind: string; session?: string }
  bot?: { chat?: { sessionId: string } }
}

type Listed = { automations: readonly Row[] } & Partial<Pick<AutomationListResult, 'items'>>

function pointsAt(automation: Row, by: AutomationsLeftBy): boolean {
  if ('chat' in by) {
    const maker = automation.forkMaker
    return (
      (maker?.kind === 'agent' && maker.session === by.chat) ||
      automation.bot?.chat?.sessionId === by.chat
    )
  }
  return (
    automation.workspaceMode === 'existing' &&
    automation.workspaceId !== null &&
    by.workspaceIds.includes(automation.workspaceId)
  )
}

/** The repeating automations still on. A one-off wait stays unnamed, as on the Automations page. */
export function automationsLeftBy(
  { automations }: Listed,
  by: AutomationsLeftBy
): AutomationLeft[] {
  return automations
    .filter((automation) => automation.enabled && !automation.once && pointsAt(automation, by))
    .map(({ id, name }) => ({ id, name }))
}

const NAMES_SHOWN = 5

/** The first names, each quoted, and how many more there are. */
export function automationLeftNames(left: readonly AutomationLeft[]): {
  names: string[]
  more: number
} {
  return {
    names: left.slice(0, NAMES_SHOWN).map(({ name }) => `"${oneLine(name)}"`),
    more: Math.max(0, left.length - NAMES_SHOWN)
  }
}

/** A name an agent chose is printed to terminals too, so it carries no control or direction marks. */
export function oneLine(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()
}

type PauseCalls = {
  list: () => Promise<Listed>
  update: (params: {
    id: string
    updates: { enabled: false }
    expectedOwner?: AutomationOwnerPrecondition
  }) => Promise<unknown>
}

/** Pauses those of `left` still on and still left; resolves the ones that could not be paused. */
export async function pauseAutomationsLeft(
  { list, update }: PauseCalls,
  left: readonly AutomationLeft[],
  by: AutomationsLeftBy
): Promise<AutomationLeft[]> {
  // Read again: the removal can move an automation to another owner, which the pause must name.
  const listed = await list()
  const still = new Set(automationsLeftBy(listed, by).map(({ id }) => id))
  const failed: AutomationLeft[] = []
  for (const automation of left.filter(({ id }) => still.has(id))) {
    const owner = listed.items?.find(({ automationId }) => automationId === automation.id)?.selector
    try {
      await update({
        id: automation.id,
        updates: { enabled: false },
        ...(owner?.kind === 'ssh' ? { expectedOwner: { selector: owner } } : {})
      })
    } catch {
      failed.push(automation)
    }
  }
  return failed
}
