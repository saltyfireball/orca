// BAD-2238: a hung usage read ends Codex and not only its launcher, and frees the account's lock.
import { writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))
vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: async () => new Response('{}', { status: 500 }) })
}))

import { fetchCodexRateLimits } from '../../rate-limits/providers/codex/codex-fetcher'
import { chatgptAuth } from '../../rate-limits/providers/codex/codex-app-server-usage.test-fixture'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { createStandInCodex } from './codex-hung-start.test-fixture'

const REAL_WAIT = { timeout: 15_000, interval: 50 }

installRealWorkerThreadChildProcesses()
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it.skipIf(process.platform === 'win32')(
  'reads usage again after a codex that hung behind its launcher',
  async () => {
    const codex = createStandInCodex()
    onTestFinished(() => codex.dispose())
    vi.stubEnv('ORCA_USER_DATA_PATH', codex.root)
    vi.stubEnv('PATH', `${dirname(codex.command)}${delimiter}${process.env.PATH}`)
    writeFileSync(join(codex.home, 'auth.json'), chatgptAuth(Date.now() / 1000 + 86_400))
    const read = () => fetchCodexRateLimits({ codexHomePath: codex.home })

    codex.hang(true)
    const first = read()
    await vi.waitFor(() => expect(codex.starts()).toHaveLength(1), REAL_WAIT)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await first).toMatchObject({ status: 'error', error: 'RPC timeout' })
    expect(codex.alive()).toEqual([])

    codex.hang(false)
    expect(await read()).toMatchObject({ status: 'ok', session: { usedPercent: 12 } })
    expect(codex.starts()).toHaveLength(2)
  },
  60_000
)
