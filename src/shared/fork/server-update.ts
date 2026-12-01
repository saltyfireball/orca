// Server updates (FORK.md, SLRM-2310): the settings, version rules and release manifest parsers
// shared by a paired server (which downloads, checks and installs a release) and the desktop that
// asks it to. No node imports: this file is also bundled into the renderer.

/** The fork's own releases. Each version's files are under `<base>/download/v<version>/`. */
export const FORK_SERVER_UPDATE_DEFAULT_RELEASES_URL =
  'https://github.com/saltyfireball/orca/releases'
/** SHA-1 of the self-signed certificate Blackfish builds are signed with (FORK.md, SLRM-1357). */
export const FORK_SERVER_UPDATE_DEFAULT_MAC_CERT_SHA1 = 'c5e8485cb550edea627fda93ead7cf1975ed3710'
export const FORK_SERVER_UPDATE_MAC_BUNDLE_ID = 'com.saltyfireball.orca'
export const FORK_SERVER_UPDATE_DEFAULT_TURN_WAIT_MINUTES = 30
export const FORK_SERVER_UPDATE_DEFAULT_READY_SECONDS = 180
export const FORK_SERVER_UPDATE_MAX_TURN_WAIT_MINUTES = 24 * 60
/** BAD-1261: how long an outside install may be held off before it goes ahead between tool calls. */
export const FORK_SERVER_UPDATE_DEFAULT_INSTALL_CAP_MINUTES = 120
export const FORK_SERVER_UPDATE_MAX_INSTALL_CAP_MINUTES = 7 * 24 * 60
export const FORK_SERVER_UPDATE_LINUX_SUMS_FILE = 'orca-server-sha256sums.txt'
export const FORK_SERVER_UPDATE_MAC_MANIFEST_FILE = 'latest-mac.yml'

export type ForkServerUpdateSettings = {
  /** Fork server updates: this host takes update and rollback requests from paired desktops (host-admin); unset is on. */
  forkServerUpdateAccept?: boolean
  /** Fork server updates: where this host downloads releases from (https); unset is the fork's GitHub releases. Set it in the Settings file. */
  forkServerUpdateReleasesUrl?: string
  /** Fork server updates: SHA-1 of the certificate a macOS app must be signed with before it is installed; unset is the fork's. Set it in the Settings file. */
  forkServerUpdateMacCertSha1?: string
  /** Fork server updates: an Apple Team ID whose Developer ID signature a macOS app may also carry, beside the certificate pin; unset is none. Set it in the Settings file. */
  forkServerUpdateMacTeamId?: string
  /** Fork server updates: minutes a server waits for its running turns to finish before it gives up; unset is 30. */
  forkServerUpdateTurnWaitMinutes?: number
  /** Fork server updates: minutes an outside install (orca servers install-wait) may be held off by running turns; after that it goes ahead at the first moment no turn it would cut is inside a tool call. An install a phone or paired client asks for (Restart Orca) goes ahead after the same time. 0 holds it for as long as turns run; unset is 120. */
  forkServerUpdateInstallCapMinutes?: number
  /** Fork server updates: seconds a restarted server has to come up before the old version is put back; unset is 180. */
  forkServerUpdateReadySeconds?: number
  /** Fork server updates: put the old version back when the new one does not come up; unset is on. */
  forkServerUpdateAutoRollback?: boolean
  /** Fork server updates: when this desktop starts on a new version, update every paired server to it. Off unless true. */
  forkServerUpdateAuto?: boolean
}

export type ForkServerUpdateConfig = {
  accept: boolean
  releasesUrl: string
  macRequirement: string
  turnWaitMinutes: number
  installCapMinutes: number
  readySeconds: number
  autoRollback: boolean
  auto: boolean
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback
}

/** BAD-1261, BAD-1335: the install cap alone, which needs none of the other settings to be valid. */
export function forkServerUpdateInstallCapMinutes(source: ForkServerUpdateSettings): number {
  return clampInt(
    source.forkServerUpdateInstallCapMinutes,
    FORK_SERVER_UPDATE_DEFAULT_INSTALL_CAP_MINUTES,
    0,
    FORK_SERVER_UPDATE_MAX_INSTALL_CAP_MINUTES
  )
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** An https address, or plain http on loopback (a local build feed); no credentials, query or fragment. */
export function normalizeForkReleasesUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null
  }
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  const secure =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  if (!secure || url.username || url.password || url.search || url.hash) {
    return null
  }
  return url.toString().replace(/\/+$/, '')
}

/** Apple's marker OIDs: the Developer ID certificate authority and a Developer ID Application leaf. */
const DEVELOPER_ID_CA_OID = '1.2.840.113635.100.6.2.6'
const DEVELOPER_ID_APPLICATION_OID = '1.2.840.113635.100.6.1.13'

/**
 * The codesign requirement a downloaded app must meet: the certificate pin, and once a Team ID is
 * set also a Developer ID signature of that team. Both stay accepted so a server that moved to the
 * Developer ID releases can still roll back to, and be updated from, a self-signed build (BAD-971).
 */
export function forkMacCodeRequirement(
  settings: Pick<
    ForkServerUpdateSettings,
    'forkServerUpdateMacCertSha1' | 'forkServerUpdateMacTeamId'
  >
): string | null {
  const cert = (
    settings.forkServerUpdateMacCertSha1?.trim() || FORK_SERVER_UPDATE_DEFAULT_MAC_CERT_SHA1
  ).toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(cert)) {
    return null
  }
  const pinned = `certificate leaf = H"${cert}"`
  const team = settings.forkServerUpdateMacTeamId?.trim()
  if (!team) {
    return `identifier "${FORK_SERVER_UPDATE_MAC_BUNDLE_ID}" and ${pinned}`
  }
  if (!/^[A-Z0-9]{10}$/.test(team)) {
    return null
  }
  const developerId = `anchor apple generic and certificate 1[field.${DEVELOPER_ID_CA_OID}] exists and certificate leaf[field.${DEVELOPER_ID_APPLICATION_OID}] exists and certificate leaf[subject.OU] = "${team}"`
  return `identifier "${FORK_SERVER_UPDATE_MAC_BUNDLE_ID}" and ((${developerId}) or ${pinned})`
}

/** Settings as the update code uses them. A bad URL or pin is an error, never a fallback. */
export function readForkServerUpdateConfig(
  settings: ForkServerUpdateSettings | null | undefined
): ForkServerUpdateConfig | { error: string } {
  const source = settings ?? {}
  const releasesUrl = normalizeForkReleasesUrl(
    source.forkServerUpdateReleasesUrl ?? FORK_SERVER_UPDATE_DEFAULT_RELEASES_URL
  )
  if (!releasesUrl) {
    return { error: 'forkServerUpdateReleasesUrl must be an https address' }
  }
  const macRequirement = forkMacCodeRequirement(source)
  if (!macRequirement) {
    return {
      error:
        'forkServerUpdateMacCertSha1 must be 40 hex digits and forkServerUpdateMacTeamId 10 letters or digits'
    }
  }
  return {
    accept: source.forkServerUpdateAccept !== false,
    releasesUrl,
    macRequirement,
    turnWaitMinutes: clampInt(
      source.forkServerUpdateTurnWaitMinutes,
      FORK_SERVER_UPDATE_DEFAULT_TURN_WAIT_MINUTES,
      0,
      FORK_SERVER_UPDATE_MAX_TURN_WAIT_MINUTES
    ),
    installCapMinutes: forkServerUpdateInstallCapMinutes(source),
    readySeconds: clampInt(
      source.forkServerUpdateReadySeconds,
      FORK_SERVER_UPDATE_DEFAULT_READY_SECONDS,
      30,
      3600
    ),
    autoRollback: source.forkServerUpdateAutoRollback !== false,
    auto: source.forkServerUpdateAuto === true
  }
}

/** A published release version: three numbers and nothing else (local builds carry a suffix). */
export function isForkReleaseVersion(version: string): boolean {
  return /^\d{1,6}\.\d{1,6}\.\d{1,9}$/.test(version)
}

/**
 * A process's release version from its host's version and the release stamped into
 * ORCA_APP_VERSION. The desktop's version is a release; orcad reports a build string
 * (`0.1.0+<hash>`) and stamps its install's release at start-up, which is used instead.
 */
export function pickForkReleaseVersion(hostVersion: string, stamped: string | undefined): string {
  if (isForkReleaseVersion(hostVersion)) {
    return hostVersion
  }
  const release = stamped?.trim()
  return release && isForkReleaseVersion(release) ? release : hostVersion
}

/**
 * Orders two versions by their leading three numbers; a version with a suffix (a local build)
 * sorts below the same numbers without one. Null when either has no leading three numbers.
 */
export function compareForkVersions(left: string, right: string): number | null {
  const parse = (value: string): { parts: number[]; suffix: boolean } | null => {
    const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(value.trim())
    return match
      ? { parts: [Number(match[1]), Number(match[2]), Number(match[3])], suffix: match[4] !== '' }
      : null
  }
  const a = parse(left)
  const b = parse(right)
  if (!a || !b) {
    return null
  }
  for (let index = 0; index < 3; index += 1) {
    const diff = a.parts[index] - b.parts[index]
    if (diff !== 0) {
      return Math.sign(diff)
    }
  }
  return a.suffix === b.suffix ? 0 : a.suffix ? -1 : 1
}

/** The address of one file of one release. */
export function forkReleaseAssetUrl(releasesUrl: string, version: string, file: string): string {
  if (!isForkReleaseVersion(version) || !/^[A-Za-z0-9._-]+$/.test(file)) {
    throw new Error(`not a release file: ${version} ${file}`)
  }
  return `${releasesUrl}/download/v${version}/${file}`
}

export type ForkMacReleaseManifest = { version: string; file: string; sha512: string }

/** The top-level `version`, `path` and `sha512` of an electron-builder latest-mac.yml. */
export function parseForkMacManifest(text: string): ForkMacReleaseManifest | null {
  const top = (key: string): string | null => {
    const match = new RegExp(`^${key}:[ \\t]*['"]?([^'"\\r\\n]+?)['"]?[ \\t]*$`, 'm').exec(text)
    return match?.[1] ?? null
  }
  const version = top('version')
  const file = top('path')
  const sha512 = top('sha512')
  if (!version || !file || !sha512) {
    return null
  }
  if (!/^[A-Za-z0-9._-]+\.zip$/.test(file) || !/^[A-Za-z0-9+/]{86}==$/.test(sha512)) {
    return null
  }
  return { version, file, sha512 }
}

/** The lowercase sha256 a sha256sum manifest gives for `file`, or null. */
export function parseForkSha256Sums(text: string, file: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})[ \t]+\*?(\S+)[ \t]*$/.exec(line)
    if (match && match[2] === file) {
      return match[1].toLowerCase()
    }
  }
  return null
}

/** The Linux server tarball for a Node architecture; null where the fork publishes none. */
export function forkLinuxServerTarball(arch: string): string | null {
  return arch === 'x64' || arch === 'arm64' ? `orca-server-linux-${arch}.tar.gz` : null
}

/** The server update keys of a whole settings object, each only when it has the right type. */
export function pickForkServerUpdateSettings(value: unknown): ForkServerUpdateSettings {
  if (typeof value !== 'object' || value === null) {
    return {}
  }
  const source: Record<string, unknown> = { ...value }
  const picked: ForkServerUpdateSettings = {}
  const bool = (key: keyof ForkServerUpdateSettings): boolean | undefined =>
    typeof source[key] === 'boolean' ? source[key] : undefined
  const text = (key: keyof ForkServerUpdateSettings): string | undefined =>
    typeof source[key] === 'string' ? source[key] : undefined
  const num = (key: keyof ForkServerUpdateSettings): number | undefined =>
    typeof source[key] === 'number' ? source[key] : undefined
  const entries: [keyof ForkServerUpdateSettings, unknown][] = [
    ['forkServerUpdateAccept', bool('forkServerUpdateAccept')],
    ['forkServerUpdateReleasesUrl', text('forkServerUpdateReleasesUrl')],
    ['forkServerUpdateMacCertSha1', text('forkServerUpdateMacCertSha1')],
    ['forkServerUpdateMacTeamId', text('forkServerUpdateMacTeamId')],
    ['forkServerUpdateTurnWaitMinutes', num('forkServerUpdateTurnWaitMinutes')],
    ['forkServerUpdateInstallCapMinutes', num('forkServerUpdateInstallCapMinutes')],
    ['forkServerUpdateReadySeconds', num('forkServerUpdateReadySeconds')],
    ['forkServerUpdateAutoRollback', bool('forkServerUpdateAutoRollback')],
    ['forkServerUpdateAuto', bool('forkServerUpdateAuto')]
  ]
  return Object.assign(
    picked,
    Object.fromEntries(entries.filter(([, entry]) => entry !== undefined))
  )
}
