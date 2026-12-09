// BAD-1542 (FORK.md "An agent changes only its own automations"): `automation.update` (edit, enable,
// disable), `automation.delete` and `automation.runNow` from an agent go at once only for an
// automation the agent's own bot or chat made (BAD-1499's maker record), or from the owner's deputy
// (BAD-1505). Anyone else's waits for a person's yes in the app, and a host with no window refuses,
// naming the maker. A person (the window, a paired window, the phone, a plain shell) is unchanged.
// BAD-1592: the same rule covers the webhook doors (`orca webhooks add`, rotate and remove, upstream's
// `webhooks.pause` and `webhooks.delete`) and `automation.cancelRun`; an edit a person allowed keeps
// the maker and records the editor (`runAsForkAutomationEditor`).
// BAD-1630: and upstream's webhooks.reveal, rotate, secret and sample (`webhook-key-caller.ts`).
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
import { runAsForkAutomationEditor, runAsForkAutomationMaker } from './automation-maker-scope'

export type AutomationChangeAction =
  | 'edit'
  | 'remove'
  | 'run'
  | 'cancel'
  | 'webhook-add'
  | 'webhook-rotate'
  | 'webhook-remove'
  | 'webhook-pause'
  | 'webhook-reveal'
  | 'webhook-secret'
  | 'webhook-sample'

const VERB: Record<AutomationChangeAction, string> = {
  edit: 'Edit',
  remove: 'Remove',
  run: 'Run now of',
  cancel: 'Cancel a run of',
  'webhook-add': 'Add a webhook that starts',
  'webhook-rotate': 'Rotate the secret of a webhook that starts',
  'webhook-remove': 'Remove the webhook of',
  'webhook-pause': 'Pause or resume the webhook of',
  'webhook-reveal': 'Read the key and URL of the webhook of',
  'webhook-secret': 'Set the signing secret of the webhook of',
  'webhook-sample': 'Send a sample call to the webhook of'
}

/** How the change went through: a person allowed it for an agent, or it needed no one. */
export type AutomationChangeRight = 'person-allowed' | 'free'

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
    case 'agent':
    case 'plugin': {
      const note = automationMakerMemoryNote(made) ?? ''
      return note.startsWith('made by ') ? note.slice('made by '.length) : note || 'someone else'
    }
  }
}

/** Returns 'free' for a person, the deputy and the agent's own automation; waits for a person
 *  otherwise ('person-allowed') and throws the refusal, naming the maker. `caller` is the maker
 *  this call would record. */
export async function forkRequireAutomationChangeRight(
  context: Pick<
    RpcContext,
    'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities' | 'runtime'
  >,
  caller: AutomationMaker,
  automationId: string,
  action: AutomationChangeAction
): Promise<AutomationChangeRight> {
  if (caller.kind !== 'agent' || caller.deputy) {
    return 'free'
  }
  let automation: Automation
  try {
    automation = context.runtime.showAutomation(automationId)
  } catch {
    // No such automation: the method itself says so.
    return 'free'
  }
  const made = automationMakerOf(automation)
  if (ownAutomation(caller, made)) {
    return 'free'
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
  return 'person-allowed'
}

/** The change right, then `run` (the write) stamped with `caller`: as its maker (BAD-1131), or, when
 *  a person allowed it for an agent, as the editor beside the maker it keeps (BAD-1592). */
export async function forkAutomationChangeAs<T>(
  context: Parameters<typeof forkRequireAutomationChangeRight>[0],
  caller: AutomationMaker,
  automationId: string,
  action: AutomationChangeAction,
  run: () => T
): Promise<Awaited<T>> {
  const right = await forkRequireAutomationChangeRight(context, caller, automationId, action)
  return await (right === 'person-allowed'
    ? runAsForkAutomationEditor(caller, run)
    : runAsForkAutomationMaker(caller, run))
}
