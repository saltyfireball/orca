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
// - BAD-1973: electron-builder copies a single-file extraResources entry without its signing
//   transformer, so those executables (the CLI launcher, the agent hook) ship unsigned; afterPack
//   signs them. The workflow then checks every executable's Authenticode signature.
//
// - BAD-1974: electron-builder signs each extraResources .exe as it copies it, the orcad template's
//   win32 binaries too, after the template build recorded their checksums (a signature carries a
//   timestamp, so the bytes differ every build). The template ships to Windows SSH hosts signed, as
//   upstream's SignPath release does, and its manifest is resealed the way upstream's
//   --reseal-signed does: beforePack records every file the packager signs, and afterPack takes new
//   checksums for exactly those template files before the template is verified. Every other
//   template file still has to match the template build's checksum, a resealed one must be a
//   manifest entry, and the Authenticode check proves each resealed file carries our signature.
//
//   node config/scripts/fork/windows-fork-build.cjs mode
//       prints mode=azure|unsigned (to $GITHUB_OUTPUT when set); fails on a partial set
//   node config/scripts/fork/windows-fork-build.cjs authenticode ROWS.json
//       prints windows-authenticode-check.ps1's rows as a table; fails on any file not Valid,
//       not signed by FORK_WIN_PUBLISHER_NAME or not timestamped
'use strict'

const { appendFileSync, existsSync, readFileSync } = require('node:fs')
const { isAbsolute, join, relative, resolve, sep } = require('node:path')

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

/** The resources-relative paths of extraResources entries that copy one .exe file. */
function forkWindowsSingleFileExeResources(extraResources) {
  return extraResources.flatMap((entry) => {
    const from = typeof entry === 'string' ? entry : entry?.from
    if (typeof from !== 'string' || !/\.exe$/i.test(from) || entry?.filter) {
      return []
    }
    return [typeof entry === 'string' || !entry.to ? from : entry.to]
  })
}

/** afterPack: sign what electron-builder's single-file copy left unsigned (Azure mode only). */
async function signForkWindowsSingleFileExes(context, extraResources) {
  const { packager, appOutDir } = context
  if (!packager.platformSpecificBuildOptions?.azureSignOptions) {
    return []
  }
  const signed = []
  for (const relative of forkWindowsSingleFileExeResources(extraResources)) {
    // A path electron-builder did not write (an arch macro) is left to the workflow's check.
    const file = join(appOutDir, 'resources', relative)
    if (existsSync(file)) {
      await packager.signIf(file)
      signed.push(file)
    }
  }
  return signed
}

// Kept in sync with packaged-orcad-template.cjs's ORCAD_TEMPLATE_RESOURCE_DIR (a test checks it);
// that module loads TypeScript, which the mode and authenticode commands do not need.
const ORCAD_TEMPLATE_RESOURCE_DIR = 'orcad-template'
const signedByPackager = new WeakMap()

/** beforePack (Azure mode only): remember every file the packager signs, its copy transformer's too. */
function recordForkWindowsSigning(packager) {
  if (!packager.platformSpecificBuildOptions?.azureSignOptions || signedByPackager.has(packager)) {
    return false
  }
  const signed = new Set()
  signedByPackager.set(packager, signed)
  const signIf = packager.signIf.bind(packager)
  packager.signIf = async (file) => {
    const result = await signIf(file)
    signed.add(resolve(file))
    return result
  }
  return true
}

/** Template-relative (posix) paths of the signed files inside resources/orcad-template, sorted. */
function forkWindowsSignedTemplatePaths(appOutDir, signedFiles) {
  const templateDir = resolve(appOutDir, 'resources', ORCAD_TEMPLATE_RESOURCE_DIR)
  return [...signedFiles]
    .map((file) => relative(templateDir, resolve(file)))
    .filter((path) => path !== '' && !path.startsWith('..') && !isAbsolute(path))
    .map((path) => path.split(sep).join('/'))
    .sort()
}

/** afterPack, before the template is verified: reseal the template files the packager signed. */
function resealForkWindowsSignedTemplate(context) {
  const signed = signedByPackager.get(context.packager)
  const templateDir = join(context.appOutDir, 'resources', ORCAD_TEMPLATE_RESOURCE_DIR)
  if (!signed || !existsSync(templateDir)) {
    return []
  }
  const paths = forkWindowsSignedTemplatePaths(context.appOutDir, signed)
  if (paths.length > 0) {
    const {
      resealOrcadTemplateManifest
    } = require('../orcad-distribution/template/packaged-orcad-template.cjs')
    resealOrcadTemplateManifest(templateDir, paths)
    console.log(`[windows-fork-build] resealed ${paths.length} signed orcad template file(s)`)
  }
  return paths
}

// RFC 4514 subject, as .NET prints it: `CN="Name, Inc.", O=...` quotes a value holding a comma.
function signerCommonName(subject) {
  if (typeof subject !== 'string') {
    return null
  }
  const match = /(?:^|,\s*)CN=(?:"((?:[^"]|"")*)"|([^,]*))/.exec(subject)
  if (!match) {
    return null
  }
  return match[1] !== undefined ? match[1].replace(/""/g, '"') : match[2].trim()
}

/**
 * Rows of { file, status, subject, timestamped } (status Missing when a required file is absent).
 * Every row must be Valid, signed by `publisher` and timestamped; the table names the publisher
 * rather than printing it, so a run log never shows the secret.
 */
function checkAuthenticode(rows, publisher) {
  const problems = []
  const wanted = typeof publisher === 'string' ? publisher.trim() : ''
  if (!wanted) {
    problems.push('FORK_WIN_PUBLISHER_NAME is not set')
  }
  if (rows.length === 0) {
    problems.push('no file to check')
  }
  const table = rows.map((row) => {
    const cn = signerCommonName(row.subject)
    const isPublisher = wanted !== '' && cn === wanted
    const signer = cn === null ? '-' : isPublisher ? '(publisher)' : cn
    if (row.status !== 'Valid') {
      problems.push(`${row.file}: status ${row.status}`)
    }
    if (row.status !== 'Missing' && !isPublisher) {
      problems.push(`${row.file}: signer ${cn === null ? 'none' : `CN ${cn}`}, not the publisher`)
    }
    if (row.status !== 'Missing' && row.timestamped !== true) {
      problems.push(`${row.file}: no timestamp`)
    }
    return [row.file, row.status, signer, row.timestamped === true ? 'yes' : 'no']
  })
  const header = ['file', 'status', 'signer CN', 'timestamp']
  const widths = header.map((h, i) => Math.max(h.length, ...table.map((r) => r[i].length)))
  const format = (cells) =>
    cells
      .map((c, i) => c.padEnd(widths[i]))
      .join('  ')
      .trimEnd()
  return { lines: [format(header), ...table.map(format)], problems }
}

module.exports = {
  FORK_WINDOWS_PACKAGE_NAME,
  ORCAD_TEMPLATE_RESOURCE_DIR,
  WINDOWS_AZURE_SIGNING_ENV,
  checkAuthenticode,
  forkWindowsAzureSignOptions,
  forkWindowsInstallerArtifactName,
  forkWindowsOptions,
  forkWindowsSignedTemplatePaths,
  forkWindowsSingleFileExeResources,
  planForkWindowsSigning,
  recordForkWindowsSigning,
  resealForkWindowsSignedTemplate,
  signForkWindowsSingleFileExes,
  signerCommonName
}

function runAuthenticode(rowsFile) {
  const parsed = JSON.parse(readFileSync(rowsFile, 'utf8').replace(/^\uFEFF/, ''))
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const { lines, problems } = checkAuthenticode(rows, process.env.FORK_WIN_PUBLISHER_NAME)
  console.log(lines.join('\n'))
  for (const problem of problems) {
    console.error(`::error::Authenticode: ${problem}`)
  }
  console.log(`${rows.length} file(s) checked, ${problems.length} problem(s)`)
  process.exit(problems.length > 0 ? 1 : 0)
}

if (require.main === module) {
  const [command, arg] = process.argv.slice(2)
  if (command === 'authenticode' && arg) {
    runAuthenticode(arg)
  }
  if (command !== 'mode') {
    console.error(`usage: node ${resolve(__filename)} mode | authenticode ROWS.json`)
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
