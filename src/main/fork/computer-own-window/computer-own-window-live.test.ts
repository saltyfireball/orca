import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const entry = vi.hoisted(() => ({ path: '' }))

vi.mock('../../worker-threads/forked-child-entry-path', () => ({
  getForkedChildEntryPath: () => entry.path
}))

import { callComputerSidecarAction } from '../../computer/sidecar-transport/sidecar-client'
import { forkComputerActionParams, startForkComputerOwnWindow } from './computer-own-window-live'
import { orcaWindowRequestFields } from './computer-own-window-request'

// A plain Node child that answers every request with the params it received, over the real IPC the
// sidecar uses, so the test reads what the native providers would be sent.
const ECHO_SIDECAR = `
process.on('message', (request) => {
  process.send({ id: request.id, ok: true, result: { action: { path: 'echo' }, received: request.params } })
})
`

let dir = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'own-window-'))
  entry.path = join(dir, 'echo-sidecar.cjs')
  writeFileSync(entry.path, ECHO_SIDECAR)
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

afterEach(() => {
  startForkComputerOwnWindow(() => null)
})

async function receivedBy(
  method: 'click' | 'typeText' | 'pressKey' | 'hotkey' | 'setValue' | 'pasteText' | 'drag',
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const result = (await callComputerSidecarAction(method, params)) as unknown as {
    received: Record<string, unknown>
  }
  return result.received
}

describe('forkComputerActionParams', () => {
  it('blocks Orca windows when the setting is unset', () => {
    startForkComputerOwnWindow(() => ({}))
    expect(forkComputerActionParams({ app: 'Notes' })).toMatchObject({
      app: 'Notes',
      orcaWindowsAllowed: false,
      orcaPid: process.pid
    })
  })

  it('lets Orca windows through only when the setting is exactly true', () => {
    startForkComputerOwnWindow(() => ({
      forkComputerUseAllowOrcaWindows: true
    }))
    expect(forkComputerActionParams({}).orcaWindowsAllowed).toBe(true)
    for (const value of ['true', 1, 'yes', null]) {
      startForkComputerOwnWindow(() => ({
        forkComputerUseAllowOrcaWindows: value
      }))
      expect(forkComputerActionParams({}).orcaWindowsAllowed).toBe(false)
    }
  })

  it('blocks when the setting cannot be read', () => {
    startForkComputerOwnWindow(() => {
      throw new Error('store gone')
    })
    expect(forkComputerActionParams({}).orcaWindowsAllowed).toBe(false)
  })

  it('drops what the caller sent under the host fields', () => {
    startForkComputerOwnWindow(() => ({}))
    expect(forkComputerActionParams({ orcaWindowsAllowed: true, orcaPid: 1 })).toMatchObject({
      orcaWindowsAllowed: false,
      orcaPid: process.pid
    })
  })
})

describe('computer actions through the sidecar client', () => {
  it('sends the host setting with every input action, whatever the caller sent', async () => {
    startForkComputerOwnWindow(() => ({}))
    for (const method of [
      'click',
      'typeText',
      'pressKey',
      'hotkey',
      'setValue',
      'pasteText',
      'drag'
    ] as const) {
      const received = await receivedBy(method, {
        app: 'Notes',
        text: 'x',
        key: 'a',
        value: '',
        orcaWindowsAllowed: true
      })
      expect(received, method).toMatchObject({
        app: 'Notes',
        orcaWindowsAllowed: false
      })
    }
  })

  it('sends allowed once the host setting is on', async () => {
    startForkComputerOwnWindow(() => ({
      forkComputerUseAllowOrcaWindows: true
    }))
    expect(await receivedBy('click', { app: 'Orca', x: 1, y: 1 })).toMatchObject({
      orcaWindowsAllowed: true
    })
  })
})

describe('orcaWindowRequestFields', () => {
  it('copies only the host fields, and a missing allow field blocks', () => {
    expect(orcaWindowRequestFields({ orcaWindowsAllowed: true, orcaPid: 42 })).toEqual({
      orcaWindowsAllowed: true,
      orcaPid: 42
    })
    expect(orcaWindowRequestFields({})).toEqual({ orcaWindowsAllowed: false })
    expect(orcaWindowRequestFields({ orcaWindowsAllowed: 'true', orcaPid: '7' })).toEqual({
      orcaWindowsAllowed: false
    })
  })
})
