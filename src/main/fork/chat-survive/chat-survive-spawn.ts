// SLRM-1394: the spawn hook that runs a Claude provider supervisor under a chat-survive broker.
// Off unless the forkChatSurvive setting is on. Any doubt (no config, an unexpected spawn, no
// private socket folder, no broker entry on disk, a spawn that throws) spawns exactly as today,
// so there is never a second writer and never a provider without its supervisor.
import { join } from 'node:path'
import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import type { ProviderProcessSpawner } from '../../provider-process/provider-process-spawn'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { chatSurviveAdoptedChild } from './chat-survive-adopted-child'
import {
  chatSurviveClaimStopping,
  hasChatSurviveClaim,
  stopChatSurviveClaim,
  takeChatSurviveClaim
} from './chat-survive-claims'
import {
  chatSurviveLaunchDiff,
  chatSurviveLaunchPrintAsync,
  type ChatSurviveLaunchPrint
} from './chat-survive-launch-hash'
import { isProviderSupervisorSpawn, planChatSurviveBrokerSpawn } from './chat-survive-launch'
import { chatSurviveReadySocketDir } from './chat-survive-launch-ready'
import { claudeSessionAccountPins } from '../claude-account-move/claude-session-account-pins'
import { noteCommandGuardChatAdopted } from '../command-guards/command-guards-chat-registry'
import { markForkLegacyProviderLaunch } from './chat-survive-legacy-launch'
import { noteChatSurviveAdopted } from './chat-survive-kept-writer'
import {
  dropChatSurviveBroker,
  registerChatSurviveBroker,
  removeChatSurviveRecord,
  writeChatSurviveRecord,
  type ChatSurviveEntry,
  type ChatSurviveRecord
} from './chat-survive-registry'
import { createChatSurviveStreamTracker } from './chat-survive-stream-mark'

export type ChatSurviveSpawnConfig = {
  enabled: boolean
  /** Where each broker's socket and token are kept for a later app run (phase 5). */
  recordDir: string
  /** Read only while the setting is on. */
  entryPath: string
  /**
   * BAD-1205: upstream's native launcher. A broker given it runs the provider through it, not
   * through a second Electron runtime; without it (or when the broker cannot use it) the broker
   * runs the supervisor as before.
   */
  providerExecPath?: string
}

let readConfig: (() => ChatSurviveSpawnConfig | null) | null = null

/** Set once by the desktop app; orcad and tests never set it, so the feature stays off there. */
export function setChatSurviveConfigReader(
  reader: (() => ChatSurviveSpawnConfig | null) | null
): void {
  readConfig = reader
}

/** True while the setting is on; a hand-off checks it again at quit, not only at spawn. */
export function chatSurviveEnabled(): boolean {
  return chatSurviveConfig() !== null
}

/** The config while the setting is on, else null. */
export function chatSurviveConfig(): ChatSurviveSpawnConfig | null {
  try {
    const config = readConfig?.() ?? null
    return config?.enabled === true ? config : null
  } catch {
    return null
  }
}

const SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * The record's file name: the Orca session id (when it is a plain id) and the broker pid, so a
 * later broker for the same session never shares a file with one that is still stopping.
 */
export function chatSurviveRecordName(
  env: Record<string, string | undefined>,
  brokerPid: number
): string {
  const sessionId = env[ORCA_AGENT_SESSION_ID_ENV]
  const prefix = sessionId && SAFE_SESSION_ID.test(sessionId) ? sessionId : 'session'
  return `${prefix}.${brokerPid}.json`
}

function launchField(launch: ChatSurviveLaunchPrint | null): { launch?: ChatSurviveLaunchPrint } {
  return launch === null ? {} : { launch }
}

/** Whether an account move pinned this chat (BAD-946); a pin that cannot be read counts as one. */
function chatHasAccountPin(sessionId: string | undefined): boolean {
  if (sessionId === undefined) {
    return true
  }
  try {
    return claudeSessionAccountPins().get(sessionId) !== undefined
  } catch {
    return true
  }
}

/** More names than any real difference has; a log line stays one line. */
const MAX_LOGGED_PARTS = 40

/**
 * Why a surviving provider is not adopted: null when this start would launch the same provider,
 * else the names of the launch parts that differ (arg flags and env keys, never their values).
 */
function launchRefusal(
  saved: ChatSurviveLaunchPrint | undefined,
  now: ChatSurviveLaunchPrint | null,
  env: Record<string, string | undefined>
): string | null {
  if (!saved || !now) {
    return 'no launch fingerprint to compare'
  }
  const differs = chatSurviveLaunchDiff(saved, now, {
    accountEnvIsNoDifference: !chatHasAccountPin(env[ORCA_AGENT_SESSION_ID_ENV])
  })
  if (differs.length === 0) {
    return null
  }
  const more = differs.length - MAX_LOGGED_PARTS
  return `launch differs in: ${differs.slice(0, MAX_LOGGED_PARTS).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** How long the adoption check may take to read the launch's files before it refuses. */
let adoptionCheckMs = 10_000

export function setChatSurviveAdoptionCheckMsForTests(ms: number | null): void {
  adoptionCheckMs = ms ?? 10_000
}

/**
 * BAD-1652: the adoption check, off the spawn path: null when this start launches the provider
 * that runs, else why not. A file that cannot be read differs from one that could; a read that
 * does not finish in time refuses. Never rejects.
 */
async function adoptionRefusal(
  saved: ChatSurviveLaunchPrint | undefined,
  spec: ProcessSpec,
  env: Record<string, string | undefined>
): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), adoptionCheckMs)
  })
  try {
    const now = await Promise.race([chatSurviveLaunchPrintAsync(spec, env), late])
    return now === 'late'
      ? 'its launch files could not be read in time'
      : launchRefusal(saved, now, env)
  } catch {
    return 'its launch could not be checked'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Saves the record off the spawn path; the broker is watched from now on either way. A record that
 * cannot be saved drops the broker from hand-off, so it stops at quit as today, and its exit
 * removes the record after any write still in flight.
 */
function saveRecord(
  child: ChildProcessWithoutNullStreams,
  path: string,
  record: ChatSurviveRecord,
  entry: ChatSurviveEntry | null,
  options: { privateDir?: boolean; before?: Promise<unknown>; stillWanted?: () => boolean } = {}
): void {
  void writeChatSurviveRecord(path, record, options).catch(() => {
    // Without a record the broker cannot be adopted later; it still stops on the next app start.
    if (entry) {
      dropChatSurviveBroker(entry)
    }
  })
  child.once('exit', () => void removeChatSurviveRecord(path))
}

/**
 * The provider child for a chat whose broker startup recovery claimed (phase 5): the broker's
 * socket in place of a new spawn. Taken once; null when there is no claim for this chat. A claim
 * is taken even if the setting went off since, because its provider is running either way.
 */
function adoptedChild(
  spec: ProcessSpec,
  env: Record<string, string | undefined>
): ChildProcessWithoutNullStreams | null {
  const sessionId = env[ORCA_AGENT_SESSION_ID_ENV]
  if (!sessionId) {
    return null
  }
  // One writer per chat: no fresh provider, of any shape, while a surviving one may still write.
  if (chatSurviveClaimStopping(sessionId)) {
    throw new Error('the chat-survive provider for this chat is still stopping')
  }
  if (!isProviderSupervisorSpawn(spec)) {
    if (hasChatSurviveClaim(sessionId)) {
      throw new Error('the chat-survive provider for this chat is held for adoption')
    }
    return null
  }
  const claim = takeChatSurviveClaim(sessionId)
  if (!claim) {
    return null
  }
  // A provider started otherwise (model, permissions, MCP, cwd) is not the one this start expects.
  // BAD-1652: checked off the spawn path; the child holds its input and output until it passes.
  let refused: boolean | null = null
  const admitted = adoptionRefusal(claim.record.launch, spec, env).then((refusal) => {
    refused = refusal !== null
    if (refusal !== null) {
      // Once per refusal: the claim is gone, so the next start spawns as today. The reason also
      // goes on the child's stderr, which upstream's trace keeps (SLRM-2411). Part names only.
      console.warn(
        `[fork-chat-survive] chat ${sessionId}: surviving provider not adopted, ${refusal}`
      )
      stopChatSurviveClaim(claim)
    } else {
      // BAD-764: its command guard hook was registered by the app that started it.
      noteCommandGuardChatAdopted(sessionId)
    }
    return refusal
  })
  const tracker = createChatSurviveStreamTracker(claim.mark)
  const child = chatSurviveAdoptedChild({
    connection: claim.connection,
    brokerPid: claim.record.brokerPid,
    mark: claim.mark,
    tracker,
    admitted
  })
  // Without its record the broker could not be adopted again; this run then owns the provider and
  // stops it at quit, as today.
  const entry = registerChatSurviveBroker({
    child,
    record: claim.record,
    recordPath: claim.recordPath,
    adopted: { tracker, fenceFloor: claim.fence }
  })
  // A refused claim's record is not written again: the claim's stop removes it.
  saveRecord(child, claim.recordPath, claim.record, entry, {
    before: admitted,
    stillWanted: () => refused === false
  })
  noteChatSurviveAdopted(sessionId, child)
  return child
}

function piped(child: ChildProcess): child is ChildProcessWithoutNullStreams {
  return child.stdin !== null && child.stdout !== null && child.stderr !== null
}

/** A surviving provider is held, or still stopping, for this chat: its start must reach the hook. */
function heldForAdoption(env: Record<string, string | undefined>): boolean {
  const sessionId = env[ORCA_AGENT_SESSION_ID_ENV]
  return (
    sessionId !== undefined &&
    (hasChatSurviveClaim(sessionId) || chatSurviveClaimStopping(sessionId))
  )
}

/**
 * Wraps the spawner given to the managed provider process, once per provider spawn. A spawn that
 * can run under a broker (the setting is on and the broker entry and socket folder are ready),
 * or whose chat has a surviving provider held, asks upstream for its Node supervisor
 * (chat-survive-legacy-launch.ts); spawns of anything but that supervisor pass through untouched.
 */
export function forkChatSurviveSpawner(
  base: ProviderProcessSpawner,
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  /** The private socket folder, or null when it or the broker entry is not ready. */
  readySocketDir: (entryPath: string) => string | null = chatSurviveReadySocketDir
): ProviderProcessSpawner {
  const config = platform === 'darwin' || platform === 'linux' ? chatSurviveConfig() : null
  const socketDir = config ? readySocketDir(config.entryPath) : null
  const spawner: ProviderProcessSpawner = (spec) => {
    const adopted = adoptedChild(spec, env)
    if (adopted) {
      return adopted
    }
    if (!config) {
      return base(spec)
    }
    const plan = planChatSurviveBrokerSpawn(spec, {
      entryPath: config.entryPath,
      socketDir,
      providerExec: config.providerExecPath ?? null
    })
    if (!plan) {
      return base(spec)
    }
    const child = base(plan.spawn)
    const brokerPid = child.pid
    // Without its pid or its pipes the broker cannot be watched; it stops at quit as today.
    if (brokerPid === undefined || !piped(child)) {
      return child
    }
    const sessionId = env[ORCA_AGENT_SESSION_ID_ENV] ?? null
    const record: ChatSurviveRecord = {
      v: 1,
      sessionId,
      brokerPid,
      socketPath: plan.socketPath,
      token: plan.token
    }
    const entryRecord = sessionId === null ? null : { ...record, sessionId }
    // BAD-1652: the launch print's files are read off the spawn path; the record is written with
    // it. Until it lands the broker is not adoptable, so a quit in that moment stops it as today.
    const launched = chatSurviveLaunchPrintAsync(spec, env).then(
      (print) => {
        Object.assign(record, launchField(print))
        if (entryRecord) {
          Object.assign(entryRecord, launchField(print))
        }
      },
      () => undefined
    )
    const recordPath = join(config.recordDir, chatSurviveRecordName(env, brokerPid))
    // Registered now, so its output is counted from the first byte; the record follows.
    const entry =
      entryRecord === null
        ? null
        : registerChatSurviveBroker({ child, record: entryRecord, recordPath })
    saveRecord(child, recordPath, record, entry, { privateDir: true, before: launched })
    return child
  }
  if (socketDir !== null || heldForAdoption(env)) {
    markForkLegacyProviderLaunch(spawner)
  }
  return spawner
}
