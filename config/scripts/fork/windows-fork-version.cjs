// Fork (BAD-1943): the numeric Windows version of an app version. A Windows executable's file and
// product version (the PE version block, NSIS's VIProductVersion) is four 16-bit fields, so a fork
// release's patch M.m.(p*1000+N) (FORK.md, Versions), 313001 for example, does not fit. It maps to
// M.m.p.N: 1.4.313001 is 1.4.313.1. Fork releases sort the same way in both forms (N is 1..999, a
// newer base has a larger p), and an upstream version (patch under 1000) keeps its M.m.p.0, which
// sorts below every fork release on that base. The app version itself (app.getVersion, the update
// feed, the installer's uninstall entry) stays the fork version: only these numeric fields change.
'use strict'

const FORK_RELEASES_PER_BASE = 1000
const MAX_WINDOWS_VERSION_FIELD = 65535
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/** `M.m.p.N` for a fork version, `M.m.p.0` for an upstream one; throws on what Windows cannot hold. */
function windowsNumericVersion(version) {
  const match = VERSION_RE.exec(typeof version === 'string' ? version.trim() : '')
  if (!match) {
    throw new Error(`Invalid Windows executable version: ${version}`)
  }
  const [major, minor, patch] = match.slice(1).map(Number)
  const fields =
    patch >= FORK_RELEASES_PER_BASE
      ? [
          major,
          minor,
          Math.floor(patch / FORK_RELEASES_PER_BASE),
          patch % FORK_RELEASES_PER_BASE
        ]
      : [major, minor, patch, 0]
  if (fields.some((field) => !Number.isSafeInteger(field) || field > MAX_WINDOWS_VERSION_FIELD)) {
    throw new Error(`Invalid Windows executable version: ${version}`)
  }
  return fields.join('.')
}

/**
 * electron-builder stamps the NSIS installer's VIProductVersion with M.m.p.0 of the app version
 * (AppInfo.getVersionInWeirdWindowsForm), and a fork patch does not fit its 16-bit field. The
 * overlay's beforePack swaps in the mapped form on the packager's AppInfo, which the NSIS target
 * reads after packing. The uninstaller and Orca.exe keep upstream's short M.m.0.0.
 */
function pinWindowsInstallerVersion(appInfo) {
  const numeric = windowsNumericVersion(appInfo.version)
  appInfo.getVersionInWeirdWindowsForm = () => numeric
  return numeric
}

module.exports = { pinWindowsInstallerVersion, windowsNumericVersion }

// node config/scripts/fork/windows-fork-version.cjs <version>: prints the numeric Windows version.
if (require.main === module) {
  process.stdout.write(`${windowsNumericVersion(process.argv[2])}\n`)
}
