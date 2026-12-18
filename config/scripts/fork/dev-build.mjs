#!/usr/bin/env node
// Dev build lane (BAD-905, FORK.md "Dev build lane"): builds one commit of the fork's main the way
// the Fork sync workflow builds a release, and publishes it as a dev build: a GitHub pre-release
// tagged dev-<sha12> on the fork, never marked Latest, so a release stays the only thing
// /releases/latest and the stable update channel see.
//
//   node config/scripts/fork/dev-build.mjs mac    [--sha SHA] [--publish]   the self-signed Mac app (arm64)
//   node config/scripts/fork/dev-build.mjs server [--sha SHA] [--publish]   the Linux server tarball
//   node config/scripts/fork/dev-build.mjs version [--sha SHA]              print the version and tag
//
// Run it from a checkout of the fork. The commit is built in one persistent detached worktree per
// target beside the checkout (BAD-992), moved to each commit, so the checkout is never touched and
// node_modules and native build output carry over; pnpm install runs only when its inputs changed
// (--fresh starts the worktree over). The Mac build makes the zip only, no dmg. Every heavy command
// goes through `gate` when it is on PATH, so a build queues behind other builds. Every step is
// stamped with the time and each phase reports its length.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { nextForkVersion } from './fork-version.mjs'
import {
  designatedRequirement,
  isDeveloperIdRequirement,
  isSignedByTeam,
  planDevMacSigning
} from './mac-signing-mode.mjs'
import { createPhaseTimer } from './phase-timing.mjs'
import { checkCloudDomainBuilt } from './cloud-domain-built.mjs'
import { devCompanyEnv } from './dev-build-company.mjs'
import { withMissingToolShims, writeRunnerShims } from './runner-path.mjs'

const timer = createPhaseTimer({ prefix: '[dev-build]' })

/** Same repo the app updates from (src/shared/fork/fork-release-repo.ts). */
export const DEV_RELEASE_REPO = 'saltyfireball/orca'
export const DEV_TAG_PREFIX = 'dev-'
export const DEV_TAG_RE = /^dev-[0-9a-f]{12}$/
/** How many dev pre-releases stay on GitHub; older ones are deleted after a publish. */
export const DEFAULT_KEEP = 10
const PNPM_SPEC = 'pnpm@12.14.0'
const MAC_SIGNING_NAME = 'Orca Fork Code Signing'
const TARGETS = ['mac', 'server']

export function devTag(sha) {
  if (!/^[0-9a-f]{12,40}$/.test(sha)) {
    throw new Error(`Expected a commit sha, got ${JSON.stringify(sha)}`)
  }
  return `${DEV_TAG_PREFIX}${sha.slice(0, 12)}`
}

/**
 * The dev version of a commit: the next fork release's version with a dev prerelease suffix whose
 * number is the commit's depth. It sorts above every release on this base so far, below the release
 * that comes next, and above every earlier dev build of the same base (main only grows).
 */
export function devVersion(upstreamVersion, releaseTags, commitCount) {
  if (!Number.isInteger(commitCount) || commitCount < 1) {
    throw new Error(`Expected a commit count, got ${JSON.stringify(commitCount)}`)
  }
  return `${nextForkVersion(upstreamVersion, releaseTags)}-dev.${commitCount}`
}

export function parseArgs(argv) {
  const [target, ...rest] = argv
  if (!TARGETS.includes(target) && target !== 'version') {
    throw new Error(`Usage: dev-build.mjs <${[...TARGETS, 'version'].join('|')}> [options]`)
  }
  const options = {
    target,
    sha: null,
    publish: false,
    fresh: false,
    keepReleases: DEFAULT_KEEP,
    workDir: null,
    remote: 'fork',
    arch: process.arch === 'arm64' ? 'arm64' : 'x64'
  }
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    const value = () => {
      index += 1
      if (rest[index] === undefined) {
        throw new Error(`${arg} needs a value`)
      }
      return rest[index]
    }
    const handlers = {
      '--sha': () => (options.sha = value()),
      '--publish': () => (options.publish = true),
      '--fresh': () => (options.fresh = true),
      '--keep-releases': () => (options.keepReleases = Number(value())),
      '--work-dir': () => (options.workDir = value()),
      '--remote': () => (options.remote = value()),
      '--arch': () => (options.arch = value())
    }
    if (!Object.hasOwn(handlers, arg)) {
      throw new Error(`Unknown argument "${arg}"`)
    }
    handlers[arg]()
  }
  if (!['x64', 'arm64'].includes(options.arch)) {
    throw new Error(`--arch must be x64 or arm64, got ${options.arch}`)
  }
  if (!Number.isInteger(options.keepReleases) || options.keepReleases < 1) {
    throw new Error('--keep-releases must be a whole number of at least 1')
  }
  return options
}

/** Release asset names of a Mac build, zip first and the feed file last so the feed names only uploaded files. */
export function macAssets(distFiles) {
  const wanted = distFiles.filter(
    (name) => name.endsWith('.zip') || name.endsWith('.zip.blockmap') || name === 'latest-mac.yml'
  )
  if (!wanted.includes('latest-mac.yml') || !wanted.some((name) => name.endsWith('.zip'))) {
    throw new Error('Expected a zip and latest-mac.yml in dist/')
  }
  return [...wanted.filter((name) => name !== 'latest-mac.yml'), 'latest-mac.yml'].map((name) => ({
    name,
    // The feed names assets with dashes where the product name has spaces, as the release does.
    uploadName: name.replaceAll(' ', '-')
  }))
}

/** Dev pre-releases to delete: everything past the newest `keep`, by publish time, tag shape checked. */
export function releasesToPrune(releases, keep) {
  return releases
    .filter((release) => release.isPrerelease && DEV_TAG_RE.test(release.tagName))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .slice(keep)
    .map((release) => release.tagName)
}

export function gateCommand(command, args, env = process.env, pathLookup = commandOnPath) {
  if (env.DEV_BUILD_NO_GATE === '1' || !pathLookup('gate')) {
    return { command, args }
  }
  return { command: 'gate', args: [command, ...args] }
}

function commandOnPath(name) {
  return spawnSync('sh', ['-c', `command -v ${name}`], { stdio: 'ignore' }).status === 0
}

function run(command, args, { cwd, env, heavy = false } = {}) {
  const spec = heavy ? gateCommand(command, args) : { command, args }
  timer.log(`$ ${[spec.command, ...spec.args].join(' ')}`)
  execFileSync(spec.command, spec.args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
    timeout: 0
  })
}

/**
 * BAD-1887: the env that gives a dev build Blackfish Cloud's domain, as fork-sync gives a release:
 * BLACKFISH_CLOUD_DOMAIN when the lane's env has it, else the secret of that name (`secret get`,
 * on hosts that have the helper). {} when neither does; a published build then refuses to start.
 */
export function devCloudDomainEnv(env = process.env, readSecret = readCloudDomainSecret) {
  const named = env.BLACKFISH_CLOUD_DOMAIN?.trim()
  if (named) {
    return { BLACKFISH_CLOUD_DOMAIN: named }
  }
  const stored = readSecret()?.trim()
  return stored ? { BLACKFISH_CLOUD_DOMAIN: stored } : {}
}

function readCloudDomainSecret() {
  if (!commandOnPath('secret')) {
    return null
  }
  const read = spawnSync('secret', ['get', 'BLACKFISH_CLOUD_DOMAIN'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return read.status === 0 ? read.stdout : null
}

/** The domain env of this build; a build that will be published must carry the domain. */
export function requireDevCloudDomainEnv(publish, resolveEnv = devCloudDomainEnv) {
  const cloudEnv = resolveEnv()
  if (publish && !cloudEnv.BLACKFISH_CLOUD_DOMAIN) {
    throw new Error(
      'BLACKFISH_CLOUD_DOMAIN is missing (not in the env, and `secret get BLACKFISH_CLOUD_DOMAIN` gave nothing): a published dev build would ship with Blackfish Cloud unconfigured'
    )
  }
  console.log(
    `[dev-build] Blackfish domain ${cloudEnv.BLACKFISH_CLOUD_DOMAIN ? 'present' : 'missing'}`
  )
  return cloudEnv
}

/** Fails the build when the env named a domain and the built output does not carry it. */
function checkBuiltCloudDomain(dir, builtDirs, cloudEnv) {
  const { ok, lines } = checkCloudDomainBuilt(
    builtDirs.map((built) => join(dir, built)),
    cloudEnv
  )
  for (const line of lines) {
    timer.log(line)
  }
  if (!ok) {
    throw new Error('The build lost BLACKFISH_CLOUD_DOMAIN before its build define')
  }
}

function capture(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim()
}

function pnpm(args, options) {
  const override = process.env.DEV_BUILD_PNPM
  if (override) {
    run(override, args, { heavy: true, ...options })
  } else {
    run('npx', ['--yes', PNPM_SPEC, ...args], { heavy: true, ...options })
  }
}

function resolveSha(options) {
  const sha = capture('git', ['rev-parse', options.sha ?? 'HEAD'])
  return sha
}

function releaseTagsOf(remote) {
  const lines = capture('git', ['ls-remote', '--tags', '--refs', remote, 'v*']).split('\n')
  return lines.map((line) => line.replace(/^.*refs\/tags\//, '')).filter(Boolean)
}

function computeVersion(sha, options) {
  const upstream = JSON.parse(capture('git', ['show', `${sha}:package.json`])).version
  const count = Number(capture('git', ['rev-list', '--count', sha]))
  return devVersion(upstream, releaseTagsOf(options.remote), count)
}

function checkoutDir(options) {
  const name = options.target === 'server' ? `server-${options.arch}` : options.target
  return resolve(options.workDir ?? join(dirname(process.cwd()), '.dev-build', name))
}

function isRegisteredWorktree(dir) {
  const real = realpathSync(dir)
  return capture('git', ['worktree', 'list', '--porcelain'])
    .split('\n')
    .some((line) => line.startsWith('worktree ') && realpathOrSelf(line.slice(9)) === real)
}

function realpathOrSelf(path) {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * BAD-1981: what a reused build worktree keeps between commits: installed packages, the install's
 * own generated files (an unchanged install is skipped, so they would not come back) and compiler
 * caches. Everything else untracked or ignored goes, out/ and dist/ included, so a file only an
 * older build or a working tree held (a gitignored icon) cannot stand in for one the commit lacks.
 */
export const CLEAN_KEEP = [
  'node_modules',
  '.husky/_',
  '*.generated.ts',
  'mobile/src/i18n/locales-compressed',
  '.cache',
  'native/*/.build',
  'native/*/target'
]

/** `git clean` arguments that remove every untracked and ignored file but CLEAN_KEEP. */
export function cleanCheckoutArgs(keep = CLEAN_KEEP) {
  return ['clean', '-ffdxq', ...keep.flatMap((pattern) => ['-e', pattern])]
}

/** The persistent worktree of this target, moved to `sha` and cleaned down to CLEAN_KEEP. */
function prepareCheckout(dir, sha, fresh) {
  if (fresh && existsSync(dir)) {
    run('git', ['worktree', 'remove', '--force', dir])
  }
  if (existsSync(dir)) {
    if (!isRegisteredWorktree(dir)) {
      throw new Error(`${dir} exists but is not a worktree of this checkout; remove it`)
    }
    run('git', ['-C', dir, 'checkout', '--force', '--detach', sha])
    run('git', ['-C', dir, ...cleanCheckoutArgs()])
  } else {
    mkdirSync(dirname(dir), { recursive: true })
    run('git', ['worktree', 'add', '--detach', dir, sha])
  }
  // The assets come from dist/: an old build's files must not be uploaded for this one.
  rmSync(join(dir, 'dist'), { recursive: true, force: true })
}

const INSTALL_INPUT =
  /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc)$|^patches\//

/**
 * What pnpm install depends on: the blob ids of every package.json, lockfile, workspace file, .npmrc
 * and patch in the commit's tree (`git ls-tree -r` output), plus the toolchain that ran it.
 */
export function installFingerprint(lsTree, toolchain) {
  const inputs = lsTree
    .split('\n')
    .filter((line) => INSTALL_INPUT.test(line.split('\t')[1] ?? ''))
    .sort()
  return createHash('sha256')
    .update(JSON.stringify([inputs, toolchain]))
    .digest('hex')
}

/** An install is skipped only when the last good one had this fingerprint and its node_modules are still there. */
export function installIsCurrent({ fingerprint, recorded, modulesPresent }) {
  return modulesPresent && recorded === fingerprint
}

const INSTALL_RECORD = 'node_modules/.dev-build-install.json'

function install(dir, sha) {
  const fingerprint = installFingerprint(capture('git', ['ls-tree', '-r', sha]), {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    pnpm: process.env.DEV_BUILD_PNPM ?? PNPM_SPEC
  })
  const recordFile = join(dir, INSTALL_RECORD)
  let recorded = null
  try {
    recorded = JSON.parse(readFileSync(recordFile, 'utf8')).fingerprint
  } catch {
    // No record: the install runs.
  }
  const modulesPresent =
    existsSync(join(dir, 'node_modules')) && existsSync(join(dir, 'mobile/node_modules'))
  if (installIsCurrent({ fingerprint, recorded, modulesPresent })) {
    timer.log('pnpm install skipped: lockfiles, package.json files and patches are unchanged')
    return
  }
  rmSync(recordFile, { force: true })
  timer.start('pnpm install')
  pnpm(['install', '--frozen-lockfile', '--cpu=current'], { cwd: dir })
  pnpm(['install', '--frozen-lockfile'], { cwd: join(dir, 'mobile') })
  writeFileSync(recordFile, `${JSON.stringify({ fingerprint })}\n`)
}

function stampVersion(dir, version) {
  run('npm', ['pkg', 'set', `version=${version}`], { cwd: dir })
}

/** The signing env of the dev app: a Developer ID identity when FORK_MAC_DEVID_IDENTITY names one, else self-signed. */
export function devMacSigningEnv(env, identitiesOutput) {
  const plan = planDevMacSigning(env, identitiesOutput)
  if (plan.mode === 'developer-id') {
    return plan.buildEnv
  }
  // As the release job without secrets: no Apple identity, the fork's own self-signed certificate by name.
  return { CSC_IDENTITY_AUTO_DISCOVERY: 'false', CSC_NAME: env.CSC_NAME ?? MAC_SIGNING_NAME }
}

/** The env of the dev Mac build: a release's cloud defaults, Blackfish domain included (BAD-1887). */
export function devMacBuildEnv(version, signingEnv, cloudEnv) {
  return {
    FORK_VERSION: version,
    ...signingEnv,
    NODE_OPTIONS: '--max-old-space-size=4096',
    ORCA_BACKGROUND_LAUNCH: '1',
    ...devCloudDefaults(cloudEnv)
  }
}

/** The env of the dev server build, with the same cloud defaults as the Mac one. */
export function devServerBuildEnv(cloudEnv) {
  return {
    NODE_OPTIONS: '--max-old-space-size=4096',
    ORCA_BACKGROUND_LAUNCH: '1',
    ...devCloudDefaults(cloudEnv)
  }
}

function devCloudDefaults(cloudEnv) {
  // Same default as a released build (BAD-896), and the domain fork-sync builds in (BAD-1887); with
  // the domain, Blackfish Cloud is the provider a new install starts with (BAD-1956).
  const provider = cloudEnv.BLACKFISH_CLOUD_DOMAIN
    ? { ORCA_FORK_CLOUD_PROVIDER_DEFAULT: 'blackfish' }
    : {}
  return { ORCA_FORK_STABLY_CLOUD_DEFAULT: 'on', ...provider, ...cloudEnv }
}

function buildMac(dir, version, cloudEnv) {
  const identities = process.env.FORK_MAC_DEVID_IDENTITY
    ? capture('security', ['find-identity', '-v', '-p', 'codesigning'])
    : ''
  const signingEnv = devMacSigningEnv(process.env, identities)
  console.log(
    signingEnv.ORCA_MAC_RELEASE
      ? '[dev-build] signing with Developer ID'
      : '[dev-build] signing self-signed'
  )
  const env = devMacBuildEnv(version, signingEnv, cloudEnv)
  const build = join(dir, 'config/scripts/fork/build-mac-fork.mjs')
  timer.start('mac build (typecheck, vite, native helpers, mobile web)')
  run('node', [build, '--prerequisites'], { cwd: dir, env, heavy: true })
  checkBuiltCloudDomain(dir, ['out/main'], cloudEnv)
  timer.start('mac packaging (zip and blockmap, no dmg)')
  run('node', [build, '--package', '--no-dmg'], { cwd: dir, env, heavy: true })
  timer.start('mac signature checks')
  const app = join(dir, 'dist/mac-arm64/Blackfish.app')
  if (env.ORCA_MAC_TEAM_ID) {
    // electron-builder skips signing without a word when it cannot match the identity, and the
    // helpers are signed on their own: look at the bundle and every helper before the verify.
    for (const path of signedBundlePaths(app)) {
      const shown = spawnSync('codesign', ['-dvv', path], { encoding: 'utf8' })
      if (!isSignedByTeam(`${shown.stdout}${shown.stderr}`, env.ORCA_MAC_TEAM_ID)) {
        throw new Error(
          `${path} is not signed by the Developer ID team with the hardened runtime; the identity ${env.CSC_NAME} was not used`
        )
      }
    }
  }
  run('codesign', ['--verify', '--deep', '--strict', app])
  if (env.ORCA_MAC_TEAM_ID) {
    // The signed release's requirement, so Squirrel.Mac installs this build over it.
    const shown = spawnSync('codesign', ['-d', '-r-', app], { encoding: 'utf8' })
    const requirement = designatedRequirement(`${shown.stdout}${shown.stderr}`)
    if (!isDeveloperIdRequirement(requirement, env.ORCA_MAC_TEAM_ID)) {
      throw new Error('The dev app is not signed with the Developer ID requirement of the release')
    }
  }
  const feed = /^version: (.+)$/m.exec(readFileSync(join(dir, 'dist/latest-mac.yml'), 'utf8'))?.[1]
  if (feed?.trim() !== version) {
    throw new Error(`latest-mac.yml has version ${feed}, expected ${version}`)
  }
  const dist = join(dir, 'dist')
  return macAssets(readdirSync(dist)).map((asset) => ({
    path: join(dist, asset.name),
    uploadName: asset.uploadName
  }))
}

function isMachO(path) {
  try {
    const head = readFileSync(path).subarray(0, 4).toString('hex')
    return ['cffaedfe', 'cafebabe', 'feedfacf'].includes(head)
  } catch {
    return false
  }
}

/** The app and the helpers inside it that carry their own signature. */
function signedBundlePaths(app) {
  const nested = ['Contents/MacOS', 'Contents/Helpers', 'Contents/Resources']
    .flatMap((folder) => {
      try {
        return readdirSync(join(app, folder)).map((name) => join(app, folder, name))
      } catch {
        return []
      }
    })
    .filter((path) => path.endsWith('.app') || isMachO(path))
  return [app, ...nested]
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function buildServer(dir, version, arch, cloudEnv) {
  const target = `linux-${arch}-glibc`
  const archive = `orca-server-linux-${arch}.tar.gz`
  const env = devServerBuildEnv(cloudEnv)
  timer.start('server build (mobile web, orcad template, packages)')
  pnpm(['run', 'build:mobile-web'], { cwd: dir, env })
  pnpm(['run', 'build:orcad-template', '--targets', target], { cwd: dir, env })
  checkBuiltCloudDomain(dir, ['out/orcad-template'], cloudEnv)
  pnpm(['run', 'build:packages'], { cwd: dir, env })
  timer.start('server pack and smoke')
  const epoch = capture('git', ['log', '-1', '--format=%ct'], dir)
  const outDir = join(dir, 'out/orca-server')
  run(
    'node',
    [
      'config/scripts/orcad-distribution/server-artifact/pack-orcad-server-artifact.mjs',
      '--template',
      'out/orcad-template',
      '--target',
      target,
      '--out-dir',
      'out/orca-server'
    ],
    { cwd: dir, env: { ...env, SOURCE_DATE_EPOCH: epoch }, heavy: true }
  )
  run(
    'node',
    [
      'config/scripts/orcad-distribution/server-artifact/smoke-orcad-server-artifact.mjs',
      '--archive',
      join(outDir, archive)
    ],
    { cwd: dir, env, heavy: true }
  )
  const template = JSON.parse(
    readFileSync(join(dir, 'out/orcad-template/out/package.json'), 'utf8')
  )
  if (template.version !== version) {
    throw new Error(`The orcad template has version ${template.version}, expected ${version}`)
  }
  // The server installer checks its archive against this manifest by name.
  const manifest = join(outDir, 'orca-server-sha256sums.txt')
  writeFileSync(manifest, `${sha256File(join(outDir, archive))}  ${archive}\n`)
  return [archive, 'orca-server-sha256sums.txt'].map((name) => ({
    path: join(outDir, name),
    uploadName: name
  }))
}

function gh(args) {
  return capture('gh', args)
}

function ensureRelease(tag, sha, version) {
  const exists = spawnSync('gh', ['release', 'view', tag, '-R', DEV_RELEASE_REPO], {
    stdio: 'ignore'
  })
  if (exists.status === 0) {
    return
  }
  // Both hosts publish into the same release; the one that loses the race finds it there.
  const created = spawnSync(
    'gh',
    [
      'release',
      'create',
      tag,
      '-R',
      DEV_RELEASE_REPO,
      '--target',
      sha,
      '--prerelease',
      '--latest=false',
      '--title',
      `Dev build ${tag.slice(DEV_TAG_PREFIX.length)}`,
      '--notes',
      `Dev build ${version} of ${sha}. Not a release: it is for live checks and installs by the Dev update channel.`
    ],
    { stdio: 'inherit' }
  )
  if (created.status !== 0) {
    gh(['release', 'view', tag, '-R', DEV_RELEASE_REPO])
  }
}

function publish(sha, version, files, keepReleases) {
  const tag = devTag(sha)
  timer.start('publish (release, uploads, prune)')
  ensureRelease(tag, sha, version)
  for (const file of files) {
    // gh names an asset after the file, so copy under the wanted name when it differs.
    const target = file.path
    const wanted = file.uploadName
    if (basename(target) === wanted) {
      run('gh', ['release', 'upload', tag, target, '--clobber', '-R', DEV_RELEASE_REPO])
    } else {
      run('gh', [
        'release',
        'upload',
        tag,
        `${target}#${wanted}`,
        '--clobber',
        '-R',
        DEV_RELEASE_REPO
      ])
    }
  }
  const releases = JSON.parse(
    gh([
      'release',
      'list',
      '-R',
      DEV_RELEASE_REPO,
      '--limit',
      '200',
      '--json',
      'tagName,isPrerelease,createdAt'
    ])
  )
  for (const stale of releasesToPrune(releases, keepReleases)) {
    run('gh', ['release', 'delete', stale, '--cleanup-tag', '--yes', '-R', DEV_RELEASE_REPO])
  }
  timer.log(`published ${tag} (${version})`)
}

function main(argv) {
  const options = parseArgs(argv)
  const sha = resolveSha(options)
  const version = computeVersion(sha, options)
  console.log(`[dev-build] ${options.target} ${devTag(sha)} version ${version}`)
  if (options.target === 'version') {
    return
  }
  // BAD-1950, BAD-1953: the maker's name and website ride with the domain into the Mac and server builds.
  const cloudEnv = { ...requireDevCloudDomainEnv(options.publish), ...devCompanyEnv() }
  const dir = checkoutDir(options)
  // BAD-1981: from here on a tool GitHub's runners lack (rg, fd) fails here as it would there.
  process.env.PATH = withMissingToolShims(
    process.env.PATH,
    writeRunnerShims(join(dirname(dir), 'runner-path'))
  )
  timer.start('checkout')
  prepareCheckout(dir, sha, options.fresh)
  install(dir, sha)
  timer.start('stamp version')
  stampVersion(dir, version)
  const files =
    options.target === 'mac'
      ? buildMac(dir, version, cloudEnv)
      : buildServer(dir, version, options.arch, cloudEnv)
  if (options.publish) {
    publish(sha, version, files, options.keepReleases)
  } else {
    console.log(`[dev-build] built, not published:\n${files.map((f) => `  ${f.path}`).join('\n')}`)
  }
  timer.log(`phases: ${timer.summary()}`)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`[dev-build] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
