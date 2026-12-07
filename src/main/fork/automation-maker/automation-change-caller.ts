// BAD-1542 (FORK.md "An agent changes only its own automations"): `automation.update` (edit, enable,
// disable), `automation.delete` and `automation.runNow` from an agent go at once only for an
// automation the agent's own bot or chat made (BAD-1499's maker record), or from the owner's deputy
// (BAD-1505). Anyone else's waits for a person's yes in the app, and a host with no window refuses,
// naming the maker. A person (the window, a paired window, the phone, a plain shell) is unchanged.
// The caller is read as BAD-1129's maker is: the transport and the session the dispatcher verified.
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  automationMakerMemoryNote,
  automationMakerOf,
  type AutomationMaker
} from '../../../shared/fork/automation-maker'
import type { RpcContext } from '../../runtime/rpc/core'
import {
  forkRequirePairingPerson,
  PairingNeedsPersonError
} from '../pairing-person/pairing-person-gate'

export type AutomationChangeAction = 'edit' | 'remove' | 'run'

const VERB: Record<AutomationChangeAction, string> = {
  edit: 'Edit',
  remove: 'Remove',
  run: 'Run now of'
}

type AgentMaker = Extract<AutomationMaker, { kind: 'agent' }>

/** The calling agent's own: its bot made it, or (no bot) its own chat did. */
function ownAutomation(caller: AgentMaker, made: AutomationMaker): boolean {
  if (made.kind !== 'agent') {
    return false
  }
  if (caller.botId) {
    return made.botId === caller.botId
  }
  return !made.botId && made.session !== undefined && made.session === caller.session
}

function callerWords(caller: AgentMaker): string {
  if (caller.bot) {
    return `an agent of bot ${caller.bot}`
  }
  return caller.session ? `the agent chat orca_session_id:${caller.session}` : 'an agent'
}

/** Who made it, in a few words. */
export function automationMakerWords(made: AutomationMaker): string {
  switch (made.kind) {
    case 'owner':
      return 'the owner'
    case 'owner-token':
      return "the owner's token"
    case 'legacy':
      return 'the owner or an agent, before Orca recorded makers'
    case 'orca':
      return 'Orca itself'
    case 'service':
    case 'unknown':
      return 'an unknown maker'
    default: {
      const note = automationMakerMemoryNote(made) ?? ''
      return note.startsWith('made by ') ? note.slice('made by '.length) : note || 'someone else'
    }
  }
}

/** Returns for a person, the deputy and the agent's own automation; waits for a person otherwise
 *  and throws the refusal, naming the maker. `caller` is the maker this call would record. */
export async function forkRequireAutomationChangeRight(
  context: Pick<
    RpcContext,
    'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities' | 'runtime'
  >,
  caller: AutomationMaker,
  automationId: string,
  action: AutomationChangeAction
): Promise<void> {
  if (caller.kind !== 'agent' || caller.deputy) {
    return
  }
  let automation: Automation
  try {
    automation = context.runtime.showAutomation(automationId)
  } catch {
    // No such automation: the method itself says so.
    return
  }
  const made = automationMakerOf(automation)
  if (ownAutomation(caller, made)) {
    return
  }
  const maker = automationMakerWords(made)
  try {
    await forkRequirePairingPerson(
      context,
      'automation-change',
      { transportAgent: callerWords(caller) },
      `${VERB[action]} automation ${JSON.stringify(automation.name.slice(0, 80))}, made by ${maker}.`
    )
  } catch (error) {
    if (error instanceof PairingNeedsPersonError) {
      throw new PairingNeedsPersonError(
        `${error.message} Automation ${JSON.stringify(automation.name.slice(0, 80))} was made by ${maker}; an agent changes or runs only the automations its own bot or chat made.`
      )
    }
    throw error
  }
  console.info('[automations] a person allowed an agent to change an automation', {
    automationId,
    action,
    by: callerWords(caller),
    madeBy: maker
  })
}
