// BAD-1659: load every module the CLI build emitted under out/ once, and run the built CLI's
// --help, so an import that runs before it is initialised (a late import or an import cycle in
// the CommonJS output) fails the build instead of every installed `orca` command. The release ran
// into it as `Cannot access 'lazy_zod_schema_1' before initialization` in build:desktop.
// BAD-1672: process and worker entries are run one by one (PROCESS_ENTRIES), and the Linux server
// template's child bundles and CLI get the same check (--orcad-template), before a tarball packs them.
//
//   node config/scripts/fork/verify-built-modules-load.mjs [OUT_DIR]   exits 1 naming each failure
//   node config/scripts/fork/verify-built-modules-load.mjs --orcad-template TEMPLATE_DIR
// BAD-1736: a template target's native addons load on a host of that target (the win32 slots on
// Fork sync's Windows runners), and the template CLI starts there. Needs no install.
//
//   node config/scripts/fork/verify-built-modules-load.mjs --orcad-template-target TEMPLATE_DIR TARGET
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const LOADER = path.join(import.meta.dirname, 'built-module-loader.cjs')
const ENTRY_RUNNER = path.join(import.meta.dirname, 'built-entry-runner.cjs')
/** The tsc CommonJS output of build:cli; electron-vite's bundles beside it in out/main are exempt. */
const EMITTED_DIRS = ['cli', 'main', 'shared']
/** Entry files that run a program when required; each is checked by running it instead. */
const RUNS_ON_REQUIRE = new Set(['cli/index.js'])

/**
 * The process and worker entries the CLI starts by path, where the full build leaves them: each
 * refuses to run outside its worker or parent, so the loader would report its guard. Each runs
 * alone instead (runEntry). A new one fails the loader with its own guard's message: add it here
 * with its source and what starts it.
 * BAD-1701: build:electron-vite runs after build:cli and empties out/main, so an entry from
 * src/main is checked as electron-vite's bundle (out/main/NAME.js), not where tsc wrote it.
 */
export const PROCESS_ENTRIES = [
  {
    file: 'main/profile-state-backup-worker-entry.js',
    source: 'src/main/persistence/profile-state/backup/profile-state-backup-worker-entry.ts',
    reason: 'worker thread the CLI starts by path (tsconfig.cli.json), shipped as the main bundle'
  },
  {
    file: 'shared/remote-runtime/host-store/runtime-environment-store-worker-entry.js',
    source: 'src/shared/remote-runtime/host-store/runtime-environment-store-worker-entry.ts',
    reason: 'worker thread of the runtime environment store'
  }
]

/** Files that may throw on a plain require, each with the reason. */
export const LOAD_EXEMPT = [
  // Test fixtures import vitest, which refuses require(), or a `?raw` asset only vite resolves.
  { pattern: /(?:^|\/)__fixtures__\//, reason: 'test fixture' },
  // Both namings: b-test-fixture.js and b.test-fixture.js.
  { pattern: /[-.]test-fixture\.js$/, reason: 'test fixture' },
  {
    pattern: /(?:^|\/)testing\/[^/]*fixture[^/]*\.js$/,
    reason: 'test fixture'
  },
  // BAD-1980: test helpers named *.test-support.ts (upstream's operation-count helper imports
  // vitest); src/shared is emitted whole, so tsc writes them under out/shared. Tests import them.
  { pattern: /[-.]test-support\.js$/, reason: 'test helper' },
  // electron-vite's bundles (out/main's top-level entries, preloads and workers, and chunks/) load
  // only in Electron or a page; tsc's own output for src/main sits in subfolders.
  // Its process and worker entries (the native host supervisor exits off Windows) are bundles too.
  {
    pattern: /^main\/(?:[^/]+|chunks\/.+)\.js$/,
    reason: 'electron-vite bundle'
  }
]

const isProcessEntry = (file) => PROCESS_ENTRIES.some((entry) => entry.file === file)

/** Repo-relative-to-OUT_DIR paths of the emitted modules to require, sorted. */
export function emittedModules(outDir) {
  return globSync(
    EMITTED_DIRS.map((dir) => `${dir}/**/*.js`),
    { cwd: outDir }
  )
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => !RUNS_ON_REQUIRE.has(file) && !isProcessEntry(file))
    .filter((file) => !file.endsWith('.test.js'))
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

/** A built CLI's --help: null when it exits 0, else what it printed. */
export function cliHelpFailure(outDir, entry = path.join(outDir, 'cli', 'index.js')) {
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

/**
 * Runs one process or worker entry as its program starts, alone in a child node with a throwaway
 * home: null when it loads, exits, or throws its own guard (a plain Error from the entry's own
 * code, as "must run on a worker thread" does), else why it failed. A ReferenceError or TypeError,
 * a missing module, or an error from a module it imports is a load fault.
 */
export function runEntry(file, expectedFault = null) {
  if (!existsSync(file)) {
    return 'missing'
  }
  const home = mkdtempSync(path.join(tmpdir(), 'built-entry-home-'))
  try {
    const resultFile = path.join(home, 'entry-result.json')
    const result = spawnSync(process.execPath, [ENTRY_RUNNER, resultFile, file], {
      cwd: home,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: home
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000
    })
    if (!existsSync(resultFile)) {
      return `ended ${result.status ?? result.signal} before it finished loading: ${String(result.stderr).slice(-2000)}`
    }
    const line = readFileSync(resultFile, 'utf8').trim()
    const outcome = JSON.parse(line)
    if (outcome.outcome !== 'threw') {
      return null
    }
    const fault = `${outcome.name}: ${outcome.message}`
    const guard = outcome.name === 'Error' && outcome.code === null && outcome.ownFrame
    return guard || fault === expectedFault ? null : fault
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

/** Each of PROCESS_ENTRIES under outDir that fails runEntry, as `{ file, message }`. */
export function entryFailures(outDir, entries = PROCESS_ENTRIES) {
  return entries
    .map(({ file }) => ({ file, message: runEntry(path.join(outDir, file)) }))
    .filter(({ message }) => message !== null)
}

/**
 * Server child bundles that read their worker's data before any guard, so outside a worker they
 * fail on it once every import has loaded. Each passes on exactly that fault, named here.
 */
export const ENTRY_EXPECTED_FAULTS = [
  {
    file: 'claude-conversation-fork-worker-entry.js',
    fault: "TypeError: Cannot read properties of null (reading 'kind')",
    reason: 'reads workerData.kind at load; outside a worker workerData is null'
  }
]

/** The Linux server template's child bundles, from the list build-orcad.mjs builds them by. */
export async function orcadTemplateChildren() {
  const { ORCAD_CHILD_ENTRY_POINTS, orcadChildOutputFilename } =
    await import('../orcad-distribution/server-bundle/orcad-entry-build.mjs')
  return Object.values(ORCAD_CHILD_ENTRY_POINTS).map(orcadChildOutputFilename).sort()
}

/**
 * The server template's own bytes (what the Linux tarballs pack): each child bundle runs alone as
 * runEntry does, and its CLI starts with --help. Failures as `{ file, message }`.
 */
export function orcadTemplateFailures(templateDir, children) {
  const expected = (file) => ENTRY_EXPECTED_FAULTS.find((entry) => entry.file === file)?.fault
  const failures = children
    .map((file) => ({
      file,
      message: runEntry(path.join(templateDir, file), expected(file))
    }))
    .filter(({ message }) => message !== null)
  const help = cliHelpFailure(templateDir, path.join(templateDir, 'out', 'cli', 'index.js'))
  return help ? [...failures, { file: 'out/cli/index.js --help', message: help }] : failures
}

/** Where build-orcad-template.mjs puts a target's own files (ORCAD_TEMPLATE_TARGETS_DIR). */
export const TEMPLATE_TARGETS_DIR = 'targets'
/** The addons build-orcad.mjs stages into every win32 slot (ORCAD_WINDOWS_*_FILENAME). */
export const WINDOWS_TEMPLATE_ADDONS = [
  'windows-process-tree.node',
  'windows-registry.node',
  'windows-security.node'
]

/** `win32-x64` for a Windows x64 host; a template target names its platform and arch first. */
const hostTarget = (host) => `${host.platform}-${host.arch}`

/** Each `.node` file under a template target's folder, relative to it, sorted. */
export function templateTargetAddons(templateDir, target) {
  return globSync('**/*.node', { cwd: path.join(templateDir, TEMPLATE_TARGETS_DIR, target) })
    .map((file) => file.replaceAll('\\', '/'))
    .sort()
}

/** Loads one addon in a child node: null when it loads, else the error it ended with. */
export function addonLoadFailure(file) {
  const result = spawnSync(
    process.execPath,
    ['-e', 'process.dlopen({ exports: {} }, process.argv[1])', file],
    { encoding: 'utf8', timeout: 60_000 }
  )
  if (result.status === 0) {
    return null
  }
  const why = String(result.stderr)
    .split('\n')
    .find((line) => /Error/.test(line))
  return `exit ${result.status ?? result.signal}: ${(why ?? result.stderr).trim().slice(0, 2000)}`
}

/**
 * A template target on a host of that target: each addon it ships loads, the win32 ones are all
 * there, and the template CLI starts. A host of another platform or arch is refused, so the check
 * never passes by loading nothing. Failures as `{ file, message }`.
 */
export function orcadTemplateTargetFailures(
  templateDir,
  target,
  host = { platform: process.platform, arch: process.arch }
) {
  if (!target.startsWith(`${hostTarget(host)}`)) {
    return [{ file: target, message: `needs a ${target} host; this is ${hostTarget(host)}` }]
  }
  const targetDir = path.join(TEMPLATE_TARGETS_DIR, target)
  if (!existsSync(path.join(templateDir, targetDir))) {
    return [{ file: targetDir, message: 'missing' }]
  }
  const addons = templateTargetAddons(templateDir, target)
  const missing = target.startsWith('win32-')
    ? WINDOWS_TEMPLATE_ADDONS.filter((name) => !addons.includes(name))
    : []
  const failures = [
    ...missing.map((name) => ({ file: `${targetDir}/${name}`, message: 'missing' })),
    ...addons
      .map((file) => ({
        file: `${targetDir}/${file}`,
        message: addonLoadFailure(path.join(templateDir, targetDir, file))
      }))
      .filter(({ message }) => message !== null)
  ]
  if (addons.length === 0) {
    failures.push({ file: targetDir, message: 'ships no native addon' })
  }
  const help = cliHelpFailure(templateDir, path.join(templateDir, 'out', 'cli', 'index.js'))
  return help ? [...failures, { file: 'out/cli/index.js --help', message: help }] : failures
}

async function main(args) {
  if (args[0] === '--orcad-template-target') {
    const [templateDir, target] = [args[1], args[2]]
    if (!templateDir || !target) {
      console.error('usage: --orcad-template-target TEMPLATE_DIR TARGET')
      return 2
    }
    const failures = orcadTemplateTargetFailures(path.resolve(templateDir), target)
    for (const { file, message } of failures) {
      console.error(`${file}: ${message}`)
    }
    if (failures.length > 0) {
      return 1
    }
    console.log(
      `verify-built-modules-load: ${templateTargetAddons(path.resolve(templateDir), target).length} ${target} addons load and the server CLI starts`
    )
    return 0
  }
  if (args[0] === '--orcad-template') {
    const templateDir = path.resolve(args[1] ?? path.join(REPO_ROOT, 'out', 'orcad-template'))
    const children = await orcadTemplateChildren()
    const failures = orcadTemplateFailures(templateDir, children)
    for (const { file, message } of failures) {
      console.error(`${file}: ${message}`)
    }
    if (failures.length > 0) {
      return 1
    }
    console.log(
      `verify-built-modules-load: ${children.length} server child bundles load and the server CLI starts`
    )
    return 0
  }
  const outDir = path.resolve(args[0] ?? path.join(REPO_ROOT, 'out'))
  const files = emittedModules(outDir)
  if (files.length === 0) {
    console.error(
      `verify-built-modules-load: no emitted modules under ${outDir}; run build:cli first`
    )
    return 1
  }
  const failures = loadFailures(outDir, files)
  const entries = entryFailures(outDir)
  const help = cliHelpFailure(outDir)
  for (const { file, name, message } of failures) {
    console.error(`${file}: ${name}: ${message}`)
  }
  if (failures.some(({ name }) => name === 'Error')) {
    console.error(
      'A process or worker entry that refuses to load outside its worker goes in PROCESS_ENTRIES.'
    )
  }
  for (const { file, message } of entries) {
    console.error(`${file} (process entry): ${message}`)
  }
  if (help) {
    console.error(`cli/index.js --help: ${help}`)
  }
  if (failures.length > 0 || entries.length > 0 || help) {
    return 1
  }
  console.log(
    `verify-built-modules-load: ${files.length} modules and ${PROCESS_ENTRIES.length} process entries load and the CLI starts`
  )
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  process.exitCode = await main(process.argv.slice(2))
}
