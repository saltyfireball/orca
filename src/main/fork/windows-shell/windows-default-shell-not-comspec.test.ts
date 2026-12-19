import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { win32 as pathWin32 } from 'node:path'
import type * as NodeFs from 'node:fs'

// BAD-1995: COMSPEC always names cmd.exe on Windows, so it is never the default terminal shell.

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  // Only the inbox PowerShell exists on this simulated Windows machine.
  const statSync = ((path: string, ...rest: unknown[]) =>
    String(path).toLowerCase().endsWith('\\windowspowershell\\v1.0\\powershell.exe')
      ? { isFile: () => true, size: 1 }
      : // oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: forwards the real call unchanged.
        (actual.statSync as any)(path, ...rest)) as typeof actual.statSync
  return { ...actual, default: { ...actual, statSync }, statSync }
})

const originalPlatform = process.platform

describe('Windows default shell without a tab or setting shell (BAD-1995)', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.stubEnv('COMSPEC', 'C:\\Windows\\System32\\cmd.exe')
    vi.stubEnv('ComSpec', 'C:\\Windows\\System32\\cmd.exe')
    vi.stubEnv('SystemRoot', 'C:\\Windows')
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    vi.unstubAllEnvs()
  })

  it('spawns PowerShell in a daemon-off pane, not COMSPEC', async () => {
    const { createLocalPtyLaunchPlan, DeferredLocalPtyLaunchPlan } =
      await import('../../providers/local-pty/local-pty-launch-plan')
    const planned = createLocalPtyLaunchPlan(
      { cols: 80, rows: 24, cwd: 'C:\\work\\demo' },
      () => ({})
    )
    const plan =
      planned instanceof DeferredLocalPtyLaunchPlan
        ? planned.finish(await planned.pending)
        : planned
    expect(pathWin32.basename(plan.shellPath).toLowerCase()).toBe('powershell.exe')
  })

  it('reports PowerShell as the daemon-off default shell, and a set shell as itself', async () => {
    const { getDefaultLocalPtyShell } =
      await import('../../providers/local-pty/local-pty-session-operations')
    expect(await getDefaultLocalPtyShell(() => ({}))).toBe('powershell.exe')
    expect(await getDefaultLocalPtyShell(() => ({ getWindowsShell: () => 'cmd.exe' }))).toBe(
      'cmd.exe'
    )
  })
})
