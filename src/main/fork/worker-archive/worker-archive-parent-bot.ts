// Worker archive (FORK.md, BAD-1303): a workspace no worker made whose parent is a bot's home is
// that bot's. A local parent is read from this store's own bots; a parent in another Orca store
// (`worktree create --parent-environment`) is named by the bot homes that store's machine told this
// one about, kept in a fork table of the orchestration database so upstream's schema stays as is.
import type { ForkRuntimeParts } from '../runtime-parts'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  FORK_BOT_HOMES_CLAIMED_TEXT,
  type ForkBotHomesClaim,
  type ForkPairedBotHomes
} from '../../../shared/fork/worker-archive'
import type { RpcContext } from '../../runtime/rpc/core'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  type WorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import {
  pairedBotHomeClaims,
  type PairedBotHomesInstallation
} from './worker-archive-paired-homes-table'
import { forkTableRead, forkTableWrite } from '../fork-tables/fork-tables-client'
import { orchestrationDbClassLoading } from '../../runtime/orchestration/db/orchestration-db-class'

export type ParentOwnedWorkspace = { worktreeId: string; botName: string }

type ParentBotStore = Pick<
  RuntimeStore,
  'getBots' | 'getAllWorkspaceLineage' | 'getAllCrossStoreWorkspaceLineage'
>

export class ForkBotHomesRefusedError extends Error {
  readonly code = 'fork_bot_homes_refused'
}

/** BAD-1375: another paired device holds the claim; the caller's own work still goes ahead. */
export class ForkBotHomesClaimedError extends ForkBotHomesRefusedError {
  constructor(
    readonly installationId: string,
    readonly deviceId: string
  ) {
    super(forkBotHomesClaimedText(installationId))
  }
}

export function forkBotHomesClaimedText(installationId: string): string {
  return `${FORK_BOT_HOMES_CLAIMED_TEXT}. Nothing was recorded. If this computer was paired again, an owner runs \`orca devices reset-bot-homes ${installationId}\` on this server, and the next announce is taken.`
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

/** SQLite's `datetime('now')`, which the refusal column held before (BAD-1645). */
function sqliteNow(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}

/** BAD-2067: a claim can be the first thing this host keeps in its orchestration database, which the
 *  fork tables worker never creates: main makes it before the claim's write. */
export async function openForkBotHomesDatabase(
  runtime: ForkRuntimeParts<{ orchestration: 'getOrchestrationDb' }>
): Promise<void> {
  await orchestrationDbClassLoading()
  runtime.parts.orchestration.getOrchestrationDb()
}

/** A claim is decided only once the claims on disk are in memory: before then one could be missed. */
async function claimsLoaded(): Promise<void> {
  if (pairedBotHomeClaims.loaded) {
    return
  }
  try {
    pairedBotHomeClaims.load(await forkTableRead('pairedBotHomes.load', []))
  } catch (error) {
    console.warn('[worker-archive] reading the bot homes claims failed', error)
    throw new Error(
      'The bot homes claims cannot be read right now. Nothing was recorded; try again.'
    )
  }
}

/**
 * Applies `next` for `installationId` in memory, then awaits its write. A write that failed or timed
 * out may still have landed, so the installation is read back from the file; when that read fails
 * too, `next` stays (fail closed: only its own device may claim it). Then the call rejects, so no
 * caller acts on a claim it was not told it has.
 */
async function claimChange(
  installationId: string,
  next: PairedBotHomesInstallation,
  op: string,
  args: readonly unknown[]
): Promise<void> {
  pairedBotHomeClaims.set(installationId, next)
  if (await forkTableWrite(op, args)) {
    return
  }
  try {
    const onDisk = await forkTableRead('pairedBotHomes.loadOne', [installationId])
    if (pairedBotHomeClaims.get(installationId) === next) {
      pairedBotHomeClaims.loadOne(installationId, onDisk)
    }
  } catch (error) {
    console.warn('[worker-archive] reading a bot homes claim back failed', error)
  }
  throw new Error('The bot homes could not be saved. Nothing was recorded; try again.')
}

/**
 * Replaces every bot home kept for that machine with the ones it names now. The first paired
 * device to announce an installation owns it; another device naming it is refused. Decided in
 * memory, so two announces cannot both take a claim; answered once the claim is on disk.
 */
export async function forkRecordPairedBotHomes(
  announced: ForkPairedBotHomes,
  deviceId: string
): Promise<void> {
  await claimsLoaded()
  const id = announced.installationId
  const owner = pairedBotHomeClaims.get(id)?.owner
  if (owner && owner !== deviceId) {
    const refusal = { deviceId, refusedAt: sqliteNow() }
    pairedBotHomeClaims.refusals.set(id, refusal)
    void forkTableWrite('pairedBotHomes.refuse', [id, deviceId, refusal.refusedAt])
    throw new ForkBotHomesClaimedError(id, deviceId)
  }
  const homes = new Map(announced.homes.map((home) => [home.workspaceKey, home.name]))
  pairedBotHomeClaims.refusals.delete(id)
  await claimChange(id, { owner: deviceId, homes }, 'pairedBotHomes.record', [
    id,
    deviceId,
    announced.homes
  ])
}

/**
 * BAD-1375: the owner clears an installation's claim (a computer paired again while its old pairing
 * stays listed). The stored homes stay for cleanup; the next paired device to announce is taken.
 */
export async function forkResetBotHomesClaim(installationId: string): Promise<{ reset: boolean }> {
  await claimsLoaded()
  const current = pairedBotHomeClaims.get(installationId)
  pairedBotHomeClaims.refusals.delete(installationId)
  await claimChange(
    installationId,
    { owner: null, homes: current?.homes ?? new Map() },
    'pairedBotHomes.reset',
    [installationId]
  )
  return { reset: Boolean(current?.owner) }
}

/** BAD-1375: each claimed installation, how many homes it holds and the announce last refused. */
export function forkReadBotHomesClaims(): ForkBotHomesClaim[] {
  return [...pairedBotHomeClaims.entries()]
    .flatMap(([installationId, claim]) => {
      const refusal = pairedBotHomeClaims.refusals.get(installationId)
      return claim.owner
        ? [
            {
              installationId,
              ownerDeviceId: claim.owner,
              homes: claim.homes.size,
              ...(refusal
                ? { refusedDeviceId: refusal.deviceId, refusedAt: refusal.refusedAt }
                : {})
            }
          ]
        : []
    })
    .sort((a, b) => (a.installationId < b.installationId ? -1 : 1))
}

const FORGET_TRIES = 3

/** Writes a removed device's forget, again after a failure, so its claim does not come back. */
async function writeForget(deviceId: string): Promise<void> {
  for (let attempt = 1; attempt <= FORGET_TRIES; attempt++) {
    if (await forkTableWrite('pairedBotHomes.forgetDevice', [deviceId])) {
      return
    }
  }
  console.warn(
    `[worker-archive] A removed paired computer's bot homes are gone here but not from the file after ${FORGET_TRIES} tries; after a restart its claim needs reset-bot-homes.`
  )
}

/** A paired device was removed: the bot homes it announced go at once here, so a new pairing can
 *  announce them; the file follows through the queue. */
export function forkForgetPairedBotHomesOf(deviceId: string): void {
  for (const [installationId, claim] of pairedBotHomeClaims.entries()) {
    if (claim.owner === deviceId) {
      pairedBotHomeClaims.restore(installationId, undefined)
      pairedBotHomeClaims.refusals.delete(installationId)
    }
  }
  for (const [installationId, refusal] of pairedBotHomeClaims.refusals) {
    if (refusal.deviceId === deviceId) {
      pairedBotHomeClaims.refusals.delete(installationId)
    }
  }
  void writeForget(deviceId)
}

/** `<installationId>\n<workspaceKey>` to the bot name; empty when none was ever told. */
function readPairedBotHomes(): ReadonlyMap<string, string> {
  const found = new Map<string, string>()
  for (const [installationId, claim] of pairedBotHomeClaims.entries()) {
    for (const [workspaceKey, botName] of claim.homes) {
      found.set(homeKey(installationId, workspaceKey), botName)
    }
  }
  return found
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
  const paired = db ? readPairedBotHomes() : new Map<string, string>()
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
export function forkForgetRemovedDeviceBotHomes(deviceId: string): void {
  try {
    forkForgetPairedBotHomesOf(deviceId)
  } catch (error) {
    console.warn("[worker-archive] Forgetting a removed paired computer's bot homes failed:", error)
  }
}
