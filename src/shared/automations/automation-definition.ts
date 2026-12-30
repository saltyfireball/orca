import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import type { BotAgent } from '../bot-types'
import type { SetupDecision } from '../worktree/create-types'
import type { TaskSourceContext, WorkspaceRunContext } from '../work-items/task-source-context'
import type {
  AutomationLaunchSetup,
  AutomationLaunchSetupPatch,
  AutomationLaunchPreferences
} from './launch/automation-launch-types'
import type { AutomationEventTrigger } from '../automation-event-triggers'
import type { AutomationBotTarget } from '../automation-bot-target'
import type { AutomationOnce } from '../automation-once'
import type { AutomationMaker } from '../fork/automation-maker'
import type { ForkAutomationBusyChat } from '../fork/automation-busy-chat'

export type {
  AutomationBotResultsTo,
  AutomationBotRunsIn,
  AutomationBotTarget
} from '../automation-bot-target'

export type AutomationWorkspaceMode = 'existing' | 'new_per_run'

export type AutomationExecutionTargetType = 'local' | 'ssh'

export type AutomationSchedulerOwner = 'local_host_service' | 'ssh_bridge' | 'remote_host_service'

export type AutomationMissedRunPolicy = 'run_once_within_grace'

export type AutomationSchedulePreset = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'custom'

export type AutomationPrecheck = {
  command: string
  timeoutSeconds: number
}

/** Who created an automation, when Orca knows it was not the person. Set by Orca, never by the
 *  creator; `name` is the plugin's name then, so the label survives the plugin's removal. */
export type AutomationCreator = {
  kind: 'plugin'
  pluginKey: string
  name: string
  /** When the plugin was removed, disabled or blocked: it no longer owns the automation, and a
   *  plugin installed later under the same key does not either. */
  endedAt?: number
}

/** Fork (BAD-2114): an automation's prompt and trigger, reduced for comparing. */
export type ForkAutomationWork = { prompt: string; trigger: string }

export type Automation = {
  id: string
  /** Optional client request key used to make cross-authority creates retry-safe. */
  creationKey?: string
  name: string
  prompt: string
  /** Hosts before v1.4.36 omit it. */
  precheck?: AutomationPrecheck | null
  agentId: TuiAgent | BotAgent
  surface?: 'chat' | 'terminal'
  launchSetup?: AutomationLaunchSetup
  launchPreferences?: AutomationLaunchPreferences
  agentArgs?: string | null
  /** Saved text appended to the host's default agent Arguments on each fresh run; absent means none. */
  extraAgentArgs?: string
  /** Why: runContext carries the logical project + host setup identity for
   *  multi-host projects; projectId remains only as the legacy repo-id storage
   *  field for pre-host-context automations.
   *  @deprecated Use runContext.projectId/runContext.repoId or
   *  getAutomationRunRepoId(). */
  runContext?: WorkspaceRunContext | null
  /** Task/provider host/account may differ from the workspace run target; persist independently. */
  sourceContext?: TaskSourceContext | null
  /** Older hosts ignore this and see an automation with no project, which they refuse to run. */
  bot?: AutomationBotTarget
  /** Events that start a bot automation; without a schedule it stores EVENT_ONLY_SCHEDULE. */
  on?: AutomationEventTrigger[]
  /** A wait: runs once, on its first event or at `by`, then is deleted. Its schedule stays
   *  EVENT_ONLY_SCHEDULE, so a host that drops this never runs it on time. */
  once?: AutomationOnce
  /** @deprecated Legacy repo-id compatibility field. New code should persist
   *  runContext and use getAutomationRunRepoId() for fallback reads. Empty for a bot. */
  projectId: string
  executionTargetType: AutomationExecutionTargetType
  executionTargetId: string
  /** Pin SSH registration identity to prevent same-ID re-adoption after removal. Absent on local/legacy/gone-target orphans. */
  executionTargetGeneration?: number
  schedulerOwner: AutomationSchedulerOwner
  workspaceMode: AutomationWorkspaceMode
  workspaceId: string | null
  baseBranch: string | null
  setupDecision?: SetupDecision
  /** Hash of the setup content approved with `run`; a run whose branch content differs skips setup. Older automations omit it. */
  setupTrustHash?: string
  /** Hosts before v1.4.11 omit it. */
  reuseSession?: boolean
  timezone: string
  /**
   * The owner named the zone (`--timezone`), so it holds on every host. Otherwise it is the zone
   * captured at creation: a server keeps it, a desktop follows its own clock. Older peers omit it.
   */
  timezoneExplicit?: boolean
  rrule: string
  dtstart: number
  enabled: boolean
  nextRunAt: number
  lastRunAt?: number
  missedRunPolicy: AutomationMissedRunPolicy
  missedRunGraceMinutes: number
  createdAt: number
  updatedAt: number
  createdBy?: AutomationCreator
  /** Fork (BAD-800): the MCP profile every run applies; set only by its create, never by an edit. */
  forkMcpProfile?: string
  /** Fork (BAD-1129): who made it, or last changed how it behaves; host-set. Absent: legacy. */
  forkMaker?: AutomationMaker
  /** Fork (BAD-1592): the agent whose edit a person allowed after the maker's; host-set. */
  forkEditedBy?: AutomationMaker
  /** Fork (BAD-2103): who switched it off; host-set, absent while it is on or from before this. */
  forkSwitchedOffBy?: AutomationMaker
  /** Fork (BAD-2114): what it did when a person switched it off; host-set, kept over later edits. */
  forkSwitchedOffWork?: ForkAutomationWork
  /** Fork (BAD-1826): a run into its busy reused chat steers the running turn; absent: it waits. */
  forkBusyChat?: ForkAutomationBusyChat
  /** Fork (BAD-1861): a chat's wait wakes this chat (its Orca session); set only by its create. */
  forkWakeChat?: string
}

/** What this version stores and sends, with the fields older hosts omit. */
export type SentAutomation = Automation & Required<Pick<Automation, 'precheck' | 'reuseSession'>>

export type AutomationCreateInput = {
  /** Optional idempotency key; repeated creates return the original record. */
  creationKey?: string
  name: string
  prompt: string
  precheck?: AutomationPrecheck | null
  agentId: TuiAgent | BotAgent
  launchSetupPatch?: AutomationLaunchSetupPatch
  /** Empty or whitespace means no extras. */
  extraAgentArgs?: string
  runContext?: WorkspaceRunContext | null
  sourceContext?: TaskSourceContext | null
  bot?: AutomationBotTarget
  on?: AutomationEventTrigger[]
  once?: AutomationOnce
  /** @deprecated Legacy repo-id compatibility field required for older stored
   *  automations and clients. Pair it with runContext for new writes. */
  projectId: string
  workspaceMode: AutomationWorkspaceMode
  workspaceId?: string | null
  baseBranch?: string | null
  setupDecision?: SetupDecision
  setupTrustHash?: string
  reuseSession?: boolean
  timezone: string
  timezoneExplicit?: boolean
  rrule: string
  dtstart: number
  enabled?: boolean
  missedRunGraceMinutes?: number
  createdBy?: AutomationCreator
  /** Fork (BAD-800): sent as the create's MCP profile param; the host checks it and stores it. */
  forkMcpProfile?: string
}

export type AutomationUpdateInput = {
  launchSetupPatch?: AutomationLaunchSetupPatch
  /** Turning it on keeps a run that came due while it was off; never saved. */
  keepDueRun?: boolean
} & Partial<
  Pick<
    Automation,
    | 'name'
    | 'prompt'
    | 'precheck'
    | 'agentId'
    | 'extraAgentArgs'
    | 'runContext'
    | 'sourceContext'
    | 'bot'
    | 'on'
    | 'once'
    | 'projectId'
    | 'workspaceMode'
    | 'workspaceId'
    | 'baseBranch'
    | 'setupDecision'
    | 'setupTrustHash'
    | 'reuseSession'
    | 'timezone'
    | 'timezoneExplicit'
    | 'rrule'
    | 'dtstart'
    | 'enabled'
    | 'missedRunGraceMinutes'
    | 'createdBy'
    | 'forkMaker'
  >
> & {
    /** Fork (BAD-1826): `wait` clears a saved `steer`. */
    forkBusyChat?: ForkAutomationBusyChat
  }
