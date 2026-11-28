import { runProcess } from '@orca/process-host'

/**
 * BAD-949: macOS keeps a per-item "partition list" for the Safe Storage key. A build with an Apple
 * team id is partitioned by team id, so an update keeps its access. A build with none (a self-signed
 * or ad-hoc fork build) is partitioned by its cdhash, which changes with every update, so the first
 * keychain read after an update raises a password dialog that blocks an unattended Mac.
 */
export type ServeKeychainGrant =
  | { kind: 'stable' }
  | { kind: 'per-build'; reason: string }
  | { kind: 'unknown' }

const CODESIGN_TIMEOUT_MS = 5_000

/** The `.app` that holds `execPath` (`/X.app/Contents/MacOS/X`), or null for a bare binary. */
export function appBundlePathFor(execPath: string): string | null {
  const match = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)
  return match ? match[1] : null
}

/** Read the signature out of process (codesign never touches the keychain). */
export async function probeServeKeychainGrant(
  deps: {
    execPath?: string
    run?: typeof runProcess
  } = {}
): Promise<ServeKeychainGrant> {
  const bundle = appBundlePathFor(deps.execPath ?? process.execPath)
  if (bundle === null) {
    return { kind: 'unknown' }
  }
  let result: Awaited<ReturnType<typeof runProcess>>
  try {
    result = await (deps.run ?? runProcess)({
      program: '/usr/bin/codesign',
      args: ['-d', '--verbose=2', bundle],
      timeoutMs: CODESIGN_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024,
      killOnOutputLimit: true
    })
  } catch {
    return { kind: 'unknown' }
  }
  if (result.timedOut || result.code !== 0) {
    return { kind: 'unknown' }
  }
  // codesign prints the description on stderr.
  const output = `${result.stderr}\n${result.stdout}`
  const team = /^TeamIdentifier=(.*)$/m.exec(output)
  if (!team) {
    return { kind: 'unknown' }
  }
  const teamId = team[1].trim()
  if (teamId !== '' && teamId !== 'not set') {
    return { kind: 'stable' }
  }
  return {
    kind: 'per-build',
    reason:
      'this build has no Apple team id, so macOS would ask for the keychain password after every update'
  }
}

/** `ORCA_SERVE_KEYCHAIN=allow` keeps the keychain for a serve whose owner can answer the prompt. */
export function serveKeychainAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ORCA_SERVE_KEYCHAIN?.trim().toLowerCase() === 'allow'
}
