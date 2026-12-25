// BAD-1981: the PATH a release check gets on GitHub's hosted runners, for checks run on our own
// machines (release-preflight.mjs, the dev lane's builds). A developer machine has tools the runners
// lack (ripgrep, fd); a script or test that shells out to one passes here and fails an hour into a
// release run (BAD-1950's art test ran rg). Each missing tool gets a stub first on PATH that says
// so and exits 127, the shell's "command not found".
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Tools common on developer machines that GitHub's hosted Ubuntu and macOS images do not have. */
export const RUNNER_MISSING_TOOLS = [
  'rg',
  'fd',
  'fdfind',
  'ag',
  'bat',
  'batcat',
  'eza',
  'exa',
  'sd',
  'delta'
]

/** The system folders every hosted runner has on PATH. */
export const SYSTEM_PATH = [
  '/usr/local/sbin',
  '/usr/local/bin',
  '/usr/sbin',
  '/usr/bin',
  '/sbin',
  '/bin'
]

/** The stub a missing tool runs: it names itself and exits as an unknown command does. */
export function missingToolScript(tool) {
  return [
    '#!/bin/sh',
    `echo "${tool}: not installed on GitHub's hosted runners, so a release check cannot use it (BAD-1981)" >&2`,
    'exit 127',
    ''
  ].join('\n')
}

/**
 * BAD-2132: tmux as our own Linux runner's account runs it. With no $SHELL tmux opens its windows in
 * the account's login shell, which is nologin there, so a window with a command ends at once.
 */
export function nologinTmuxScript(tmux) {
  return [
    '#!/bin/sh',
    '[ -n "$(printenv SHELL)" ] || export SHELL=/usr/sbin/nologin',
    `exec "${tmux}" "$@"`,
    ''
  ].join('\n')
}

/** `pnpm` for a PATH without the machine's own: the version package.json's packageManager names. */
export function pnpmScript(npx, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`Expected a pnpm version, got ${JSON.stringify(version)}`)
  }
  return ['#!/bin/sh', `exec "${npx}" --yes "pnpm@${version}" "$@"`, ''].join('\n')
}

/** The pnpm version of a package.json's packageManager field ("pnpm@12.18.0+sha512..."). */
export function packageManagerPnpm(packageJson) {
  const match = /^pnpm@(\d+\.\d+\.\d+)/.exec(packageJson?.packageManager ?? '')
  if (!match) {
    throw new Error('package.json names no pnpm version in packageManager')
  }
  return match[1]
}

/** Writes the stubs (and a pnpm when asked) into `dir`; returns `dir`. */
export function writeRunnerShims(
  dir,
  { tools = RUNNER_MISSING_TOOLS, pnpm = null, tmux = null } = {}
) {
  mkdirSync(dir, { recursive: true })
  const files = tools.map((tool) => [tool, missingToolScript(tool)])
  if (pnpm) {
    files.push(['pnpm', pnpmScript(pnpm.npx, pnpm.version)])
  }
  if (tmux) {
    files.push(['tmux', nologinTmuxScript(tmux)])
  }
  for (const [name, text] of files) {
    const file = join(dir, name)
    writeFileSync(file, text)
    chmodSync(file, 0o755)
  }
  return dir
}

/**
 * A runner's PATH: the stubs, then folders of tools the runners have in a newer version than this
 * machine (toolDirs, such as a git built for the fork tests' git>=2.48 records), Node's folder
 * (node, npm, npx), the Rust toolchain when this machine has one (the runners have cargo), then the
 * system folders. Nothing else of the user's.
 */
export function runnerPath({
  shimDir,
  nodeDir,
  toolDirs = [],
  cargoDir = null,
  system = SYSTEM_PATH
}) {
  const dirs = [shimDir, ...toolDirs.filter((dir) => dir && existsSync(dir)), nodeDir]
  if (cargoDir && existsSync(cargoDir)) {
    dirs.push(cargoDir)
  }
  return [...new Set([...dirs, ...system])].join(':')
}

/** The stubs in front of an existing PATH: the dev lane keeps its tools and loses only these. */
export function withMissingToolShims(pathValue, shimDir) {
  return pathValue ? `${shimDir}:${pathValue}` : shimDir
}
