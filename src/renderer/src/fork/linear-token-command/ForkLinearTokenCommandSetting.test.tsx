// @vitest-environment happy-dom
// Linear from a token command (BAD-1387 follow-up): the Settings card picks a paired server and sets
// its command there. Its calls go through the real fork.linearTokenCommand.* methods on the real RPC
// dispatcher of a test runtime (the server), as a paired window's calls arrive; this computer's
// value is written through the window's own settings and never sent to the server.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { ForkLinearTokenCommandSetting } from './ForkLinearTokenCommandSetting'

// The server half is main-process code. It is loaded at run time (the renderer's type check does
// not take main-process files); this is its shape.
type TestServer = {
  call: (as: 'paired' | 'local', method: string, params?: unknown) => Promise<unknown>
  savedCommand: () => string
  close: () => Promise<void>
}
const SERVER_FIXTURE =
  '../../../../main/fork/linear-token-command/linear-token-command-host.test-fixture'

const host = { dir: '', server: null as TestServer | null }

vi.mock('electron', () => ({
  app: { getPath: () => host.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({ ...process.env })
}))

const appState = {
  runtimeEnvironments: [{ id: 'env-1', name: 'Example Server' }]
}
vi.mock('@/store', () => ({
  useAppStore: <T,>(select: (s: typeof appState) => T): T => select(appState)
}))
// Upstream's searchable select; a plain one picks the same targets.
vi.mock('@/components/settings/host-scope/SettingsHostScopePicker', () => ({
  SettingsHostScopePicker: ({ onChoose }: { onChoose: (choice: RuntimeClientTarget) => void }) => (
    <select
      aria-label="Host"
      onChange={(event) =>
        onChoose(
          event.target.value === 'local'
            ? { kind: 'local' }
            : { kind: 'environment', environmentId: event.target.value }
        )
      }
    >
      <option value="local">This computer</option>
      <option value="env-1">Example Server</option>
    </select>
  )
}))

const localCalls: string[] = []
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  // A paired server's calls arrive there as a paired window's do.
  callRuntimeRpc: async (target: RuntimeClientTarget, method: string, params?: unknown) => {
    if (target.kind === 'local') {
      localCalls.push(method)
      return { command: '', linear: 'off' }
    }
    return host.server!.call('paired', method, params)
  }
}))

// Loaded here, not in a hook: it is most of the main process, and a hook has a time limit (BAD-2280).
const { openLinearTokenCommandTestServer } = (await import(/* @vite-ignore */ SERVER_FIXTURE)) as {
  openLinearTokenCommandTestServer: (dir: string) => TestServer
}

function serverLine(): string {
  const list = screen.getByRole('list', { name: 'Linear on each host' })
  return within(list).getByText('Example Server').parentElement?.textContent ?? ''
}

beforeEach(() => {
  host.dir = mkdtempSync(join(tmpdir(), 'linear-token-command-card-'))
  host.server = openLinearTokenCommandTestServer(host.dir)
  localCalls.length = 0
})

afterEach(async () => {
  cleanup()
  await host.server?.close()
  host.server = null
  rmSync(host.dir, { recursive: true, force: true })
})

describe('ForkLinearTokenCommandSetting', () => {
  it('sets the command on the paired server the picker names, and shows each host', async () => {
    const updateSettings = vi.fn()
    render(
      <ForkLinearTokenCommandSetting
        settings={{ forkLinearTokenCommand: '' } as GlobalSettings}
        updateSettings={updateSettings}
      />
    )
    await waitFor(() => expect(serverLine()).toContain('Command: off. Linear: not connected'))

    fireEvent.change(screen.getByLabelText('Host'), {
      target: { value: 'env-1' }
    })
    const input = screen.getByLabelText('Command') as HTMLInputElement
    await waitFor(() => expect(input.disabled).toBe(false))
    fireEvent.change(input, { target: { value: '  exit 3  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(host.server!.savedCommand()).toBe('exit 3'))
    await waitFor(() =>
      expect(serverLine()).toContain(
        'Command: exit 3. Linear: not connected, the command gave no key'
      )
    )
    expect(input.value).toBe('exit 3')
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it("writes this computer's own value through the window's settings, not the server", async () => {
    const updateSettings = vi.fn()
    render(
      <ForkLinearTokenCommandSetting
        settings={{ forkLinearTokenCommand: '' } as GlobalSettings}
        updateSettings={updateSettings}
      />
    )
    const input = screen.getByLabelText('Command') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'echo local' } })
    fireEvent.blur(input)
    expect(updateSettings).toHaveBeenCalledWith({
      forkLinearTokenCommand: 'echo local'
    })
    expect(host.server!.savedCommand()).toBe('')
    expect(localCalls.every((method) => method === 'fork.linearTokenCommand.status')).toBe(true)
  })
})
