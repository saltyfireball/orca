// FORK.md "Agent profiles" (BAD-741): what a Task's worker was first started with under `--profile`
// (and `--mcp-profile`), so a start with no spec text (`--task`, `--retry-of`), a follow-up and an
// automatic retry start the same way: the preamble, the agent, the permission mode, the account
// (its id or the profile's own name for it, never a credential) and the MCP profile name. One
// fork-owned table of the orchestration database, created on first use; upstream never reads it.
// The table lives in memory and is written through the fork tables queue (BAD-1645).
import {
  FORK_AGENT_PROFILE_PERMISSION_MODES,
  type ForkAgentProfilePermissionMode
} from '../../../shared/fork/agent-profiles/agent-profiles-types'
import { ForkKeyedTable, loadedRows } from '../fork-tables/fork-keyed-table'
import { forkTableWrite } from '../fork-tables/fork-tables-client'

type Handle = {
  getDispatchContextById: (id: string) => { task_id: string } | undefined | null
}

export type ForkTaskLaunch = {
  /** The profile's name; empty when only `--mcp-profile` was given. */
  profile: string
  preamble: string
  agent?: string
  permissionMode?: ForkAgentProfilePermissionMode
  account?: string
  mcpProfile?: string
}

// The worker preamble is built right after the start stores this, in the same start.
const recent = new Map<string, string>()
const RECENT_MAX = 500
/** Saves still landing, by Task: a start answers after its Task's launch is on disk. */
const saving = new Map<string, Promise<boolean>>()

function text(row: Record<string, unknown>, key: string): string | undefined {
  const value = row[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** Tasks started under one profile share its preamble: keep one copy of each text. */
const texts = new Map<string, string>()
function shared(value: string): string {
  const known = texts.get(value)
  if (known !== undefined) {
    return known
  }
  texts.set(value, value)
  return value
}

function launchOf(fields: Record<string, unknown>): ForkTaskLaunch {
  const mode = FORK_AGENT_PROFILE_PERMISSION_MODES.find(
    (entry) => entry === text(fields, 'permission_mode')
  )
  const agent = text(fields, 'agent')
  const account = text(fields, 'account')
  const mcpProfile = text(fields, 'mcp_profile')
  return {
    profile: text(fields, 'profile') ?? '',
    preamble: shared(text(fields, 'preamble') ?? ''),
    ...(agent ? { agent } : {}),
    ...(mode ? { permissionMode: mode } : {}),
    ...(account ? { account } : {}),
    ...(mcpProfile ? { mcpProfile } : {})
  }
}

const launches = new ForkKeyedTable<ForkTaskLaunch>('taskLaunches.load', (rows) =>
  loadedRows(rows).map((row) => [String(row.task_id), launchOf(row)] as const)
)

function remember(taskId: string, preamble: string): void {
  recent.delete(taskId)
  if (!preamble) {
    return
  }
  recent.set(taskId, preamble)
  if (recent.size > RECENT_MAX) {
    const oldest = recent.keys().next()
    if (!oldest.done) {
      recent.delete(oldest.value)
    }
  }
}

function read(taskId: string): ForkTaskLaunch | null {
  return launches.get(taskId) ?? null
}

function save(taskId: string, launch: ForkTaskLaunch): void {
  launches.set(taskId, { ...launch, preamble: shared(launch.preamble) })
  remember(taskId, launch.preamble)
  const write = forkTableWrite('taskLaunches.save', [taskId, launch])
  saving.set(taskId, write)
  void write.then(() => {
    if (saving.get(taskId) === write) {
      saving.delete(taskId)
    }
  })
}

/** Resolves once every Task launch saved so far is on disk, or failed (logged by the queue). */
export async function forkTaskLaunchesSaved(): Promise<void> {
  await Promise.all(saving.values())
}

function keeps(launch: ForkTaskLaunch): boolean {
  return Boolean(launch.preamble || launch.permissionMode || launch.account || launch.mcpProfile)
}

/** The Task a start continues: a follow-up's or retry's Dispatch, else the Task it names. */
export function forkContinuedTaskId(
  handle: Handle,
  taskId: string | undefined,
  continuesDispatchId: string | undefined
): string | undefined {
  return (
    (continuesDispatchId
      ? handle.getDispatchContextById(continuesDispatchId)?.task_id
      : undefined) ?? taskId
  )
}

export function forkReadTaskLaunch(_handle: Handle, taskId: string): ForkTaskLaunch | null {
  return read(taskId)
}

/**
 * At a worker start: a start under its own `--profile` or `--mcp-profile` keeps what it started
 * with for the Task; any other start of a Task that has a row, or that continues a Dispatch whose
 * Task has one, takes it up again, unchanged, so a later policy can narrow it but never widen it.
 */
export function forkStoreTaskProfilePreamble(
  handle: Handle,
  taskId: string,
  started: ForkTaskLaunch | undefined,
  continuesDispatchId: string | undefined
): void {
  if (started && keeps(started)) {
    save(taskId, started)
    return
  }
  if (started) {
    return
  }
  const own = read(taskId)
  if (own) {
    remember(taskId, own.preamble)
    return
  }
  const from = continuesDispatchId
    ? handle.getDispatchContextById(continuesDispatchId)?.task_id
    : undefined
  const carried = from && from !== taskId ? read(from) : null
  if (carried) {
    save(taskId, carried)
  }
}

export function forkTaskProfilePreamble(taskId: string): string | undefined {
  return recent.get(taskId)
}

export function resetForkTaskProfilePreamblesForTests(): void {
  recent.clear()
  saving.clear()
}
