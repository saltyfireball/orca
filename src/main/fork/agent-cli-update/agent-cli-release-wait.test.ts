// BAD-1817: with automatic updates on, a Claude release installs only 24 hours after this host
// first saw it, for this host's own check and for a run another computer asks for. The real auto
// updater, its offer, its admission and the first-seen ledger in a temp profile folder, with a fake
// clock; only the team policy, the version pin and the updater process are stand-ins.
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'

const { run, cli, pin, local } = vi.hoisted(() => ({
  local: { program: '' },
  run: vi.fn(),
  cli: { program: '', realPath: '', env: {} as Record<string, string> },
  pin: { version: '2.1.8' }
}))
let root: string

vi.mock('../../orca-profiles/profile-storage-paths', () => ({ getProfileUserDataPath: () => root }))
vi.mock('../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => join(root, 'managed-settings.json')
}))
vi.mock('../../agent-cli-update/agent-cli-update-service', () => ({ runAgentCliUpdate: run }))
vi.mock('../../agent-cli-update/agent-cli-own-install', () => ({
  claudeMacBundleVersion: () => undefined,
  findOwnAgentCli: async () => ({
    ...cli,
    command: 'claude',
    version: { prefixArgs: [], env: {} }
  })
}))
vi.mock('../../agent-cli-update/agent-cli-local-update', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  localTarget: async () => '2.4.1'
}))
vi.mock('../../agent-cli-update/agent-cli-installed-version', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  localHint: () => ({ program: local.program, version: '2.4.0' })
}))
vi.mock('../../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: async () => ({})
}))
vi.mock('../../claude/managed-runtime/claude-managed-runtime', () => ({
  CLAUDE_MANAGED_RUNTIME: {
    pinWithFreshness: () => ({ fresh: true, value: { version: pin.version } })
  },
  claudePinChannel: () => 'stable',
  claudeManagedExecutable: (folder: string) => `${folder}/claude`,
  claudeUpdateChannel: async () => 'stable'
}))
// Signed in to no Orca Cloud team, as fork builds are: the host's own setting decides.
vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveAgentCliPolicy: () => 'member',
  captureAgentCliPolicy: () => 0,
  onTeamCapabilitiesInvalidated: () => () => {},
  getActivePolicyRefreshState: () => 'idle',
  getActiveTeamCapabilities: () => null,
  isActiveManagedAuthBlocked: () => false
}))

const HOUR = 3_600_000
const T0 = Date.UTC(2026, 11, 14, 9)

async function load() {
  vi.resetModules()
  const { createAgentCliAutoUpdate } = await import('../../agent-cli-update/agent-cli-auto-update')
  const wait = await import('./agent-cli-release-wait')
  const settings = { ...getDefaultSettings(root), agentCliUpdateMode: 'auto' as const }
  const runner = createAgentCliAutoUpdate(
    { getSettings: () => settings },
    () => false,
    () => {}
  )
  return { runner, wait }
}

let requests = 0
const remoteRun = (runner: Awaited<ReturnType<typeof load>>['runner']) =>
  runner.autoRun({ agent: 'claude', targetVersion: pin.version, requestId: `r-${++requests}` })

describe.skipIf(process.platform === 'win32')(
  'automatic agent CLI updates wait a day after this host first saw a release (BAD-1817)',
  () => {
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(T0)
      pin.version = '2.1.8'
      root = await realpath(await mkdtemp(join(tmpdir(), 'fork-cli-wait-')))
      vi.stubEnv('HOME', root)
      vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'main')
      cli.program = join(root, '.local/bin/claude')
      cli.realPath = join(root, '.local/share/claude/versions/2.1.7')
      cli.env = { HOME: root, DISABLE_AUTOUPDATER: '1' }
      await mkdir(dirname(cli.program), { recursive: true })
      await mkdir(dirname(cli.realPath), { recursive: true })
      await mkdir(join(root, '.claude'))
      const magic =
        process.platform === 'darwin' ? [0xcf, 0xfa, 0xed, 0xfe] : [0x7f, 0x45, 0x4c, 0x46]
      await writeFile(cli.realPath, Buffer.from(magic), { mode: 0o755 })
      await symlink(cli.realPath, cli.program)
      run.mockReset()
      run.mockImplementation(async (_agent, _settings, auto) => {
        if (!auto || !(await auto.admit(cli, '2.1.7'))) {
          return { ok: false, output: 'deferred' }
        }
        auto.onStart()
        return { ok: true }
      })
    })
    afterEach(async () => {
      vi.useRealTimers()
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    })

    it('installs a release only 24 hours after first seeing it, also after a restart', async () => {
      let { runner, wait } = await load()
      expect(await runner.autoPlan()).toBeNull()
      expect(await remoteRun(runner)).toMatchObject({ outcome: 'deferred' })
      await runner.evaluate()
      expect(run).not.toHaveBeenCalled()
      const settings = { effective: 'auto' }
      expect(await wait.forkAgentCliConsentWaiting(settings)).toEqual({
        effective: 'auto',
        forkWaiting: { version: '2.1.8', installAt: T0 + 24 * HOUR }
      })
      expect(await wait.forkAgentCliConsentWaiting({ effective: 'remind' })).toEqual({
        effective: 'remind'
      })
      runner.dispose()

      // A restart keeps the first-seen time: the clock does not start again.
      vi.setSystemTime(T0 + 23 * HOUR)
      ;({ runner, wait } = await load())
      expect(await remoteRun(runner)).toMatchObject({ outcome: 'deferred' })
      expect(run).not.toHaveBeenCalled()
      runner.dispose()

      vi.setSystemTime(T0 + 24 * HOUR)
      ;({ runner, wait } = await load())
      expect(await runner.autoPlan()).toEqual({ agent: 'claude', targetVersion: '2.1.8' })
      expect(await remoteRun(runner)).toMatchObject({ outcome: 'succeeded' })
      expect(run).toHaveBeenCalledTimes(1)
      expect(await wait.forkAgentCliConsentWaiting(settings)).toEqual(settings)
      runner.dispose()
    })

    it('never installs a release a newer one replaced within the day', async () => {
      let { runner } = await load()
      await runner.evaluate()
      runner.dispose()
      vi.setSystemTime(T0 + 12 * HOUR)
      pin.version = '2.1.9'
      ;({ runner } = await load())
      await runner.evaluate()
      runner.dispose()

      vi.setSystemTime(T0 + 30 * HOUR)
      ;({ runner } = await load())
      expect(await runner.autoPlan()).toBeNull()
      await runner.evaluate()
      expect(run).not.toHaveBeenCalled()
      runner.dispose()

      vi.setSystemTime(T0 + 36 * HOUR)
      ;({ runner } = await load())
      await runner.evaluate()
      expect(run).toHaveBeenCalledTimes(1)
      expect(run.mock.calls[0][2]).toMatchObject({ targetVersion: '2.1.9' })
      runner.dispose()
    })

    // Upstream v1.4.324 updates a verified local Codex and OpenCode 2 by itself too.
    it('holds an OpenCode 2 release for the same day', async () => {
      cli.program = join(root, '.opencode/bin/opencode2')
      await mkdir(dirname(cli.program), { recursive: true })
      await writeFile(cli.program, 'opencode2')
      local.program = cli.program
      const offer = async () => {
        vi.resetModules()
        const { localOffer } = await import('../../agent-cli-update/agent-cli-auto-update-offer')
        return await localOffer(
          { ...getDefaultSettings(root), agentCliUpdateMode: 'auto' },
          'opencode2'
        )
      }
      expect(await offer()).toBeUndefined()
      vi.setSystemTime(T0 + 23 * HOUR)
      expect(await offer()).toBeUndefined()
      vi.setSystemTime(T0 + 24 * HOUR)
      expect(await offer()).toMatchObject({ targetVersion: '2.4.1' })
    })

    it('starts the wait again when the clock went back past the first-seen time', async () => {
      const { wait } = await load()
      expect(await wait.forkAgentCliReleaseWaited('claude', '2.1.8', '2.1.7', T0)).toBe(false)
      expect(await wait.forkAgentCliReleaseWaited('claude', '2.1.8', '2.1.7', T0 - 48 * HOUR)).toBe(
        false
      )
      expect(await wait.forkAgentCliReleaseWaited('claude', '2.1.8', '2.1.7', T0 - 24 * HOUR)).toBe(
        true
      )
    })
  }
)
