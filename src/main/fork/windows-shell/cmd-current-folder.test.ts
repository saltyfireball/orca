// BAD-2222: cmd.exe looks a bare name up in the current folder before PATH, so a `claude.cmd` in a
// checkout would run in place of the real one. NoDefaultCurrentDirectoryInExePath turns that off; each
// cmd.exe Orca starts has it, and no other shell does. Not run on Windows: this reads what is spawned.
import type * as ChildProcessModule from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { ptySpawn, rustSpawn, childSpawn, rust } = vi.hoisted(() => ({
  ptySpawn: vi.fn(),
  rustSpawn: vi.fn(),
  childSpawn: vi.fn(),
  rust: { on: false }
}))

vi.mock('node-pty', () => ({ spawn: ptySpawn }))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcessModule>()),
  spawn: childSpawn
}))
vi.mock('../../pty/rust-pty-host/pty-backend', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSharedRustPtyHostClient: async () => (rust.on ? { spawnPty: rustSpawn } : null)
}))
vi.mock('../../ssh/targets/ssh-target-registry', () => ({ getSshConnectionManager: vi.fn() }))
vi.mock('../../workspace-hooks/windows-hook-command', () => ({
  resolveHookCommand: async (command: string) => ({ command })
}))
vi.mock('../../windows/windows-pty-job', () => ({ assignHostProcessToKillOnCloseJob: vi.fn() }))
vi.mock('@orca/process-host/wsl-distro-allowlist', () => ({ assertWslDistroAllowed: vi.fn() }))
vi.mock('../../daemon/process-scopes/terminal-scopes-runtime', () => ({
  wrapPtySpawnInTerminalScope: (file: string, args: string[], env: Record<string, string>) => ({
    file,
    args,
    env
  })
}))
vi.mock('../../daemon/pty-subprocess/conpty-startup-input-reader', () => ({
  spawnConptyWithInputReader: (spawn: () => Promise<unknown>) => spawn()
}))
vi.mock('../../daemon/pty-subprocess/daemon-pty-physical-owner', () => ({
  createDaemonPtyPhysicalOwner: () => ({
    completion: Promise.resolve(),
    exitCode: () => null,
    recover: async () => {},
    observeExit: () => {}
  })
}))

import { resolveSpawn } from '@orca/process-host/spawn-resolution'
import { runAutomationPrecheck } from '../../automations/dispatch/precheck-runner'
import { spawnNativeDaemonPty } from '../../daemon/pty-subprocess/native-pty-spawn'
import { loadLocalPtyRuntimeSpawn } from '../../providers/local-pty/local-pty-runtime-spawn'

const NAME = 'NoDefaultCurrentDirectoryInExePath'
const CMD = 'C:\\Windows\\System32\\cmd.exe'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const WSL = 'C:\\Windows\\System32\\wsl.exe'
const originalPlatform = process.platform

/** What each started program had for the variable, in order. */
const seen: [string, string | undefined][] = []
const record = (file: string, env: Record<string, string>) => {
  seen.push([file.split('\\').at(-1) ?? file, env[NAME]])
}

const pane = (shellPath: string, attempts: string[] = []) => ({
  shellPath,
  shellArgs: [],
  env: { PATH: 'C:\\tools' },
  cols: 80,
  rows: 24,
  windowsFallbackAttempts: attempts.map((path) => ({
    shellPath: path,
    shellArgs: [],
    effectiveCwd: 'C:\\work\\demo',
    validationCwd: 'C:\\work\\demo',
    startupCommandDeliveredInShellArgs: false
  }))
})
const daemonPane = (...args: Parameters<typeof pane>) =>
  spawnNativeDaemonPty({ ...pane(...args), spawnCwd: 'C:\\work\\demo' })
const localPane = async (...args: Parameters<typeof pane>) =>
  (await loadLocalPtyRuntimeSpawn())({ ...pane(...args), cwd: 'C:\\work\\demo' })

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '0')
  vi.stubEnv(NAME, undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  seen.length = 0
  const spawnPty = (file: string, _args: string[], options: { env: Record<string, string> }) => {
    record(file, options.env)
    if (refused.has(file)) {
      throw new Error('Cannot create process, error code: 5')
    }
    return { pid: 42 }
  }
  ptySpawn.mockImplementation(spawnPty)
  rustSpawn.mockImplementation(async (...args: Parameters<typeof spawnPty>) => spawnPty(...args))
})
const refused = new Set<string>()
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  refused.clear()
  rust.on = false
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it.each([
  ['the terminal daemon', daemonPane, false],
  ['a pane without the daemon', localPane, false],
  ['a pane without the daemon on the Rust host', localPane, true]
])('%s: cmd.exe has it, PowerShell and WSL do not', async (_name, open, onRust) => {
  rust.on = onRust
  await open(CMD)
  await open(POWERSHELL, [POWERSHELL])
  await open(WSL)
  refused.add(POWERSHELL)
  await open(POWERSHELL, [POWERSHELL, CMD])
  expect(seen).toEqual([
    ['cmd.exe', '1'],
    ['powershell.exe', undefined],
    ['wsl.exe', undefined],
    ['powershell.exe', undefined],
    ['cmd.exe', '1']
  ])
})

it.each([
  ['win32', '1'],
  ['linux', undefined]
])('an automation precheck on %s', async (platform, expected) => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  childSpawn.mockImplementation((_command: string, options: { env: Record<string, string> }) => {
    record('precheck', options.env)
    const child = Object.assign(new EventEmitter(), { stdout: null, stderr: null })
    queueMicrotask(() => child.emit('close', 0))
    return child
  })
  await runAutomationPrecheck({
    precheck: { command: 'claude --version', timeoutSeconds: 5 },
    target: { type: 'local', cwd: process.cwd() }
  })
  expect(seen).toEqual([['precheck', expected]])
})

it('a start script Orca cannot read, and a line it gives cmd.exe, have it; a program does not', () => {
  const env = { ComSpec: CMD, SystemRoot: 'C:\\Windows' }
  const start = (program: string) =>
    resolveSpawn({ program, args: ['/d', '/c', 'npm test'], env }, 'win32')
  const script = start('C:\\tools\\unreadable.cmd')
  expect([script.file, script.options.env]).toEqual([CMD, { ...env, [NAME]: '1' }])
  expect(start(CMD).options.env).toEqual({ ...env, [NAME]: '1' })
  expect(start('C:\\tools\\claude.exe').options.env).toEqual(env)
  // A value the person set, in any case, stays the only one.
  const own = { ...env, NODEFAULTCURRENTDIRECTORYINEXEPATH: 'yes' }
  expect(resolveSpawn({ program: CMD, args: [], env: own }, 'win32').options.env).toEqual(own)
})
