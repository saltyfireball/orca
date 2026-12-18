// Fork (BAD-1947): the Windows numeric version of a fork release.
//
// A Windows PE (and an NSIS installer's VIProductVersion) carries its version as four 16-bit
// numbers. A fork release is M.m.(p*1000+N) (FORK.md, Versions), so its third part (313001 for
// base 1.4.313, release 1) is over the limit: upstream's Rust executable build refuses it, resedit
// clamps it to 65535 and makensis keeps only its low 16 bits. A fork version maps to M.m.p.N
// instead (1.4.313001 -> 1.4.313.1), which orders the same way as the fork versions, since N runs
// 1 to 999. Only these numeric fields change: the app, the feed (latest.yml, stable.yml), the
// uninstall entry and the string ProductVersion keep the semver version, which is what
// electron-updater compares.
//
//   node config/scripts/fork/windows-pe-version.cjs 1.4.313001     prints 1.4.313.1
'use strict'

const { resolve } = require('node:path')

// Upstream's own limit (windows-rust-executable-build.mjs): 65535 is left out.
const MAX_PART = 65534
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/**
 * M.m.p.N for a fork version whose third part is over the PE limit; null for any other version,
 * which keeps upstream's handling. Throws for a fork-sized third part that is no fork version.
 */
function forkWindowsPeVersion(version) {
  const match = VERSION.exec(typeof version === 'string' ? version : '')
  if (!match) {
    return null
  }
  const [major, minor, patch] = match.slice(1).map(Number)
  if (patch <= MAX_PART) {
    return null
  }
  const base = Math.floor(patch / 1000)
  const release = patch % 1000
  if (release < 1 || major > MAX_PART || minor > MAX_PART || base > MAX_PART) {
    throw new Error(
      `Invalid Windows executable version: ${version} (no fork version M.m.(p*1000+N))`
    )
  }
  return `${major}.${minor}.${base}.${release}`
}

/** The numeric version Windows shows for any release version: a fork's mapped, else M.m.p.0. */
function windowsPeVersion(version) {
  const fork = forkWindowsPeVersion(version)
  if (fork) {
    return fork
  }
  const match = VERSION.exec(typeof version === 'string' ? version : '')
  if (!match) {
    throw new Error(`Invalid Windows executable version: ${version}`)
  }
  return `${match.slice(1).join('.')}.0`
}

/**
 * electron-builder's NSIS target stamps the installer's VIProductVersion from
 * appInfo.getVersionInWeirdWindowsForm(), which has no config of its own. For a fork version
 * this instance answers the mapped version instead; any other version is left to upstream.
 */
function pinForkWindowsInstallerVersion(appInfo) {
  const fork = forkWindowsPeVersion(appInfo.version)
  if (fork) {
    appInfo.getVersionInWeirdWindowsForm = () => fork
  }
  return fork
}

/** The overlay's afterPack for a Windows build: pin the installer version, then upstream's. */
function forkWindowsAfterPack(upstreamAfterPack) {
  return async (context) => {
    if (context.electronPlatformName === 'win32') {
      pinForkWindowsInstallerVersion(context.packager.appInfo)
    }
    return upstreamAfterPack ? upstreamAfterPack(context) : undefined
  }
}

module.exports = {
  forkWindowsAfterPack,
  forkWindowsPeVersion,
  pinForkWindowsInstallerVersion,
  windowsPeVersion
}

if (require.main === module) {
  const [version] = process.argv.slice(2)
  if (!version) {
    console.error(`usage: node ${resolve(__filename)} VERSION`)
    process.exit(2)
  }
  console.log(windowsPeVersion(version))
}
