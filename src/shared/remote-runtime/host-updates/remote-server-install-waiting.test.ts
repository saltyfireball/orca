// BAD-1227: a host that holds the restart for busy agents answers what it waits on; the client's
// install stage keeps the entry downloaded with that answer instead of waiting out a restart.
import { describe, expect, it, vi } from 'vitest'
import type { RemoteServerUpdaterSnapshot } from '../host-catalog/remote-server-update'
import type { RemoteServerUpdateEntry } from './remote-server-update-entry'
import { installRemoteServerUpdate } from './remote-server-update-stages'

const entry: RemoteServerUpdateEntry = {
  environmentId: 'env-1',
  name: 'Build box',
  phase: 'downloaded',
  currentVersion: '1.0.0',
  targetVersion: '2.0.0',
  progress: null,
  runtimeId: 'runtime-1',
  liveTabCount: 0,
  liveLeafCount: 0,
  support: null,
  error: null
}

function transport(waiting?: { chats: number; terminals: number; names: string[] }) {
  return {
    getRuntimeStatus: vi.fn(async () => ({ runtimeId: 'runtime-2', appVersion: '2.0.0' })),
    // The runtime the entry was read from, which upstream checks before it installs.
    getUpdaterStatus: vi.fn(async (): Promise<RemoteServerUpdaterSnapshot> => ({
      appVersion: '1.0.0',
      runtimeId: 'runtime-1',
      support: {
        installMode: 'supervised-headless-serve',
        automatic: true,
        reason: 'available'
      },
      status: { state: 'downloaded', version: '2.0.0' }
    })),
    check: vi.fn(),
    download: vi.fn(),
    install: vi.fn(async () => ({
      accepted: true as const,
      fromVersion: '1.0.0',
      targetVersion: '2.0.0',
      runtimeId: 'runtime-1',
      ...(waiting ? { waiting } : {})
    })),
    wait: vi.fn(async () => undefined)
  }
}

describe('installRemoteServerUpdate with a host that waits (BAD-1227)', () => {
  it('stays downloaded and says what the host waits on, without a restart wait', async () => {
    const waiting = { chats: 2, terminals: 1, names: ['Fix the build'] }
    const link = transport(waiting)
    const onProgress = vi.fn()

    const next = await installRemoteServerUpdate(entry, link, onProgress)

    expect(next).toMatchObject({ phase: 'downloaded', installWaiting: waiting, error: null })
    expect(next.install).toBeUndefined()
    expect(link.getRuntimeStatus).not.toHaveBeenCalled()
    expect(onProgress).toHaveBeenLastCalledWith(next)
  })

  it('drops an earlier wait once the host restarts', async () => {
    const earlier = { ...entry, installWaiting: { chats: 1, terminals: 0, names: [] } }

    const next = await installRemoteServerUpdate(earlier, transport(), vi.fn())

    expect(next.phase).toBe('updated')
    expect(next.installWaiting).toBeUndefined()
  })
})
