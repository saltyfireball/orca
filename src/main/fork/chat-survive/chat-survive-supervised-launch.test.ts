import { describe, expect, it } from 'vitest'
import { supervisedPosixLaunch } from '../../provider-process/provider-process-supervisor'
import {
  encodeChatSurviveBrokerSpec,
  parseChatSurviveBrokerSpec,
  PROVIDER_SUPERVISOR_SPEC_ENV
} from './chat-survive-broker-spec'
import { isRecord } from './chat-survive-protocol'
import { supervisedProviderLaunch } from './chat-survive-supervised-launch'

const EXEC = '/opt/example/orca-provider-exec'

// Upstream's supervisor spawn for a chat, as the app hands it to a broker.
function supervisor(options: Parameters<typeof supervisedPosixLaunch>[2] = {}) {
  return supervisedPosixLaunch(
    { command: '/usr/local/bin/example-cli', args: ['--flag', 'value'], cwd: '/work/repo' },
    { PATH: '/usr/bin', HOME: '/home/someone', NODE_OPTIONS: '--max-old-space-size=512' },
    { ownerPid: 4242, ...options }
  )
}

function respec(env: NodeJS.ProcessEnv, change: Record<string, unknown>): NodeJS.ProcessEnv {
  const raw = env[PROVIDER_SUPERVISOR_SPEC_ENV] ?? ''
  const spec: unknown = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
  const next = Buffer.from(JSON.stringify({ ...(isRecord(spec) ? spec : {}), ...change })).toString(
    'base64'
  )
  return { ...env, [PROVIDER_SUPERVISOR_SPEC_ENV]: next }
}

describe('chat-survive supervised launch (BAD-1205)', () => {
  it("reads the provider, its cwd, graces and close request from a chat's supervisor spawn", () => {
    const { args, env } = supervisor()
    const launch = supervisedProviderLaunch(args, env, EXEC)
    expect(launch).toMatchObject({
      execPath: EXEC,
      command: '/usr/local/bin/example-cli',
      args: ['--flag', 'value'],
      cwd: '/work/repo',
      stdinEndGraceMs: 1_000,
      sigtermGraceMs: 3_000,
      closeRequest: 'stdin-end-and-sigterm'
    })
    // The provider's env is the supervisor's provider env: no spec, no Electron Node mode, and the
    // Node options the app kept off the supervisor are back.
    expect(launch?.env[PROVIDER_SUPERVISOR_SPEC_ENV]).toBeUndefined()
    expect(launch?.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(launch?.env.NODE_OPTIONS).toBe('--max-old-space-size=512')
    expect(launch?.env.HOME).toBe('/home/someone')
  })

  it('keeps the supervisor for anything else', () => {
    const { args, env } = supervisor()
    expect(supervisedProviderLaunch(['-e', 'x', 'no-separator', 'cli'], env, EXEC)).toBeNull()
    expect(supervisedProviderLaunch(args.slice(0, 3), env, EXEC)).toBeNull()
    expect(supervisedProviderLaunch(args, {}, EXEC)).toBeNull()
    const oneShot = supervisor({ lifetime: 'one-shot' })
    expect(supervisedProviderLaunch(oneShot.args, oneShot.env, EXEC)).toBeNull()
    for (const change of [
      { closeRequest: 'immediate' },
      { stdinEndGraceMs: 5_000 },
      { sigtermGraceMs: -1 },
      { cwd: '' }
    ]) {
      expect(supervisedProviderLaunch(args, respec(env, change), EXEC)).toBeNull()
    }
  })

  it('carries the launcher path in the broker spec only when it is absolute', () => {
    const spec = { v: 1 as const, socketPath: '/tmp/x.sock', token: 'a'.repeat(64), ownerPid: 7 }
    const full = { ...spec, orphanTimeoutMs: 1_000, providerExec: EXEC }
    expect(parseChatSurviveBrokerSpec(encodeChatSurviveBrokerSpec(full))).toEqual(full)
    const relative = { ...full, providerExec: 'orca-provider-exec' }
    expect(parseChatSurviveBrokerSpec(encodeChatSurviveBrokerSpec(relative))).not.toHaveProperty(
      'providerExec'
    )
  })
})
