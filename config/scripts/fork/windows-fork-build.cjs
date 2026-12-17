// Fork (BAD-1943): the Windows build of Blackfish, shared by the builder overlay
// (electron-builder.fork.config.cjs) and the Windows release workflow (fork-windows-build.yml).
//
// - Its own install folder: electron-builder installs a per-user NSIS app under
//   %LOCALAPPDATA%\Programs\<package name> and keeps its update cache in <package name>-updater.
//   Upstream's package name is "orca", the same folders stock Orca uses, so a Windows build takes
//   the package name "blackfish". The app id (and so the NSIS GUID and uninstall entry) is the
//   fork's own already, and userData is pinned to "Orca Fork" as on macOS (FORK.md).
// - Signing is off until every Azure Trusted Signing secret is set (FORK.md, Windows signing).
//   With none set the build is unsigned and names no publisher, so electron-updater installs
//   unsigned updates; with all set electron-builder signs every file through Azure and pins the
//   publisher; a part of them fails the build.
//
//   node config/scripts/fork/windows-fork-build.cjs mode
//       prints mode=azure|unsigned (to $GITHUB_OUTPUT when set); fails on a partial set
'use strict'

const { appendFileSync } = require('node:fs')
const { resolve } = require('node:path')

const FORK_WINDOWS_PACKAGE_NAME = 'blackfish'

// Azure Trusted Signing (Artifact Signing). The three credentials are an app registration's, which
// electron-builder's Invoke-TrustedSigning reads from AZURE_TENANT_ID, AZURE_CLIENT_ID and
// AZURE_CLIENT_SECRET; the workflow maps the FORK_WIN_AZURE_* secrets onto those names.
const WINDOWS_AZURE_SIGNING_ENV = [
  'FORK_WIN_AZURE_TENANT_ID',
  'FORK_WIN_AZURE_CLIENT_ID',
  'FORK_WIN_AZURE_CLIENT_SECRET',
  'FORK_WIN_AZURE_ENDPOINT',
  'FORK_WIN_AZURE_ACCOUNT',
  'FORK_WIN_AZURE_PROFILE',
  'FORK_WIN_PUBLISHER_NAME'
]

const isSet = (env, key) => typeof env[key] === 'string' && env[key].trim().length > 0

/** unsigned with no signing secret, azure with all of them; `missing` lists a partial set's gaps. */
function planForkWindowsSigning(env = process.env) {
  const missing = WINDOWS_AZURE_SIGNING_ENV.filter((key) => !isSet(env, key))
  if (missing.length === WINDOWS_AZURE_SIGNING_ENV.length) {
    return { mode: 'unsigned', missing: [] }
  }
  return { mode: 'azure', missing }
}

/** electron-builder's win.azureSignOptions for a signed build, or null for an unsigned one. */
function forkWindowsAzureSignOptions(env = process.env) {
  const plan = planForkWindowsSigning(env)
  if (plan.mode === 'unsigned') {
    return null
  }
  if (plan.missing.length > 0) {
    throw new Error(`Windows signing needs every Azure secret; missing ${plan.missing.join(', ')}`)
  }
  return {
    publisherName: env.FORK_WIN_PUBLISHER_NAME.trim(),
    endpoint: env.FORK_WIN_AZURE_ENDPOINT.trim(),
    codeSigningAccountName: env.FORK_WIN_AZURE_ACCOUNT.trim(),
    certificateProfileName: env.FORK_WIN_AZURE_PROFILE.trim()
  }
}

/**
 * The fork's win options over upstream's. Upstream names its own publishers (SignPath and its
 * company), which would make every fork install refuse every fork update; the fork names one only
 * when it signs. Upstream's sign hook only relays to its SignPath CI, inert without that CI's env.
 */
function forkWindowsOptions(upstreamWin, extraResources, env = process.env) {
  const { signtoolOptions, ...rest } = upstreamWin
  const azureSignOptions = forkWindowsAzureSignOptions(env)
  if (azureSignOptions) {
    return { ...rest, extraResources, azureSignOptions }
  }
  const sign = signtoolOptions?.sign
  return { ...rest, extraResources, ...(sign ? { signtoolOptions: { sign } } : {}) }
}

/** The installer's name; the app's manual-download match wants a `windows-setup(-arm64).exe` end. */
function forkWindowsInstallerArtifactName(isArm64) {
  return isArm64 ? 'blackfish-windows-setup-arm64.${ext}' : 'blackfish-windows-setup.${ext}'
}

module.exports = {
  FORK_WINDOWS_PACKAGE_NAME,
  WINDOWS_AZURE_SIGNING_ENV,
  forkWindowsAzureSignOptions,
  forkWindowsInstallerArtifactName,
  forkWindowsOptions,
  planForkWindowsSigning
}

if (require.main === module) {
  const [command] = process.argv.slice(2)
  if (command !== 'mode') {
    console.error(`usage: node ${resolve(__filename)} mode`)
    process.exit(2)
  }
  const plan = planForkWindowsSigning()
  if (plan.missing.length > 0) {
    console.error(
      `::error::Windows signing needs every Azure secret; missing ${plan.missing.join(', ')} (FORK.md, Windows signing)`
    )
    process.exit(1)
  }
  const line = `mode=${plan.mode}`
  console.log(line)
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`)
  }
}
