// Server updates (FORK.md, SLRM-2310): the RPC contract. `fork.serverUpdate.*` runs on the server
// that installs (host-admin for anything that changes it); `fork.servers.*` runs on the desktop that
// asks its paired servers one at a time. No call carries an address, a checksum or a signer: the
// server reads those from its own settings.
import { z } from 'zod'
import { pairingCallerReportParams } from './pairing-caller-report-params'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const Version = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .regex(/^\d{1,6}\.\d{1,6}\.\d{1,9}$/, 'a release version such as 1.4.261002')
)
const WaitMinutes = lazyZodSchema(() =>
  z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
)
const ServerName = lazyZodSchema(() => z.string().trim().min(1).max(256))

// Plain objects with no transforms or defaults (the mobile RPC fence compares parsed shapes).
export const ForkServerUpdateStatusParams = lazyZodSchema(() => z.object({}))

export const ForkServerUpdateApplyParams = lazyZodSchema(() =>
  z.object({
    version: Version,
    /** Install a version older than the running one. */
    allowDowngrade: z.boolean().optional(),
    /** Restart without waiting for running turns. */
    now: z.boolean().optional(),
    /** Minutes to wait for running turns; the server's setting when left out. */
    waitMinutes: WaitMinutes.optional(),
    // BAD-1683: an agent's call waits for a person; an older host strips these.
    ...pairingCallerReportParams()
  })
)

export const ForkServerUpdateRollbackParams = lazyZodSchema(() =>
  z.object({
    now: z.boolean().optional(),
    waitMinutes: WaitMinutes.optional(),
    // BAD-1683: an agent's call waits for a person; an older host strips these.
    ...pairingCallerReportParams()
  })
)

/** BAD-1211: one step of an outside install's wait (dotfiles orca-server, run by the dev lane). */
export const FORK_SERVER_INSTALL_WAIT_STEPS = ['start', 'check', 'go', 'gave-up'] as const
export type ForkServerInstallWaitStep = (typeof FORK_SERVER_INSTALL_WAIT_STEPS)[number]

export const ForkServerUpdateInstallWaitParams = lazyZodSchema(() =>
  z.object({
    step: z.enum(FORK_SERVER_INSTALL_WAIT_STEPS),
    /** What installs, for the trace (the dev lane passes `dev-lane`). */
    source: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._-]{1,64}$/)
      .optional()
  })
)

export type ForkServerInstallWaitChat = {
  sessionId: string
  name: string
  workspace: string
  /** turn, turn:<tool>, children (sub-agents or background commands still running). */
  activity: string
}

export type ForkServerInstallWaitResult = {
  /** Turns that hold the install now: chats at work (less those only asking) that the restart would
   *  cut, and past the cap only those inside a tool call (BAD-1261). */
  busy: number
  chats: ForkServerInstallWaitChat[]
  /** The server's forkServerUpdateTurnWaitMinutes, the wait when the caller names none. */
  waitMinutes: number
  /** BAD-1261: chats at work that chat survive carries across the restart; they never hold it.
   *  Absent from older servers. */
  kept?: number
  /** Minutes this server has held outside installs off so far (0 when nothing holds it). */
  deferredMinutes?: number
  /** The server's forkServerUpdateInstallCapMinutes (0: no cap). */
  capMinutes?: number
  /** The hold passed the cap, so only chats inside a tool call count. */
  capped?: boolean
  /** Past the cap: chats the restart will cut that are at work but in no tool call right now. */
  passed?: ForkServerInstallWaitChat[]
}

export const ForkServersListParams = lazyZodSchema(() => z.object({}))

export const ForkServersUpdateParams = lazyZodSchema(() =>
  z.object({
    /** Paired servers by name or environment id; empty or absent with `all` means every one. */
    servers: z.array(ServerName).max(64).optional(),
    all: z.boolean().optional(),
    /** The version to install; this desktop's own when left out. */
    version: Version.optional(),
    allowDowngrade: z.boolean().optional(),
    now: z.boolean().optional(),
    waitMinutes: WaitMinutes.optional(),
    // BAD-1683: an agent's call waits for a person; an older host strips these.
    ...pairingCallerReportParams()
  })
)

export const ForkServersRollbackParams = lazyZodSchema(() =>
  z.object({
    server: ServerName,
    now: z.boolean().optional(),
    waitMinutes: WaitMinutes.optional(),
    // BAD-1683: an agent's call waits for a person; an older host strips these.
    ...pairingCallerReportParams()
  })
)

export const ForkServersRunParams = lazyZodSchema(() =>
  z.object({ runId: z.string().trim().min(1).max(64) })
)

export type ForkServerInstallKind = 'mac-app' | 'linux-server'

export type ForkServerUpdatePhase =
  | 'downloading'
  | 'verifying'
  | 'waiting'
  | 'restarting'
  | 'done'
  | 'failed'
  | 'rolled-back'

export type ForkServerUpdateJob = {
  id: string
  kind: 'update' | 'rollback'
  phase: ForkServerUpdatePhase
  fromVersion: string
  targetVersion: string
  startedAt: number
  updatedAt: number
  /** Running turns while it waits. */
  busy?: number
  message?: string
}

export type ForkServerUpdateStatus = {
  /** The release version: the resolved install's own (Info.plist or orcad/out/package.json). */
  version: string
  /** The running process's build string (orcad's `0.1.0+<hash>`), when it differs from `version`. */
  buildVersion?: string
  platform: string
  arch: string
  /** Where the release would be installed, or null with `problem` saying why it cannot be. */
  install: { kind: ForkServerInstallKind; path: string; service: string } | null
  problem?: string
  accept: boolean
  /** The version kept for a rollback, when one is kept. */
  previousVersion: string | null
  job: ForkServerUpdateJob | null
}

export type ForkServerUpdateStartResult = { job: ForkServerUpdateJob } | { current: true }

export type ForkServerRow = {
  id: string
  name: string
  /** Null when the server did not answer or has no update support. */
  status: ForkServerUpdateStatus | null
  /** unreachable, or no-support (an Orca without these methods). */
  error?: 'unreachable' | 'no-support'
  /** -1 behind this desktop, 0 the same, 1 ahead; null when either version is not comparable. */
  versus: number | null
  /** A server this desktop deployed and runs over SSH: `orca environment update` updates it. */
  sshManaged?: boolean
}

/** The state shown for a server this desktop deployed and updates over SSH. */
export const FORK_SSH_MANAGED_MESSAGE = 'ssh-managed (use orca environment update)'

export type ForkServersListResult = { version: string; servers: ForkServerRow[] }

export type ForkServerUpdateOutcome =
  | 'pending'
  | 'running'
  | 'updated'
  | 'current'
  | 'skipped'
  | 'failed'
  | 'rolled-back'

export type ForkServersRunRow = {
  id: string
  name: string
  outcome: ForkServerUpdateOutcome
  phase?: ForkServerUpdatePhase
  fromVersion?: string
  version?: string
  message?: string
}

export type ForkServersRunResult = {
  runId: string
  targetVersion: string
  done: boolean
  rows: ForkServersRunRow[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

const PHASES: readonly string[] = [
  'downloading',
  'verifying',
  'waiting',
  'restarting',
  'done',
  'failed',
  'rolled-back'
] satisfies readonly ForkServerUpdatePhase[]

function isJob(value: unknown): value is ForkServerUpdateJob {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.phase === 'string' &&
    PHASES.includes(value.phase) &&
    (value.kind === 'update' || value.kind === 'rollback') &&
    typeof value.targetVersion === 'string' &&
    typeof value.fromVersion === 'string'
  )
}

/** A server's status reply as the desktop reads it; anything else is treated as no answer. */
export function isForkServerUpdateStatus(value: unknown): value is ForkServerUpdateStatus {
  return (
    isRecord(value) &&
    typeof value.version === 'string' &&
    typeof value.accept === 'boolean' &&
    (value.job === null || value.job === undefined || isJob(value.job))
  )
}

export function isForkServerUpdateStartResult(
  value: unknown
): value is ForkServerUpdateStartResult {
  return isRecord(value) && (value.current === true || isJob(value.job))
}

/**
 * BAD-1335: Restart Now or Stop Waiting for the update install a host holds for busy agents
 * (updater.install's `waiting`), from a phone or paired client. Same permission as the install.
 */
export const ForkUpdateInstallWaitResolveParams = lazyZodSchema(() =>
  z.object({ choice: z.enum(['now', 'stop']) })
)

export type ForkUpdateInstallWaitResolveResult = {
  /** False when no update install was waiting, or a dialog on the host is open first. */
  resolved: boolean
}
