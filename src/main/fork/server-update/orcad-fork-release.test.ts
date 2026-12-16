// BAD-1876: a supervised Linux server (orca serve --supervise from the tarball) runs upstream's
// remote updater. It looks for releases in the fork's repository only, offers only a fork release
// version, names the fork's own update when the fork has no server package, and its install waits
// for chats mid-turn as the desktop's does. The real updater controller, release resolver, restart
// guard hooks and install wait step; the network, the staged build and the busy chats are stand-ins.
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FORK_RELEASES_URL } from '../../../shared/fork/fork-release-repo'
import { orcadPendingActivationPath } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { resolveOrcadReleaseBaseUrl } from '../../orcad/updates/orcad-release-source'
import { createOrcadRemoteUpdaterController } from '../../orcad/updates/orcad-remote-updater'
import type { OrcadRemoteUpdaterSetupOptions } from '../../orcad/updates/orcad-remote-updater-eligibility'
import { TerminalUpdateAdmission } from '../../runtime/terminal/stop/terminal-update-admission'
import { bindOrcadStopTerminalAdmission } from '../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import type { BusyChat } from '../restart-guard/busy-chats'
import {
  resetForkRestartGuardHooksForTests,
  resolveForkRemoteInstallWait,
  setForkRestartGuardHooks
} from '../restart-guard/restart-guard-hooks'
import { createHeadlessInstallWait } from './headless-install-wait'
import { isForkServerReleaseVersion } from './orcad-fork-release'

const SUMS = 'orca-server-sha256sums.txt'
const ASSET = 'orca-server-linux-x64.tar.gz'
const DIGEST = 'a'.repeat(64)
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  resetForkRestartGuardHooksForTests()
  vi.unstubAllGlobals()
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

/** GitHub as the release source answers it: the fork publishes `published`, upstream anything. */
function github(published: { latest: string; withSums: string[] }) {
  const urls: string[] = []
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    urls.push(url)
    if (url === `${FORK_RELEASES_URL}/latest`) {
      return new Response(null, {
        status: 302,
        headers: { location: `${FORK_RELEASES_URL}/tag/${published.latest}` }
      })
    }
    const tag = published.withSums.find((t) => url === `${FORK_RELEASES_URL}/download/${t}/${SUMS}`)
    if (tag) {
      return new Response(`${DIGEST}  ${ASSET}\n`)
    }
    if (url.startsWith('https://github.com/stablyai/orca/releases/')) {
      // Upstream would offer anything; the fork must never ask it.
      return new Response(`${DIGEST}  ${ASSET}\n`)
    }
    return new Response('Not Found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetcher)
  return urls
}

async function server(
  version: string,
  overrides: Partial<OrcadRemoteUpdaterSetupOptions> = {}
): Promise<{
  updater: Awaited<ReturnType<typeof createOrcadRemoteUpdaterController>>
  stops: string[]
  intentPath: string
  state: () => ReturnType<
    Awaited<ReturnType<typeof createOrcadRemoteUpdaterController>>['getSnapshot']
  >
}> {
  const userDataPath = await mkdtemp(join(tmpdir(), 'fork-orcad-release-'))
  cleanups.push(() => rm(userDataPath, { recursive: true, force: true }))
  bindOrcadStopTerminalAdmission(new TerminalUpdateAdmission(async () => []))
  const stops: string[] = []
  const updater = await createOrcadRemoteUpdaterController({
    arch: 'x64',
    userDataPath,
    installRoot: join(userDataPath, 'base', 'orcad'),
    getShutdownTrigger: () => (reason) => stops.push(reason) > 0,
    getAppVersion: () => version,
    stageRelease: async ({ release }) => ({
      fullVersion: '0.1.0+aaaaaaaaaaaa',
      appVersion: release.version,
      buildHash: '0123456789abcdef',
      remoteDir: '/unused',
      daemonProtocol: { protocolVersion: 67, previousProtocolVersions: [66] },
      liveDaemonProtocols: []
    }),
    gcUnpinnedSlots: async () => ({ state: 'collected' }),
    isSlotComplete: async () => true,
    collectTerminalCensus: async () => ({
      liveSessions: 0,
      startedSinceActivation: 0,
      daemonProtocolVersion: null,
      inProcessSessions: 0
    }),
    listDaemonGenerations: async () => [],
    shutdownDelayMs: 0,
    ...overrides
  })
  cleanups.push(() => updater.close())
  return {
    updater,
    stops,
    intentPath: orcadPendingActivationPath(userDataPath),
    state: () => updater.getSnapshot('runtime')
  }
}

async function checked(subject: Awaited<ReturnType<typeof server>>, targetTag: string) {
  subject.updater.check('runtime', { targetTag })
  await vi.waitFor(() => expect(subject.state().status.state).not.toBe('checking'))
  return subject.state().status
}

describe("a supervised server updates from the fork's releases (BAD-1876)", () => {
  it("reads the fork's releases, and no updater source names upstream's repository", async () => {
    expect(resolveOrcadReleaseBaseUrl().baseUrl).toBe(FORK_RELEASES_URL)
    const folder = join(__dirname, '../../orcad/updates')
    for (const name of await readdir(folder)) {
      if (name.endsWith('.ts') && !name.endsWith('.test.ts')) {
        const text = await readFile(join(folder, name), 'utf8')
        expect({
          name,
          upstream: /MAIN_RELEASE_REPO|RC_RELEASE_REPO|stablyai\//.test(text)
        }).toEqual({ name, upstream: false })
      }
    }
  })

  it('finds the newest fork release and its server package there', async () => {
    const urls = github({ latest: 'v1.4.312001', withSums: ['v1.4.312001'] })
    const subject = await server('1.4.311001')
    expect(await checked(subject, 'v1.4.312001')).toEqual({
      state: 'available',
      version: '1.4.312001',
      changelog: null
    })
    expect(urls.length).toBeGreaterThan(0)
    expect(urls.every((url) => url.startsWith(`${FORK_RELEASES_URL}/`))).toBe(true)
  })

  it('never offers an upstream release, whatever its version', async () => {
    const urls = github({ latest: 'v1.5.0', withSums: ['v1.5.0'] })
    const subject = await server('1.4.311001')
    for (const tag of ['v1.5.0', 'v2.0.0', 'v1.4.312000']) {
      const status = await checked(subject, tag)
      expect(status.state).toBe('error')
      expect(status).toMatchObject({ message: expect.stringMatching(/orca servers update/) })
    }
    // One below the running fork version is simply not newer.
    expect((await checked(subject, 'v1.4.312')).state).toBe('not-available')
    // A pinned upstream version is refused before any lookup; none goes to upstream.
    expect(urls.filter((url) => !url.startsWith(`${FORK_RELEASES_URL}/`))).toEqual([])
    expect(() => subject.updater.download('runtime')).toThrow('remote_update_not_available')
  })

  it("says the fork's own update is the way where the fork has no server package", async () => {
    github({ latest: 'v1.4.312001', withSums: [] })
    const subject = await server('1.4.311001')
    expect(await checked(subject, 'v1.4.312001')).toMatchObject({
      state: 'error',
      message:
        'This server updates only from Blackfish releases, and 1.4.312001 has no Blackfish server package. Update it with orca servers update.'
    })
    // Up to date is still up to date.
    expect(await checked(subject, 'v1.4.311001')).toEqual({
      state: 'not-available',
      userInitiated: true
    })
  })

  it('takes the fork version form only', () => {
    for (const ok of ['1.4.311001', '1.4.252999', '2.0.1001']) {
      expect(isForkServerReleaseVersion(ok)).toBe(true)
    }
    for (const no of ['1.4.312', '1.5.0', '1.4.312000', '1.4.311001-dev.3', 'v1.4.311001']) {
      expect(isForkServerReleaseVersion(no)).toBe(false)
    }
  })
})

describe('a supervised server install waits for chats mid-turn (BAD-1876)', () => {
  const chat = (name: string): BusyChat => ({
    sessionId: `s-${name}`,
    name,
    workspace: 'example',
    activity: { kind: 'turn' }
  })

  async function downloaded() {
    let cut: BusyChat[] = [chat('Refactor parser')]
    const wait = createHeadlessInstallWait({
      turns: () => ({ cut, kept: [] }),
      inToolCall: async () => true,
      capMinutes: () => 120,
      waitMinutes: () => 30,
      now: Date.now,
      pollMs: 10,
      record: () => {}
    })
    cleanups.push(wait.stop)
    setForkRestartGuardHooks({
      menuItems: () => [],
      guardRestart: async (_kind, proceed) => proceed(),
      guardUpdateInstall: async (install) => install(),
      guardAutomaticInstall: (install) => install(),
      ...wait,
      onUpdaterStatus: () => {}
    })
    github({ latest: 'v1.4.312001', withSums: ['v1.4.312001'] })
    const subject = await server('1.4.311001')
    await checked(subject, 'v1.4.312001')
    await subject.updater.download('runtime')
    await vi.waitFor(() => expect(subject.state().status.state).toBe('downloaded'))
    return {
      subject,
      idle: () => {
        cut = []
      }
    }
  }

  it('holds the install while a chat is mid-turn, then installs once none is', async () => {
    const { subject, idle } = await downloaded()
    const reply = await subject.updater.install('runtime', { expectedVersion: '1.4.312001' })
    expect(reply).toEqual({
      accepted: true,
      fromVersion: '1.4.311001',
      targetVersion: '1.4.312001',
      runtimeId: 'runtime',
      waiting: { chats: 1, terminals: 0, names: ['Refactor parser'] }
    })
    expect(subject.state().installWaiting).toEqual(reply.waiting)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(existsSync(subject.intentPath)).toBe(false)
    expect(subject.stops).toEqual([])

    idle()
    await vi.waitFor(() => expect(subject.stops).toEqual(['remote update']))
    expect(JSON.parse(await readFile(subject.intentPath, 'utf8'))).toMatchObject({
      candidateAppVersion: '1.4.312001',
      fromVersion: '1.4.311001'
    })
    expect(subject.state().installWaiting).toBeNull()
  })

  it('ends the wait on Stop Waiting, and installs at once on Restart Now', async () => {
    const { subject } = await downloaded()
    await subject.updater.install('runtime', { expectedVersion: '1.4.312001' })
    expect(resolveForkRemoteInstallWait('stop')).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(subject.stops).toEqual([])
    expect(subject.state().installWaiting).toBeNull()

    await subject.updater.install('runtime', { expectedVersion: '1.4.312001' })
    expect(resolveForkRemoteInstallWait('now')).toBe(true)
    await vi.waitFor(() => expect(subject.stops).toEqual(['remote update']))
  })
})

describe("orcad's own hooks (BAD-1876)", () => {
  it('installForkHeadlessInstallWait answers the remote-install hook, installing at once when no chat runs', async () => {
    const { installForkHeadlessInstallWait } = await import('./headless-install-wait-live')
    const { forkRemoteInstallWaiting, guardForkRemoteInstall } =
      await import('../restart-guard/restart-guard-hooks')
    expect(forkRemoteInstallWaiting()).toBeUndefined()
    const stop = installForkHeadlessInstallWait(() => ({}))
    cleanups.push(stop)
    expect(forkRemoteInstallWaiting()).toBeNull()
    const install = vi.fn()
    expect(guardForkRemoteInstall(install)).toBeNull()
    expect(install).toHaveBeenCalledTimes(1)
  })
})
