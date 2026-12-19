import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildWindowsPowerShellSpawnAttempts } from '../../providers/shell-launch/windows/shell-fallback-chain'
import { spawnShellWithFallback } from '../../providers/local-pty/local-pty-executable-spawn'

// BAD-1995: a PowerShell pane must not silently become cmd.exe when the encoded launch is refused.

const { ptySpawn } = vi.hoisted(() => ({ ptySpawn: vi.fn() }))

vi.mock('node-pty', () => ({ spawn: ptySpawn }))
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

const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const INBOX = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const CMD = 'C:\\Windows\\System32\\cmd.exe'

const resolveOptions = {
  platform: 'win32' as const,
  env: {
    SystemRoot: 'C:\\Windows',
    ComSpec: CMD,
    ProgramFiles: 'C:\\Program Files'
  },
  isRealExecutable: () => true,
  listDirectory: (dir: string) => (dir === 'C:\\Program Files\\PowerShell' ? ['7'] : []),
  readAppPaths: () => []
}

function attemptsFor(shellPath: string, startupCommand?: string) {
  return buildWindowsPowerShellSpawnAttempts({
    shellPath,
    cwd: 'C:\\work\\demo',
    defaultCwd: 'C:\\Users\\sample',
    startupCommand,
    resolveOptions
  })
}

/** A policy that refuses any PowerShell carrying an encoded command, as managed machines do. */
function refuseEncodedPowerShell(_file: string, args: string[]): { pid: number } {
  if (args.includes('-EncodedCommand')) {
    throw new Error('Cannot create process, error code: 5')
  }
  return { pid: 42 }
}

const originalPlatform = process.platform
const originalUseRustPtyHost = process.env.ORCA_USE_RUST_PTY_HOST

describe('Windows PowerShell plain retry (BAD-1995)', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    process.env.ORCA_USE_RUST_PTY_HOST = '0'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    if (originalUseRustPtyHost === undefined) {
      delete process.env.ORCA_USE_RUST_PTY_HOST
    } else {
      process.env.ORCA_USE_RUST_PTY_HOST = originalUseRustPtyHost
    }
    vi.restoreAllMocks()
    ptySpawn.mockReset()
  })

  it('retries Windows PowerShell plainly before cmd.exe', () => {
    const attempts = attemptsFor('powershell.exe')
    expect(attempts.map((attempt) => [attempt.shellPath, attempt.shellArgs.slice(0, 3)])).toEqual([
      [INBOX, ['-NoLogo', '-NoExit', '-EncodedCommand']],
      [INBOX, ['-NoLogo', '-NoExit']],
      [CMD, ['/K', expect.any(String)]]
    ])
  })

  it('tries every encoded PowerShell, then each PowerShell plainly, and cmd.exe last', () => {
    const attempts = attemptsFor('pwsh.exe')
    expect(attempts.map((attempt) => [attempt.shellPath, attempt.shellArgs.slice(0, 3)])).toEqual([
      [PWSH, ['-NoLogo', '-NoExit', '-EncodedCommand']],
      [INBOX, ['-NoLogo', '-NoExit', '-EncodedCommand']],
      [PWSH, ['-NoLogo', '-NoExit']],
      [INBOX, ['-NoLogo', '-NoExit']],
      [CMD, ['/K', expect.any(String)]]
    ])
  })

  it('types the startup line into a plain retry instead of carrying it in argv', () => {
    const attempts = attemptsFor('pwsh.exe', 'claude')
    const plain = attempts.filter((attempt) => attempt.shellArgs.join(' ') === '-NoLogo -NoExit')
    expect(plain.map((attempt) => attempt.startupCommandDeliveredInShellArgs)).toEqual([
      false,
      false
    ])
    expect(plain.map((attempt) => attempt.effectiveCwd)).toEqual([
      'C:\\work\\demo',
      'C:\\work\\demo'
    ])
  })

  it('leaves a cmd.exe pane alone: cmd only when it is picked', () => {
    expect(attemptsFor('cmd.exe')).toEqual([])
  })

  it('opens PowerShell, not cmd.exe, in a daemon pane when encoded launches are refused', async () => {
    ptySpawn.mockImplementation(refuseEncodedPowerShell)
    const attempts = attemptsFor('pwsh.exe')
    const { spawnNativeDaemonPty } = await import('../../daemon/pty-subprocess/native-pty-spawn')
    const spawned = await spawnNativeDaemonPty({
      shellPath: attempts[0].shellPath,
      shellArgs: attempts[0].shellArgs,
      spawnCwd: attempts[0].effectiveCwd,
      env: {},
      cols: 80,
      rows: 24,
      windowsFallbackAttempts: attempts
    })
    expect(spawned.shellPath).toBe(PWSH)
    expect(spawned.startupCommandDeliveredInShellArgs).toBe(false)
    const launched = ptySpawn.mock.calls.map((call) => call[0])
    expect(launched).not.toContain(CMD)
    expect(ptySpawn.mock.calls.at(-1)?.slice(0, 2)).toEqual([PWSH, ['-NoLogo', '-NoExit']])
  })

  it('opens PowerShell, not cmd.exe, in a daemon-off pane when encoded launches are refused', () => {
    ptySpawn.mockImplementation(refuseEncodedPowerShell)
    const attempts = attemptsFor('pwsh.exe')
    const result = spawnShellWithFallback({
      shellPath: attempts[0].shellPath,
      shellArgs: attempts[0].shellArgs,
      cols: 80,
      rows: 24,
      cwd: attempts[0].effectiveCwd,
      env: {},
      ptySpawn,
      windowsFallbackAttempts: attempts
    })
    expect(result.shellPath).toBe(PWSH)
    expect(ptySpawn.mock.calls.map((call) => call[0])).not.toContain(CMD)
  })

  it('still reaches cmd.exe when no PowerShell can start at all', async () => {
    ptySpawn.mockImplementation((file: string) => {
      if (file !== CMD) {
        throw new Error('Cannot create process, error code: 5')
      }
      return { pid: 7 }
    })
    const attempts = attemptsFor('powershell.exe')
    const { spawnNativeDaemonPty } = await import('../../daemon/pty-subprocess/native-pty-spawn')
    const spawned = await spawnNativeDaemonPty({
      shellPath: attempts[0].shellPath,
      shellArgs: attempts[0].shellArgs,
      spawnCwd: attempts[0].effectiveCwd,
      env: {},
      cols: 80,
      rows: 24,
      windowsFallbackAttempts: attempts
    })
    expect(spawned.shellPath).toBe(CMD)
  })
})
