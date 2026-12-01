// Worker archive (FORK.md, BAD-1303): a workspace no worker made whose parent is a bot's home is
// that bot's. A local parent is read from this store's own bots; a parent in another Orca store
// (`worktree create --parent-environment`) is named by the bot homes that store's machine told this
// one about, kept in a fork table of the orchestration database so upstream's schema stays as is.
import type Database from '../../sqlite/sync-database'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction
} from '../../runtime/orchestration/db/lifecycle-transition'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { ForkPairedBotHomes } from '../../../shared/fork/worker-archive'
import type { RpcContext } from '../../runtime/rpc/core'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  type WorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'

export type ParentOwnedWorkspace = { worktreeId: string; botName: string }

type ParentBotStore = Pick<
  RuntimeStore,
  'getBots' | 'getAllWorkspaceLineage' | 'getAllCrossStoreWorkspaceLineage'
>

const ready = new WeakSet<Database.Database>()

function ensureTable(db: Database.Database): void {
  if (!ready.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS fork_paired_bot_homes (
      installation_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      bot_name TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (installation_id, workspace_key)
    )`)
    // BAD-1303 follow-up: the paired device that first announced an installation's homes; only
    // that device may replace them, and they go when it is removed from the paired computers.
    db.exec(`CREATE TABLE IF NOT EXISTS fork_paired_bot_home_owners (
      installation_id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL
    )`)
    ready.add(db)
  }
}

export class ForkBotHomesRefusedError extends Error {
  readonly code = 'fork_bot_homes_refused'
}

/** The paired device a bot-homes announce comes from; a local or phone caller may not send one. */
export function forkBotHomesAnnouncer(
  ctx: Pick<RpcContext, 'callerScope' | 'clientKind' | 'pairedDeviceId'>
): string {
  if (
    ctx.callerScope?.kind !== 'runtime-paired' ||
    ctx.clientKind !== 'runtime' ||
    !ctx.pairedDeviceId
  ) {
    throw new ForkBotHomesRefusedError(
      'Bot homes are taken only from a paired computer, for its own installation. Nothing was recorded.'
    )
  }
  return ctx.pairedDeviceId
}

/**
 * Replaces every bot home kept for that machine with the ones it names now. The first paired
 * device to announce an installation owns it; another device naming it is refused.
 */
export function forkRecordPairedBotHomes(
  db: Pick<OrchestrationDb, 'db'>,
  announced: ForkPairedBotHomes,
  deviceId: string
): void {
  ensureTable(db.db)
  const insert = db.db.prepare(
    'INSERT OR REPLACE INTO fork_paired_bot_homes (installation_id, workspace_key, bot_name) VALUES (?, ?, ?)'
  )
  const transaction = beginLifecycleWriteTransaction(db.db, 'fork_paired_bot_homes')
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly this column.
    const owner = db.db
      .prepare('SELECT device_id FROM fork_paired_bot_home_owners WHERE installation_id = ?')
      .get(announced.installationId) as { device_id: string } | undefined
    if (owner && owner.device_id !== deviceId) {
      throw new ForkBotHomesRefusedError(
        'Another paired computer announces the bot homes of that installation. Nothing was recorded.'
      )
    }
    db.db
      .prepare(
        'INSERT OR REPLACE INTO fork_paired_bot_home_owners (installation_id, device_id) VALUES (?, ?)'
      )
      .run(announced.installationId, deviceId)
    db.db
      .prepare('DELETE FROM fork_paired_bot_homes WHERE installation_id = ?')
      .run(announced.installationId)
    for (const home of announced.homes) {
      insert.run(announced.installationId, home.workspaceKey, home.name)
    }
    commitLifecycleWriteTransaction(db.db, transaction)
  } catch (error) {
    rollbackLifecycleWriteTransaction(db.db, transaction)
    throw error
  }
}

/** A paired device was removed: the bot homes it announced go, so a new pairing can announce them. */
export function forkForgetPairedBotHomesOf(
  db: Pick<OrchestrationDb, 'db'>,
  deviceId: string
): void {
  ensureTable(db.db)
  const transaction = beginLifecycleWriteTransaction(db.db, 'fork_paired_bot_homes')
  try {
    db.db
      .prepare(
        `DELETE FROM fork_paired_bot_homes WHERE installation_id IN
           (SELECT installation_id FROM fork_paired_bot_home_owners WHERE device_id = ?)`
      )
      .run(deviceId)
    db.db.prepare('DELETE FROM fork_paired_bot_home_owners WHERE device_id = ?').run(deviceId)
    commitLifecycleWriteTransaction(db.db, transaction)
  } catch (error) {
    rollbackLifecycleWriteTransaction(db.db, transaction)
    throw error
  }
}

/** `<installationId>\n<workspaceKey>` to the bot name; empty when none was ever told. */
function readPairedBotHomes(db: Pick<OrchestrationDb, 'db'>): ReadonlyMap<string, string> {
  try {
    ensureTable(db.db)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
    const rows = db.db
      .prepare('SELECT installation_id, workspace_key, bot_name FROM fork_paired_bot_homes')
      .all() as { installation_id: string; workspace_key: string; bot_name: string }[]
    return new Map(
      rows.map((row) => [homeKey(row.installation_id, row.workspace_key), row.bot_name])
    )
  } catch {
    return new Map()
  }
}

function homeKey(installationId: string, workspaceKey: string): string {
  return `${installationId}\n${workspaceKey}`
}

function worktreeOf(childKey: WorkspaceKey): string | null {
  const child = parseWorkspaceKey(childKey)
  return child?.type === 'worktree' ? child.worktreeId : null
}

/** Each worktree of this store whose direct parent is a bot home, here or on a paired machine. */
export function listParentOwnedWorkspaces(
  store: ParentBotStore | null | undefined,
  db: Pick<OrchestrationDb, 'db'> | null | undefined
): ParentOwnedWorkspace[] {
  if (!store) {
    return []
  }
  const found = new Map<string, string>()
  const localHomes = new Map(
    (store.getBots?.() ?? []).map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot.name])
  )
  for (const lineage of Object.values(store.getAllWorkspaceLineage?.() ?? {})) {
    const worktreeId = worktreeOf(lineage.childWorkspaceKey)
    const bot = localHomes.get(lineage.parentWorkspaceKey)
    if (worktreeId && bot) {
      found.set(worktreeId, bot)
    }
  }
  const paired = db ? readPairedBotHomes(db) : new Map<string, string>()
  for (const lineage of Object.values(store.getAllCrossStoreWorkspaceLineage?.() ?? {})) {
    const worktreeId = worktreeOf(lineage.childWorkspaceKey)
    const bot = paired.get(homeKey(lineage.parent.installationId, lineage.parent.workspaceKey))
    if (worktreeId && bot && !found.has(worktreeId)) {
      found.set(worktreeId, bot)
    }
  }
  return [...found].map(([worktreeId, botName]) => ({ worktreeId, botName }))
}

/** BAD-1303: the pass's facts of these workspaces; an unreadable `worktree ps` holds them all. */
export function parentOwnedFacts(
  store: ParentBotStore | null | undefined,
  db: Pick<OrchestrationDb, 'db'>,
  ps: { worktrees: readonly { worktreeId: string; agents: readonly unknown[] }[] } | null
): { parentOwned: ParentOwnedWorkspace[]; agentsOpen: ReadonlySet<string> | null } {
  return {
    parentOwned: listParentOwnedWorkspaces(store, db),
    agentsOpen: ps
      ? new Set(ps.worktrees.filter((row) => row.agents.length > 0).map((row) => row.worktreeId))
      : null
  }
}

/** This store's bot homes as a paired server keys them; null without an installation id. */
export function localBotHomes(
  store: Pick<RuntimeStore, 'getBots'> | null | undefined,
  installationId: string | undefined
): ForkPairedBotHomes | null {
  if (!installationId) {
    return null
  }
  return {
    installationId,
    homes: (store?.getBots?.() ?? []).map((bot) => ({
      workspaceKey: folderWorkspaceKey(bot.folderWorkspaceId),
      name: bot.name
    }))
  }
}

/** The device-removal hook (FORK.md, BAD-1303 follow-up): logged, never thrown, as the revoke happened. */
export function forkForgetRemovedDeviceBotHomes(
  runtime: { getOrchestrationDb(): Pick<OrchestrationDb, 'db'> },
  deviceId: string
): void {
  try {
    forkForgetPairedBotHomesOf(runtime.getOrchestrationDb(), deviceId)
  } catch (error) {
    console.warn("[worker-archive] Forgetting a removed paired computer's bot homes failed:", error)
  }
}
