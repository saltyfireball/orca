// BAD-1246: a paired server that holds an accepted update install for busy agents shows it on the
// desktop's row: the status reads Waiting to restart and the meta line says what it waits on, in
// the phone sheet's words; with no wait the row reads as before.
import { describe, expect, it } from 'vitest'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import { getRuntimeServerProblemLine } from './runtime-server-row-meta'
import { getRuntimeServerStatusIndicator } from './runtime-server-row-presentation'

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

function line(remoteUpdate: RemoteServerUpdateEntry) {
  return getRuntimeServerProblemLine({
    environment: { lastUsedAt: null },
    row: {
      accessRevoked: false,
      serverReplaced: false,
      effectiveDetails: undefined,
      problem: null,
      probeFailed: false,
      compatibilityBlocked: false
    },
    remoteUpdate,
    managedStatusError: null,
    managedSummary: null,
    address: null
  })
}

function indicator(remoteUpdate: RemoteServerUpdateEntry) {
  return getRuntimeServerStatusIndicator({
    connectionState: 'connected',
    accessRevoked: false,
    compatibilityBlocked: false,
    probeFailed: false,
    connecting: false,
    disconnecting: false,
    remoteUpdate
  })
}

describe('a paired server holding its update install (BAD-1246)', () => {
  it('names the counts and the chats it waits on', () => {
    const waiting = {
      ...entry,
      installWaiting: { chats: 2, terminals: 1, names: ['Fix the build', 'Tidy docs'] }
    }

    expect(line(waiting)).toEqual({
      text: 'Waiting for 2 chats, 1 terminal agent (Fix the build, Tidy docs) to finish. Orca restarts by itself once they do.',
      destructive: false
    })
    expect(indicator(waiting)).toEqual({ label: 'Waiting to restart', tone: 'muted', busy: true })
  })

  it('reads without names, and as before once the wait ends', () => {
    expect(line({ ...entry, installWaiting: { chats: 0, terminals: 3, names: [] } })?.text).toBe(
      'Waiting for 3 terminal agents to finish. Orca restarts by itself once they do.'
    )
    expect(line({ ...entry, phase: 'available' })).toBeNull()
    expect(indicator({ ...entry, phase: 'available' })).toEqual({
      label: 'Connected',
      tone: 'success'
    })
  })
})
