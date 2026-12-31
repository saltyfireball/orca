// BAD-2050: a fork build reads the Bun runtime rollout policy only from the fork's repository.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { FORK_RELEASE_REPO } from '../../../shared/fork/fork-release-repo'
import {
  evaluateBunAotRolloutDecision,
  parseBunAotRolloutPolicy,
  parseBunAotStagedHelperPolicy
} from '../../../shared/runtime/bun-aot-rollout-policy'
import { MAIN_RELEASE_REPO } from '../../../shared/updater/release-channel'

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: (url: string, init?: RequestInit) => fetchMock(url, init) })
}))

import {
  getActiveBunAotRolloutPolicy,
  startBunAotPolicyLiveUpdates
} from '../../bun-runtime/bun-aot-rollout-policy-live-update'
import { FORK_BUN_AOT_POLICY_DIR } from './fork-bun-aot-policy-source'

const VERSION = '1.4.319001'
const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..')

const dirs: string[] = []
const quitHandlers: (() => void)[] = []

async function startPackaged(): Promise<string> {
  const userData = await mkdtemp(join(tmpdir(), 'fork-bun-aot-policy-'))
  dirs.push(userData)
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => VERSION,
    isPackaged: () => true,
    onWillQuit: (handler) => {
      quitHandlers.push(handler)
    },
    exit: () => {},
    getAppMetrics: () => []
  })
  return userData
}

afterEach(async () => {
  for (const stop of quitHandlers.splice(0)) {
    stop()
  }
  fetchMock.mockReset()
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('the Bun runtime rollout policy source (BAD-2050)', () => {
  it("fetches the fork's policy file and applies it", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ revision: 7, rolloutPercent: 25 }), { status: 200 })
    )
    const userData = await startPackaged()
    startBunAotPolicyLiveUpdates()

    await vi.waitFor(() =>
      expect(getActiveBunAotRolloutPolicy(userData, VERSION)).toEqual({
        revision: 7,
        rolloutPercent: 25
      })
    )
    const urls = fetchMock.mock.calls.map(([url]) => url)
    expect(urls).toEqual([
      `https://raw.githubusercontent.com/${FORK_RELEASE_REPO}/main/${FORK_BUN_AOT_POLICY_DIR}/stable.json`
    ])
    for (const url of urls) {
      expect(url).not.toContain(MAIN_RELEASE_REPO)
      expect(url.toLowerCase()).not.toContain('stablyai')
    }
    // Cached under the fork's own name, never upstream's file.
    const cached = await readFile(join(userData, 'fork-bun-aot-policy-stable.json'), 'utf8')
    expect(JSON.parse(cached)).toEqual({ revision: 7, rolloutPercent: 25 })
  })

  it('stays on the shipped default with no fork policy file, ignoring a policy cached from upstream', async () => {
    fetchMock.mockResolvedValue(new Response('Not Found', { status: 404 }))
    const userData = await startPackaged()
    // What a fork build fetched from upstream before this change: half of Macs and Linux hosts.
    await writeFile(
      join(userData, 'bun-aot-policy-stable.json'),
      JSON.stringify({ revision: 4, rolloutPercent: 0, platforms: { darwin: 50, linux: 50 } })
    )
    startBunAotPolicyLiveUpdates()

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    // onFailed reads the fork cache, which does not exist; let that read settle.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const policy = getActiveBunAotRolloutPolicy(userData, VERSION)
    expect(policy).toBeNull()
    for (const platform of ['darwin', 'linux'] as const) {
      expect(
        evaluateBunAotRolloutDecision({ optIn: false, optOut: false, bucket: 0, platform, policy })
          .enabled
      ).toBe(false)
    }
  })

  it("keeps the fork's committed policy files valid", async () => {
    for (const channel of ['next', 'stable']) {
      const text = await readFile(
        join(REPO_ROOT, FORK_BUN_AOT_POLICY_DIR, `${channel}.json`),
        'utf8'
      )
      expect(parseBunAotRolloutPolicy(text).ok).toBe(true)
      const staged = await readFile(
        join(REPO_ROOT, FORK_BUN_AOT_POLICY_DIR, 'staged-helpers', `${channel}.json`),
        'utf8'
      )
      expect(parseBunAotStagedHelperPolicy(staged)).toMatchObject({ policy: { helpers: {} } })
    }
  })
})
