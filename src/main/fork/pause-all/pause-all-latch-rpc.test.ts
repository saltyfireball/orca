// Pause all latch (BAD-1445, FORK.md "Pause all"): through the CLI, the RPC server and the real
// switch file. A person engages with `orca pause-all`; moving or deleting fork-pause-all.json does
// not release it, also over a restart; only `orca resume-all` does.
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({ getPath: () => paths.userData, isPackaged: () => false }),
  hasAppEnvironment: () => true
}))

import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_PAUSE_ALL_METHODS } from '../../runtime/rpc/methods/fork/fork-pause-all'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_PAUSE_ALL_HANDLERS } from '../../../cli/fork/pause-all-handlers'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import type { ForkPauseAllResult } from '../../../shared/fork/pause-all'
import {
  PAUSE_ALL_LATCH_FILE_NAME,
  PAUSE_ALL_STATE_FILE_NAME,
  forkPauseAllRefusal,
  refreshForkPauseAll,
  resetForkPauseAllCacheForTests
} from './pause-all-state'

type Store = ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>

let server: OrcaRuntimeRpcServer
let rpcFolder: string

beforeEach(async () => {
  paths.userData = mkdtempSync(join(tmpdir(), 'pause-all-latch-'))
  rpcFolder = mkdtempSync(join(tmpdir(), 'pause-all-latch-rpc-'))
  resetForkPauseAllCacheForTests()
  const runtime = new OrcaRuntimeService()
  const store = { getSettings: () => getDefaultSettings('/home/someone') }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fork.pauseAll reads only getSettings.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(store as unknown as Store)
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...FORK_PAUSE_ALL_METHODS],
    userDataPath: rpcFolder,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(paths.userData, { recursive: true, force: true })
  rmSync(rpcFolder, { recursive: true, force: true })
})

const client = () => new RuntimeClient(rpcFolder, 10_000, null, null)
const cli = () => ({
  client: client(),
  flags: new Map<string, string | boolean>([['hosts', 'local']]),
  cwd: rpcFolder,
  json: true
})
const status = () =>
  client()
    .call<ForkPauseAllResult>('fork.pauseAll.status', {})
    .then((response) => response.result.state)
const file = (): string => join(paths.userData, PAUSE_ALL_STATE_FILE_NAME)
const marker = (): string => join(paths.userData, PAUSE_ALL_LATCH_FILE_NAME)

describe('Pause all holds until resume-all (BAD-1445)', () => {
  it('stays engaged when its file is moved away, and the file comes back', async () => {
    await FORK_PAUSE_ALL_HANDLERS['pause-all'](cli())
    renameSync(file(), join(paths.userData, 'elsewhere.json'))
    await refreshForkPauseAll()
    expect(await status()).toMatchObject({ engaged: true, by: 'cli' })
    expect(existsSync(file())).toBe(true)
    expect(forkPauseAllRefusal()).toContain('Paused by pause-all')
  })

  it('stays engaged over a restart with its file deleted, and a person releases it', async () => {
    await FORK_PAUSE_ALL_HANDLERS['pause-all'](cli())
    rmSync(file())
    resetForkPauseAllCacheForTests()
    await refreshForkPauseAll()
    expect(await status()).toMatchObject({ engaged: true })

    await FORK_PAUSE_ALL_HANDLERS['resume-all'](cli())
    expect(await status()).toMatchObject({ engaged: false })
    expect(existsSync(file()) || existsSync(marker())).toBe(false)
    resetForkPauseAllCacheForTests()
    await refreshForkPauseAll()
    expect(await status()).toMatchObject({ engaged: false })
  })

  it('reads off on a host that never engaged it', async () => {
    expect(await status()).toMatchObject({ engaged: false })
    expect(forkPauseAllRefusal()).toBeNull()
  })
})
