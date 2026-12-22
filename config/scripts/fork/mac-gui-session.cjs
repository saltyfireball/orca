// BAD-2043: generate-node-compile-cache launches the packaged app and waits for Electron's app
// ready. On macOS that needs a GUI (Aqua) session for the build user: the release runners run as
// a LaunchDaemon user of their own (BAD-2018, FORK.md "Mac runner user"), which has none, and the
// app sat in its 60 s wait instead of reaching ready (about 1 s under a GUI login). Electron has no
// headless mode on macOS (ozone's headless platform is Linux only), so the step is skipped there.
const { spawnSync } = require('node:child_process')

const LAUNCHCTL = '/bin/launchctl'
const PROBE_TIMEOUT_MS = 5_000

/**
 * The build user's GUI launchd domain (gui/<uid>) exists only while that user has a GUI login.
 * Returns the reason when launchctl ran and found none; null when it found one, or could not
 * tell (no launchctl, not a Mac, no uid), so generation runs as before.
 */
function macGuiSessionMissing({
  uid = typeof process.getuid === 'function' ? process.getuid() : undefined,
  launchctlPath = LAUNCHCTL,
  timeoutMs = PROBE_TIMEOUT_MS
} = {}) {
  if (typeof uid !== 'number') {
    return null
  }
  const result = spawnSync(launchctlPath, ['print', `gui/${uid}`], {
    stdio: 'ignore',
    timeout: timeoutMs
  })
  if (result.error || result.signal || result.status === 0) {
    return null
  }
  return `the build user (uid ${uid}) has no GUI session (launchctl print gui/${uid} exited ${result.status})`
}

/** The log line for a skipped Mac generation; the app still enables its per-user cache. */
function macGuiSessionSkipMessage(platform, arch, reason) {
  return (
    `[generate-node-compile-cache] skipped target ${platform}/${arch}: ${reason}, so the ` +
    'packaged app cannot reach app ready. The app ships without a prebuilt compile cache and ' +
    'fills its per-user cache on first launch (BAD-2043).'
  )
}

module.exports = { macGuiSessionMissing, macGuiSessionSkipMessage }
