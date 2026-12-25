// BAD-2128: a read-only run's Claude options beside the user's own launch arguments and an
// enterprise MCP policy, through the real launch resolution.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as launchFiles from '../mcp-profiles/mcp-launch-files'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { resolveClaudeLaunchPartFixture } from '../../claude/structured/launch/claude-structured-launch-part.test-fixture'
import {
  installForkMcpProfiles,
  uninstallForkMcpProfilesForTests
} from '../mcp-profiles/mcp-profiles-service'

const policy = vi.hoisted(() => ({ present: false }))
vi.mock('../mcp-profiles/mcp-launch-files', async (original) => ({
  ...(await original<typeof launchFiles>()),
  // The real policy files sit in folders only an administrator can write.
  hasManagedMcpPolicy: async () => policy.present
}))

let scratch = ''
beforeEach(async () => {
  policy.present = false
  scratch = mkdtempSync(join(tmpdir(), 'read-only-options-'))
  await installForkMcpProfiles({
    readSettings: () => ({}),
    dataFolder: join(scratch, 'mcp'),
    chatStateFile: null
  })
})
afterEach(() => {
  uninstallForkMcpProfilesForTests()
  rmSync(scratch, { recursive: true, force: true })
})

async function lookOptions(launchArgs: string[] = []) {
  const record = {
    ...agentSessionRecordFixture(),
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: join(scratch, 'home') }
  }
  const { launch } = await resolveClaudeLaunchPartFixture(
    record,
    { cwd: scratch, providerHandle: null, readOnly: 'look-around' },
    { hasTranscript: async () => false, resolveLaunchArgs: () => launchArgs }
  )
  return launch.options
}

it("keeps the user's --settings beside the switch, inline or from a file, hooks still off", async () => {
  const user = { apiKeyHelper: '/opt/key-helper', disableAllHooks: false }
  writeFileSync(join(scratch, 'mine.json'), JSON.stringify(user))
  for (const value of [JSON.stringify(user), 'mine.json']) {
    const { settings } = await lookOptions([`--settings=${value}`])
    expect(settings).toBeTypeOf('string')
    expect(JSON.parse(readFileSync(String(settings), 'utf8'))).toEqual({
      apiKeyHelper: '/opt/key-helper',
      disableAllHooks: true
    })
    if (process.platform !== 'win32') {
      expect(statSync(String(settings)).mode & 0o777).toBe(0o600)
    }
  }
})

it('turns hooks off when the --settings argument cannot be read', async () => {
  expect((await lookOptions(['--settings=missing.json'])).settings).toEqual({
    disableAllHooks: true
  })
})

it('leaves strict MCP out beside an enterprise MCP policy, which Claude Code refuses', async () => {
  expect((await lookOptions()).strictMcpConfig).toBe(true)
  policy.present = true
  expect((await lookOptions()).strictMcpConfig).toBeUndefined()
})
