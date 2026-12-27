// BAD-1788: an agentCliUpdate.autoRun another computer asks for (upstream's remote run) installs
// nothing on a host whose agentCliUpdateMode is off; with the host on remind it still installs. The
// real auto updater, its offer and its admission against a made-up native Claude install under a
// temp HOME; only the team policy, the version pin and the updater process are stand-ins.
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { createAgentCliAutoUpdate } from '../../agent-cli-update/agent-cli-auto-update'
import { isAgentCliAutoUpdateEligible } from '../../agent-cli-update/agent-cli-auto-update-admission'

const { run, cli } = vi.hoisted(() => ({
  run: vi.fn(),
  cli: { program: '', realPath: '', env: {} as Record<string, string> }
}))
let root: string

vi.mock('../../orca-profiles/profile-storage-paths', () => ({ getProfileUserDataPath: () => root }))
vi.mock('../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => join(root, 'managed-settings.json')
}))
vi.mock('../../agent-cli-update/agent-cli-update-service', () => ({ runAgentCliUpdate: run }))
// BAD-1817's day wait has its own test; here every release counts as seen a day ago.
vi.mock('./agent-cli-release-wait', () => ({
  forkAgentCliReleaseWaited: async () => true,
  forkAgentCliConsentWaiting: async <T>(consent: T) => consent
}))
vi.mock('../../agent-cli-update/agent-cli-own-install', () => ({
  claudeMacBundleVersion: () => undefined,
  findOwnAgentCli: async () => ({
    ...cli,
    command: 'claude',
    version: { prefixArgs: [], env: {} }
  })
}))
vi.mock('../../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: async () => ({})
}))
vi.mock('../../claude/managed-runtime/claude-managed-runtime', () => ({
  CLAUDE_MANAGED_RUNTIME: {
    pinWithFreshness: () => ({ fresh: true, value: { version: '2.1.8' } })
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

describe.skipIf(process.platform === 'win32')(
  "a remote autoRun honours this host's agentCliUpdateMode off (BAD-1788)",
  () => {
    beforeEach(async () => {
      root = await realpath(await mkdtemp(join(tmpdir(), 'fork-cli-off-')))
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
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    })

    function runner(mode: 'off' | 'remind' | 'auto') {
      const settings = { ...getDefaultSettings(root), agentCliUpdateMode: mode }
      return createAgentCliAutoUpdate(
        { getSettings: () => settings },
        () => false,
        () => {}
      )
    }
    const request = { agent: 'claude', targetVersion: '2.1.8' } as const

    it('installs nothing with the host off, for a remote run and a local one', async () => {
      const off = runner('off')
      expect(await off.autoPlan()).toBeNull()
      expect(await off.autoRun({ ...request, requestId: 'remote-1' })).toMatchObject({
        outcome: 'deferred'
      })
      await off.evaluate()
      expect(run).not.toHaveBeenCalled()
      off.dispose()
    })

    // Upstream v1.4.310: a remote run installs only with the host on auto; remind defers it too.
    it('defers a remote run with the host on remind, and installs with the host on auto', async () => {
      const remind = runner('remind')
      expect(await remind.autoRun({ ...request, requestId: 'remote-2' })).toMatchObject({
        outcome: 'deferred'
      })
      expect(run).not.toHaveBeenCalled()
      remind.dispose()
      const auto = runner('auto')
      expect(await auto.autoRun({ ...request, requestId: 'remote-3' })).toMatchObject({
        outcome: 'succeeded'
      })
      expect(run).toHaveBeenCalledTimes(1)
      auto.dispose()
    })

    it('admission reads off for a remote candidate as for a local one', async () => {
      const candidate = {
        agent: 'claude',
        installedVersion: '2.1.7',
        release: { value: '2.1.8', fresh: true },
        cli,
        userEnv: {}
      } as const
      for (const remote of [true, false]) {
        expect(
          await isAgentCliAutoUpdateEligible({
            ...candidate,
            remote,
            settings: { agentCliUpdateMode: 'off' }
          })
        ).toBe(false)
        expect(
          await isAgentCliAutoUpdateEligible({
            ...candidate,
            remote,
            settings: { agentCliUpdateMode: 'auto' }
          })
        ).toBe(true)
      }
    })
  }
)
