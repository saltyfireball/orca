// BAD-1659: load every module the CLI build emitted under out/ once, and run the built CLI's
// --help, so an import that runs before it is initialised (a late import or an import cycle in
// the CommonJS output) fails the build instead of every installed `orca` command. The release ran
// into it as `Cannot access 'lazy_zod_schema_1' before initialization` in build:desktop.
//
//   node config/scripts/fork/verify-built-modules-load.mjs [OUT_DIR]   exits 1 naming each failure
import { spawnSync } from 'node:child_process'
import { existsSync, globSync } from 'node:fs'
import path from 'node:path'

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const LOADER = path.join(import.meta.dirname, 'built-module-loader.cjs')
/** The tsc CommonJS output of build:cli; electron-vite's bundles beside it in out/main are exempt. */
const EMITTED_DIRS = ['cli', 'main', 'shared']
/** Entry files that run a program when required; each is checked by running it instead. */
const RUNS_ON_REQUIRE = new Set(['cli/index.js'])

/** Files that may throw on a plain require, each with the reason. */
export const LOAD_EXEMPT = [
  // Test fixtures import vitest, which refuses require(), or a `?raw` asset only vite resolves.
  { pattern: /(?:^|\/)__fixtures__\//, reason: 'test fixture' },
  { pattern: /-test-fixture\.js$/, reason: 'test fixture' },
  { pattern: /(?:^|\/)testing\/[^/]*fixture[^/]*\.js$/, reason: 'test fixture' },
  // electron-vite's bundles (out/main's top-level entries, preloads and workers, and chunks/) load
  // only in Electron or a page; tsc's own output for src/main sits in subfolders.
  { pattern: /^main\/(?:[^/]+|chunks\/.+)\.js$/, reason: 'electron-vite bundle' },
  // Process and worker entries run their program when required (the native host supervisor exits
  // off Windows, orcad and the daemon start serving); the modules they import load on their own.
  { pattern: /-entry\.js$/, reason: 'process or worker entry' }
]

/** Repo-relative-to-OUT_DIR paths of the emitted modules to require, sorted. */
export function emittedModules(outDir) {
  return globSync(
    EMITTED_DIRS.map((dir) => `${dir}/**/*.js`),
    { cwd: outDir }
  )
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => !RUNS_ON_REQUIRE.has(file) && !file.endsWith('.test.js'))
    .filter((file) => !LOAD_EXEMPT.some(({ pattern }) => pattern.test(file)))
    .sort()
}

/** Each emitted module that throws when required, as `{ file, name, message }`. */
export function loadFailures(outDir, files = emittedModules(outDir)) {
  const result = spawnSync(process.execPath, [LOADER], {
    cwd: outDir,
    input: files.map((file) => path.join(outDir, file)).join('\n'),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 5 * 60_000
  })
  const line = result.stdout.trim().split('\n').at(-1)
  if (result.status !== 0 || !line) {
    throw new Error(
      `Module loader exited ${result.status ?? result.signal}: ${result.stderr.slice(-2000)}`
    )
  }
  return JSON.parse(line).map((failure) => ({
    ...failure,
    file: path.relative(outDir, failure.file).replaceAll('\\', '/')
  }))
}

/** The built CLI's --help: null when it exits 0, else what it printed. */
export function cliHelpFailure(outDir) {
  const entry = path.join(outDir, 'cli', 'index.js')
  if (!existsSync(entry)) {
    return `${entry} is missing`
  }
  const result = spawnSync(process.execPath, [entry, '--help'], {
    encoding: 'utf8',
    timeout: 60_000
  })
  return result.status === 0
    ? null
    : `exit ${result.status ?? result.signal}: ${result.stderr.slice(-2000)}`
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const outDir = path.resolve(process.argv[2] ?? path.join(REPO_ROOT, 'out'))
  const files = emittedModules(outDir)
  if (files.length === 0) {
    console.error(
      `verify-built-modules-load: no emitted modules under ${outDir}; run build:cli first`
    )
    process.exit(1)
  }
  const failures = loadFailures(outDir, files)
  const help = cliHelpFailure(outDir)
  for (const { file, name, message } of failures) {
    console.error(`${file}: ${name}: ${message}`)
  }
  if (help) {
    console.error(`cli/index.js --help: ${help}`)
  }
  if (failures.length > 0 || help) {
    process.exit(1)
  }
  console.log(`verify-built-modules-load: ${files.length} modules load and the CLI starts`)
}
