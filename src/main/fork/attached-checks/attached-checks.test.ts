// BAD-2160: the fork checks that hang on an object upstream owns, on the real runtime and RPC server.
// The first test fails when an upstream merge moves such an object, which no conflict or typecheck shows.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { FORK_DEVICE_APPROVAL_PENDING_CODE } from '#shared/fork/device-approval'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import {
  attachForkDeviceApproval,
  forkDeviceApprovalRefusal,
  forkDeviceApprovalWait
} from '../device-approval/device-approval-service'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { isOrcaRuntime, startForkRuntimeSettleServices } from '../runtime-settle-hooks'
import { forkDetachedChecks, forkReportDetachedChecks } from './attached-checks'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  setIdleRecoveryDesktopNotifier(null)
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.restoreAllMocks()
})

function dataFolder(): string {
  const path = mkdtempSync(join(tmpdir(), 'fork-attached-checks-'))
  cleanups.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}

/** What the log and the owner's desktop are told. */
function heard() {
  const logged: string[] = []
  const notices: string[] = []
  vi.spyOn(console, 'error').mockImplementation((...words) => void logged.push(words.join(' ')))
  setIdleRecoveryDesktopNotifier((title, body) => void notices.push(`${title}: ${body}`))
  return { logged, notices }
}

const noStore = () => ({
  parts: {
    host: {
      requireStore: () => {
        throw new Error('no store yet')
      }
    }
  }
})

it('finds every check attached on a started server, and says nothing', async () => {
  const runtime = new OrcaRuntimeService()
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: dataFolder(),
    enableWebSocket: true,
    wsPort: 0,
    methods: STATUS_METHODS
  })
  await server.start()
  cleanups.push(() => server.stop().catch(() => {}))
  // With no registry the rows check would have nothing to answer for.
  expect(server.getDeviceRegistry()).not.toBeNull()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the services' runtime type is wider than the class.
  const whole = isOrcaRuntime(runtime as never)
  expect(forkDetachedChecks(runtime, whole)).toEqual([])
  const { logged, notices } = heard()
  forkReportDetachedChecks(runtime, whole)
  expect([...logged, ...notices]).toEqual([])
})

it('refuses a paired device on a runtime no host is registered for, and not where a host has no device registry', () => {
  const { logged } = heard()
  const device = new DeviceRegistry(dataFolder()).addDevice('Test laptop', 'runtime')
  const runtime = {}
  const refusal = forkDeviceApprovalRefusal(
    runtime,
    device,
    { id: 'r1', method: 'worktree.list' },
    'runtime-1'
  )
  expect(refusal).toContain(FORK_DEVICE_APPROVAL_PENDING_CODE)
  expect(refusal).toContain('Device approval is not running on this computer')
  // It may still finish its own pairing, as a waiting device may.
  expect(forkDeviceApprovalWait(runtime, device, 'status.get')).toBeNull()
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain('[device approval] not attached')

  const bare = {
    getDeviceRegistry: () => null,
    revokeMobileDevice: async () => ({ revoked: false }),
    revokeRuntimeAccess: () => false
  }
  attachForkDeviceApproval(bare, { userDataPath: dataFolder(), runtime: noStore() })
  expect(forkDeviceApprovalWait(bare, device, 'worktree.list')).toBeNull()
  expect(forkDetachedChecks(bare, true)).toEqual([])
})

it('logs each check that is not attached by name and tells the owner once', async () => {
  const { logged, notices } = heard()
  // The hook both hosts call once the runtime is ready; the services after the report need a real one.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the report reads it.
  expect(() => startForkRuntimeSettleServices(noStore() as never)).toThrow()
  await vi.waitFor(() => expect(notices).toHaveLength(1))
  for (const name of ['device approval', 'usage-limit carry-on', "bots' own-removal check"]) {
    expect(logged.some((line) => line.includes(`${name} is not attached`))).toBe(true)
    expect(notices[0]).toContain(name)
  }
})
