// Fork (BAD-836, BAD-1231): Antigravity handshakes name Orca itself, and nothing under
// src/main/antigravity calls an internal Google API. fork-sync's Fork tests step runs it.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from './acp/antigravity-acp-launch-spec'
import { antigravityHostAccountHome } from './acp/antigravity-host-acp'
import { acpClientInfo } from '../acp/launch/acp-client-info'
import { acpLaunchModelRefusal } from '../acp/launch/acp-launch-model-refusal'
import { createAcpStructuredLaunchResolver } from '../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'

const AGY = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec
const AGY_ORCA_HOME = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.otherSpecs[0]

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('Antigravity handshakes name Orca', () => {
  it.each([
    ['agy', AGY],
    ['agy on Orca home', AGY_ORCA_HOME]
  ])('%s', (_name, spec) => {
    expect(acpClientInfo(spec).name).toBe('orca')
  })
})

describe('agy below 1.5.1 refuses a non-Gemini model before the session opens', () => {
  it.each([
    ['1.5.0', 'claude-sonnet-4-6', true],
    ['1.4.9', 'gpt-oss-120b', true],
    [null, 'claude-sonnet-4-6', true],
    ['1.5.1', 'claude-sonnet-4-6', false],
    ['1.5.0', 'gemini-3.1-pro', false]
  ])('agy %s, %s', (version, model, refused) => {
    const refusal = acpLaunchModelRefusal(AGY, model, version)
    expect(refusal !== null).toBe(refused)
    if (refused) {
      expect(refusal).toContain('Update agy to 1.5.1 or newer')
    }
  })

  async function launchAgyChat(model: string) {
    const home = await mkdtemp(join(tmpdir(), 'agy-model-gate-'))
    folders.push(home)
    const record = agentSessionRecordFixture({
      sessionId: 'chat-1',
      provider: 'antigravity',
      accountHome: antigravityHostAccountHome(home),
      options: { model }
    })
    const resolve = createAcpStructuredLaunchResolver(ANTIGRAVITY_LAUNCH_SPEC, {
      store: { getRecord: () => record, pinLaunchDirectory: async () => record },
      resolveWorkspacePath: async () => home,
      resolveEnvironment: async () => ({ PATH: '/usr/bin', HOME: home }),
      resolveCommand: () => '/opt/agy/bin/agy',
      homePath: home,
      inheritedEnv: {},
      // agy answered --version with nothing Orca could read.
      probeVersion: async () => ({ version: null }),
      savedSession: { hasProviderTurn: async () => false }
    })
    return resolve({
      identity: {
        sessionId: 'chat-1',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'antigravity',
        providerHandle: null
      }
    })
  }

  it('refuses at launch, before any process starts', async () => {
    await expect(launchAgyChat('claude-sonnet-4-6')).rejects.toThrow('Update agy to 1.5.1 or newer')
  })

  it('launches a Gemini model on the same agy', async () => {
    const launched = await launchAgyChat('gemini-3.1-pro')
    expect(launched).toMatchObject({ command: '/opt/agy/bin/agy' })
  })
})

describe('no direct Google internal API calls', () => {
  // Google told other clients that calling its internal APIs can get an account flagged. Orca
  // reads no Antigravity usage since upstream v1.4.280 (#50137 removed the usage reader and its
  // folder) and reaches agy only over ACP. A root that no longer exists fails here, so a move
  // is noticed instead of leaving the guard reading nothing.
  const INTERNAL = /cloudcode-pa|v1internal|daily-cloudcode|autopush-cloudcode|sandbox\.googleapis/
  const roots = ['src/main/antigravity']

  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) {
        return sources(path)
      }
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
    })
  }

  it.each(roots)('%s names no internal Google endpoint outside comments', (root) => {
    const files = sources(join(process.cwd(), root))
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.filter((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && INTERNAL.test(line))
    )
    expect(offenders).toEqual([])
  })
})
