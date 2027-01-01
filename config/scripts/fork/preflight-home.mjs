// BAD-2347: the release preflight's test steps get an empty home folder, as a hosted runner has, and
// cannot write to this account's real one. An agent file already up to date in the real home hid a
// test that would write it, so the test passed here and failed the release run.
//
// HOME is a new temporary folder; the tools and caches the steps use in the real home are named in
// the env one by one. A test can still find the real home in the user database, so on Linux the steps
// run where that folder is read-only (read-only-home.py), but for the folders given as writable: the
// preflight's own state, the repository's git folder and the package stores.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

/** The account's home from the user database, which HOME does not move. */
export function accountHome() {
  return userInfo().homedir
}

/** Makes an empty home folder; the caller removes it. */
export function makeEmptyHome(parent = tmpdir()) {
  const dir = mkdtempSync(join(parent, 'preflight-home-'))
  mkdirSync(join(dir, '.config'))
  return dir
}

/** Where the steps' tools and caches are in a home folder, by the variable that names each. */
export function homeToolDirs(home, platform = process.platform) {
  const mac = platform === 'darwin'
  const cache = join(home, mac ? 'Library/Caches' : '.cache')
  return {
    npm_config_cache: join(home, '.npm'),
    npm_config_devdir: join(cache, 'node-gyp'),
    pnpm_config_store_dir: join(home, mac ? 'Library/pnpm/store' : '.local/share/pnpm/store'),
    pnpm_config_cache_dir: join(cache, 'pnpm'),
    electron_config_cache: join(cache, 'electron'),
    PLAYWRIGHT_BROWSERS_PATH: join(cache, 'ms-playwright'),
    CARGO_HOME: join(home, '.cargo'),
    RUSTUP_HOME: join(home, '.rustup')
  }
}

/** The tool folders this machine has; a step whose tool has none yet uses the empty home. */
export function presentToolDirs(home, { env = process.env, exists = existsSync } = {}) {
  return Object.fromEntries(
    Object.entries(homeToolDirs(home))
      .map(([name, dir]) => [name, env[name] || dir])
      .filter(([, dir]) => exists(dir))
  )
}

/** BAD-2346: XDG_CONFIG_HOME is set as GitHub's Ubuntu image sets it. */
export function emptyHomeEnv(emptyHome, toolDirs) {
  return { ...toolDirs, HOME: emptyHome, XDG_CONFIG_HOME: join(emptyHome, '.config') }
}

/** The command in front of a step that makes `home` read-only to it, except `writable`. */
export function readOnlyHomeCommand(home, writable) {
  const script = join(import.meta.dirname, 'read-only-home.py')
  return ['/usr/bin/python3', script, home, ...writable, '--']
}

/** Throws where the machine cannot run a step behind `command`. */
export function requireReadOnlyHome(command) {
  const [program, ...args] = command
  const probe = spawnSync(program, [...args, 'true'], { encoding: 'utf8' })
  if (probe.status !== 0) {
    throw new Error(
      `the test steps need Landlock (Linux 6.2 or later) and python3 to keep the real home read-only: ${(probe.error?.message ?? probe.stderr).trim()}`
    )
  }
}
