import type { UpdateStatus } from '../../updater/update-status-types'

export const REMOTE_SERVER_UPDATE_CAPABILITY = 'updater.remote-control.v1' as const
// The host lets phones call updater.*; older hosts refuse phones them. Automatic installs still need both.
export const REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY = 'updater.mobile.v1' as const
// The host accepts targetTag on updater.check and verifies expectedVersion atomically on updater.install.
export const REMOTE_SERVER_UPDATE_PINNED_CAPABILITY = 'updater.pinned-version.v1' as const

export type RemoteServerUpdateInstallMode =
  | 'interactive'
  | 'supervised-headless-serve'
  | 'unsupported-headless-serve'

export type RemoteServerUpdateDistribution = {
  kind: 'app' | 'server'
  arch: string
}

export type RemoteServerUpdateSupport = {
  installMode: RemoteServerUpdateInstallMode
  automatic: boolean
  reason:
    | 'available'
    | 'manual-service-update-required'
    | 'unpackaged-build'
    | 'updater-unavailable'
    | 'pinned-update-unsupported'
    | 'updates-disabled-by-policy'
    | 'disabled-by-host-policy'
  distribution?: RemoteServerUpdateDistribution
  /** Set by current orcad builds that cannot update remotely (arm64, Bun, AppImage, unwritable store). */
  manualOnly?: true
}

export type RemoteServerUpdateInstallOptions = {
  expectedVersion?: string
}

/** The pinned-install check every host applies: a supplied version must be both the offered and the staged one. */
export function assertExpectedRemoteUpdateVersion(
  expectedVersion: string | undefined,
  targetVersion: string | undefined,
  pendingVersion: string | null | undefined
): void {
  if (expectedVersion === undefined) {
    return
  }
  const expected = expectedVersion.trim()
  if (!expected || targetVersion !== expected || pendingVersion !== expected) {
    throw new Error('remote_update_version_mismatch')
  }
}

export type RemoteServerUpdaterSnapshot = {
  appVersion: string
  runtimeId: string
  support: RemoteServerUpdateSupport
  status: UpdateStatus
  /**
   * Fork (BAD-1246): the update install this host holds for busy agents, null when none holds.
   * Absent on a host that does not say, so a client never reads its silence as a cancel.
   */
  installWaiting?: RemoteServerUpdateInstallWait | null
  /** Fork (BAD-1246): the host is quitting into its update. */
  installing?: boolean
  /** Exact version pinned by updater.check({ targetTag }); callers verify download/install stay on it. */
  pinnedVersion?: string
  /** Advertised by hosts that honor targetTag + expectedVersion so updater.getStatus can be policy-gated statelessly. */
  pinnedVersionSupported?: true
}

export type RemoteServerUpdateInstallResult = {
  accepted: true
  fromVersion: string
  targetVersion: string
  runtimeId: string
  /** Fork (BAD-1227): the restart waits for these to finish, then runs by itself; absent when it runs now. */
  waiting?: RemoteServerUpdateInstallWait
}

/** Fork (BAD-1227): what an accepted install still waits on: chats mid-turn and terminal agents. */
export type RemoteServerUpdateInstallWait = {
  chats: number
  terminals: number
  /** The first few of their names, as the host's own wait lists them. */
  names: string[]
}

/** What restarting this host for an update would stop; its other agents and terminals keep running. */
export type RemoteServerUpdateRestartImpact = {
  /** Chats whose agent runs inside the app (always on Windows) or is still starting; each offers a resume afterwards. */
  chats: RemoteServerUpdateStoppedChat[]
  /** `terminal.list` ptyIds the terminal daemon doesn't hold, including spawns in flight; their shells end. */
  terminalPtyIds: string[]
  /** Plain SSH terminals open or opening; they are not in `terminal.list` and quit ends them. Absent from older hosts. */
  plainSshTerminals?: RemoteServerUpdateStoppedSshTerminal[]
}

export type RemoteServerUpdateStoppedSshTerminal = {
  targetId: string
  /** The saved SSH host's name; null when the host is gone from the list. */
  label: string | null
}

export type RemoteServerUpdateStoppedChat = {
  sessionId: string
  agent: string | null
  worktreeId: string | null
  /** The name the chat's tab shows; null until it has one. */
  title: string | null
}
