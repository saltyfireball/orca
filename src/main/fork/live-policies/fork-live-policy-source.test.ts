// BAD-2079: a packaged fork build asks only the fork's repository for the agent state rules and the
// release asset policies, and with no fork file runs on the copies it ships.
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { FORK_RELEASE_REPO } from '../../../shared/fork/fork-release-repo'

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: (url: string, init?: RequestInit) => fetchMock(url, init) })
}))

import {
  activateAgentStateRules,
  BUNDLED_AGENT_STATE_RULES,
  getActiveAgentStateRules
} from '../../runtime/agent-state-rules/active-agent-state-rules'
import {
  AgentStateRulesLiveUpdater,
  startAgentStateRulesLiveUpdates
} from '../../runtime/agent-state-rules/agent-state-rules-live-update'
import { AGENT_STATE_RULES_ENGINE_VERSION } from '../../runtime/agent-state-rules/agent-state-rules-schema'
import {
  getEmergencyUpdateFloor,
  watchEmergencyUpdateFloor
} from '../../updater/releases/updater-emergency-policy'
import {
  readCachedWslHostsPolicy,
  WslHostsPolicyLiveUpdater
} from '../../wsl/host-lifecycle/wsl-hosts-policy-live-update'

const VERSION = '1.4.321001'
const FORK_FILES = `https://raw.githubusercontent.com/${FORK_RELEASE_REPO}/main/config/fork-live-policies`
const RULES_URL = `${FORK_FILES}/agent-state-rules-engine-${AGENT_STATE_RULES_ENGINE_VERSION}-stable/agent-state-rules.json`
const NEWER = BUNDLED_AGENT_STATE_RULES.version + 1
const RULES = JSON.stringify({
  version: NEWER,
  engineVersion: AGENT_STATE_RULES_ENGINE_VERSION,
  files: []
})
const BLOCK = JSON.stringify({ version: 1, revision: 3, wslHosts: 'block' })

let userData = ''
const quitHandlers: (() => void)[] = []
const unpublished = async (): Promise<Response> => new Response('Not Found', { status: 404 })
const urls = (): string[] => fetchMock.mock.calls.map(([url]) => url)

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'fork-live-policy-'))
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
  // What a fork build cached from upstream before this change.
  await writeFile(join(userData, 'agent-state-rules-stable.json'), RULES)
  await writeFile(join(userData, 'wsl-hosts-policy-stable.json'), BLOCK)
})

afterEach(async () => {
  for (const stop of quitHandlers.splice(0)) {
    stop()
  }
  activateAgentStateRules(BUNDLED_AGENT_STATE_RULES)
  fetchMock.mockReset()
  await rm(userData, { recursive: true, force: true })
})

const startRules = (): void =>
  startAgentStateRulesLiveUpdates(
    { getSettings: () => ({}), onSettingsChanged: () => {} },
    () => {}
  )

const wslUpdater = (): WslHostsPolicyLiveUpdater =>
  new WslHostsPolicyLiveUpdater({
    userDataPath: userData,
    appVersion: VERSION,
    isPackaged: true,
    fetch: (url, init) => fetchMock(url, init),
    onAutoMove: () => {},
    onAutoMoveDownloadFailed: () => {}
  })

describe('live policy files of a packaged fork build (BAD-2079)', () => {
  it('asks only the fork for every file, never upstream', async () => {
    fetchMock.mockImplementation(unpublished)
    startRules()
    const wsl = wslUpdater()
    await wsl.start()
    wsl.stop()
    const watch = watchEmergencyUpdateFloor(() => {})
    watch(true)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    watch(false)
    expect(urls().toSorted()).toEqual([
      RULES_URL,
      `${FORK_FILES}/orca-update-policy/emergency-update-policy.json`,
      `${FORK_FILES}/wsl-hosts-policy-stable/wsl-hosts-policy.json`
    ])
    expect(urls().join(' ').toLowerCase()).not.toContain('stablyai')
    expect(getEmergencyUpdateFloor()).toBeNull()
  })

  it('with no fork file uses the shipped rules and policy, ignoring what upstream left in the cache', async () => {
    fetchMock.mockImplementation(unpublished)
    startRules()
    const wsl = wslUpdater()
    await wsl.start()
    wsl.stop()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(getActiveAgentStateRules()).toBe(BUNDLED_AGENT_STATE_RULES)
    expect(readCachedWslHostsPolicy(userData, VERSION)).toBeNull()
  })

  it("applies and caches the fork's own files when it publishes them", async () => {
    fetchMock.mockImplementation(async (url) => new Response(url === RULES_URL ? RULES : BLOCK))
    startRules()
    await vi.waitFor(() =>
      expect(getActiveAgentStateRules()).toMatchObject({ version: NEWER, source: 'downloaded' })
    )
    const wsl = wslUpdater()
    await wsl.start()
    wsl.stop()
    expect(readCachedWslHostsPolicy(userData, VERSION)).toMatchObject({ wslHosts: 'block' })
    await vi.waitFor(async () =>
      expect(await readdir(userData)).toEqual(
        expect.arrayContaining([
          'fork-agent-state-rules-stable.json',
          'fork-wsl-hosts-policy-stable.json'
        ])
      )
    )
  })

  it('asks nothing with live rules switched off', async () => {
    fetchMock.mockImplementation(unpublished)
    const updater = new AgentStateRulesLiveUpdater({
      userDataPath: userData,
      appVersion: VERSION,
      isPackaged: true,
      fetch: (url, init) => fetchMock(url, init),
      readSettings: () => ({ agentStateRulesLiveUpdates: false }),
      onActivated: () => {}
    })
    await updater.start() // settles after its first request, when it makes one
    updater.stop()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(getActiveAgentStateRules()).toBe(BUNDLED_AGENT_STATE_RULES)
  })
})
