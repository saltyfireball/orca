// Fork macOS build: the upstream build:mac steps, then electron-builder with the fork config overlay.
// With FORK_VERSION set (CI release) the app, latest-mac.yml and the tag all carry exactly that
// version, so the -local suffix of build-mac-local.mjs is skipped. Without it this is a local build.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getLocalBuildIdentity } from '../desktop-distribution/macos/build-mac-local.mjs'

const UPSTREAM_PACKAGE_STEP = 'node config/scripts/desktop-distribution/macos/build-mac-local.mjs'
const FORK_BUILDER_CONFIG = 'config/scripts/fork/electron-builder.fork.config.cjs'
const BUILT_MODULES_CHECK = 'config/scripts/fork/verify-built-modules-load.mjs'
// BAD-1887: a build made with BLACKFISH_CLOUD_DOMAIN set fails when its main bundle lacks it.
const CLOUD_DOMAIN_CHECK = 'config/scripts/fork/cloud-domain-built.mjs'
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
// Keep in sync with appId in electron-builder.fork.config.cjs and src/main/fork/fork-app-identity.ts.
export const FORK_APP_BUNDLE_ID = 'com.saltyfireball.orca'
// Its own id keeps the fork helper's Accessibility and Screen Recording grants apart from stock's,
// and is what makes the helper trust the fork app (ForkTrustedOrcaApplication.swift).
export const FORK_COMPUTER_USE_BUNDLE_ID = `${FORK_APP_BUNDLE_ID}.computer-use`
// Its own id keeps a fork install's menu bar helper apart from stock's (BAD-1283).
export const FORK_MENU_BAR_BUNDLE_ID = `${FORK_APP_BUNDLE_ID}.menu-bar`
// The notification helper reads the authorization record of the bundle id it embeds.
const FORK_STEP_ARGS = {
  'build:notification-status-macos': ['--bundle-id', FORK_APP_BUNDLE_ID],
  'build:menu-bar-macos': ['--bundle-id', FORK_MENU_BAR_BUNDLE_ID]
}

function readPackageJson() {
  return JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
}

/** The `pnpm run X` steps build:mac runs before upstream packaging, so the fork tracks upstream's list. */
export function buildMacPrerequisiteScripts(buildMacScript) {
  const steps = buildMacScript.split('&&').map((step) => step.trim())
  if (steps.at(-1) !== UPSTREAM_PACKAGE_STEP) {
    throw new Error(`build:mac no longer ends with "${UPSTREAM_PACKAGE_STEP}"; update FORK.md`)
  }
  return steps.slice(0, -1).flatMap((step) => {
    const match = /^pnpm run ([\w:-]+)$/.exec(step)
    if (!match) {
      throw new Error(`Unexpected build:mac step "${step}"`)
    }
    // build:native runs the macOS helper builds itself, where the fork's step args can't reach them.
    return match[1] === 'build:native' ? nativeMacHelperScripts() : [match[1]]
  })
}

const NATIVE_BUILD_SCRIPT = 'config/scripts/native-build/composition/build-native-for-platform.mjs'

/** The helper scripts upstream's build:native runs in parallel on macOS, read from its list. */
export function nativeMacHelperScripts(
  source = readFileSync(resolve(NATIVE_BUILD_SCRIPT), 'utf8')
) {
  const list = /await Promise\.all\(\s*\[([^\]]*)\]/.exec(source)?.[1] ?? ''
  const scripts = [...list.matchAll(/'(build:[\w-]+-macos)'/g)].map((found) => found[1])
  if (scripts.length === 0) {
    throw new Error(
      `${NATIVE_BUILD_SCRIPT} no longer lists its macOS helper builds; update FORK.md`
    )
  }
  return scripts
}

/** electron-builder arguments: the dev lane builds the zip only, since an update needs no dmg. */
export function electronBuilderArgs({ dmg }) {
  const targets = dmg ? ['--mac'] : ['--mac', 'zip', '--arm64']
  return [
    'exec',
    'electron-builder',
    '--config',
    FORK_BUILDER_CONFIG,
    ...targets,
    '--publish',
    'never'
  ]
}

/** `pnpm run` arguments for one build:mac step, with the fork's bundle ids where a helper embeds one. */
export function forkPrerequisiteStepArgs(script) {
  return ['run', script, ...(FORK_STEP_ARGS[script] ?? [])]
}

/** The env every build:mac step runs with: the fork's computer-use helper id. */
export function forkPrerequisiteEnv(baseEnv = process.env) {
  return { ...baseEnv, ORCA_COMPUTER_MACOS_BUNDLE_ID: FORK_COMPUTER_USE_BUNDLE_ID }
}

function commitIdentity() {
  return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()
}

function packagingEnv(packageVersion) {
  const forkVersion = process.env.FORK_VERSION
  const env = { ...process.env }
  if (forkVersion) {
    // The release workflow stamps package.json in its build copy; refuse a build that would ship another version.
    if (packageVersion !== forkVersion) {
      throw new Error(`FORK_VERSION ${forkVersion} does not match package.json ${packageVersion}`)
    }
    delete env.ORCA_LOCAL_BUILD_VERSION
    env.ORCA_BUILD_COMMIT = commitIdentity()
    console.log(`[build:mac:fork] release version ${forkVersion}`)
    return env
  }
  const identity = getLocalBuildIdentity()
  env.ORCA_BUILD_COMMIT = identity.commit
  env.ORCA_LOCAL_BUILD_VERSION = identity.version
  console.log(`[build:mac:fork] local update version ${identity.version}`)
  return env
}

/**
 * Which halves to run. The release workflow runs them apart: the prerequisites need no orcad
 * template, so they build while the template is still being qualified. No flag runs both.
 */
export function buildMacPhases(args) {
  const known = ['--prerequisites', '--package', '--no-dmg']
  const unknown = args.find((arg) => !known.includes(arg))
  if (unknown) {
    throw new Error(`Unknown argument "${unknown}"; expected ${known.join(' or ')}`)
  }
  const all = !args.includes('--prerequisites') && !args.includes('--package')
  return {
    prerequisites: all || args.includes('--prerequisites'),
    package: all || args.includes('--package'),
    dmg: !args.includes('--no-dmg')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const phases = buildMacPhases(process.argv.slice(2))
  const packageJson = readPackageJson()
  // Both halves check the version, so a mismatch stops the build before the long steps.
  const env = packagingEnv(packageJson.version)
  if (phases.prerequisites) {
    const stepEnv = forkPrerequisiteEnv()
    for (const script of buildMacPrerequisiteScripts(packageJson.scripts['build:mac'])) {
      execFileSync(PNPM, forkPrerequisiteStepArgs(script), { env: stepEnv, stdio: 'inherit' })
    }
    // BAD-1659: a module that throws on load (a late import or a cycle) stops the build here.
    execFileSync(process.execPath, [BUILT_MODULES_CHECK], { stdio: 'inherit' })
    execFileSync(process.execPath, [CLOUD_DOMAIN_CHECK, 'out/main'], { stdio: 'inherit' })
  }
  if (phases.package) {
    // Why never: under CI electron-builder publishes on its own, but the workflow uploads the assets.
    execFileSync(PNPM, electronBuilderArgs({ dmg: phases.dmg }), { env, stdio: 'inherit' })
  }
}
