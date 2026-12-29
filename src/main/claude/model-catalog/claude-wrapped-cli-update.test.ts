// BAD-2062: a Claude Code update behind the launch command shows its new models. The real probe,
// catalog service and store run; the listing seam answers as the CLI file now installed would.
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))

import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createAgentModelCatalogService } from '../../native-chat/agent-model-catalog/agent-model-catalog-service'
import { createClaudeModelCatalogProbe } from './claude-model-catalog-probe'

const MINUTE = 60_000
// The real CLI is far larger than any launch script.
const CLI_PADDING = ' '.repeat(32 * 1024)

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

function cliReply(opus: string): string {
  const frame = (id: string, response: unknown) =>
    JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: id, response }
    })
  return [
    frame('orca-model-discovery', {
      models: [
        { value: 'default', displayName: 'Default (recommended)', resolvedModel: opus },
        { value: 'opus', displayName: 'Opus', resolvedModel: opus },
        { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-haiku-5-5' }
      ]
    }),
    frame('orca-model-settings', { applied: {}, effective: { env: {} } }),
    frame('orca-signin-discovery', { account: { tokenSource: 'claude.ai' } })
  ].join('\n')
}

async function wrappedClaude(wrapperText: string) {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-wrapped-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const bin = join(root, '.local', 'bin')
  const versions = join(root, 'versions')
  await mkdir(bin, { recursive: true })
  await mkdir(versions)
  const installed = join(bin, 'claude')
  /** As Claude Code updates itself: a new version file, then the link swapped to it. */
  const install = async (version: string, opus: string) => {
    await writeFile(join(versions, version), `${opus}${CLI_PADDING}`, { mode: 0o755 })
    await symlink(join(versions, version), `${installed}.new`)
    await rename(`${installed}.new`, installed)
  }
  const wrapper = join(bin, 'claude-wrapper')
  await writeFile(wrapper, wrapperText, { mode: 0o755 })

  let listings = 0
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore({ now: () => Date.now() }),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () =>
      agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, join(root, 'account')),
    recordWorkspacePath: async () => null,
    workspaceMayOverrideDefaultModel: async () => false,
    probes: {
      claude: createClaudeModelCatalogProbe({
        resolveCommand: () => ({ command: wrapper, prefixArgs: [] }),
        resolveInheritedEnv: async () => ({ HOME: root, PATH: bin }),
        resolveAuthPolicy: () => ({ account: 'managed' }),
        runListing: async () => {
          listings += 1
          return cliReply((await readFile(installed, 'utf8')).trim())
        }
      })
    }
  })
  onTestFinished(() => service.stop())
  const read = async () => {
    const result = await service.read({ agent: 'claude', waitForListing: true })
    if (result.origin === 'unknown') {
      throw new Error('no listing')
    }
    return (
      result.models
        // Upstream lists its own built-in Opus beside the CLI's since v1.4.326.
        .filter((model) => model.id.startsWith('claude-opus') && model.isDefault)
        .map(({ id, label, isDefault }) => ({ id, label, isDefault }))
    )
  }
  return {
    install,
    read,
    listings: () => listings
  }
}

const OPUS_5_5 = [{ id: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: true }]
const OPUS_5_6 = [{ id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: true }]

it
  .skipIf(process.platform === 'win32')
  .each([
    'exec "$HOME/.local/bin/claude" "$@"',
    'exec "${HOME}/.local/bin/claude" "$@"',
    'exec ~/.local/bin/claude "$@"'
  ])('lists the updated Claude Code models on the next read behind `%s`', async (line) => {
  const claude = await wrappedClaude(`#!/bin/sh\nunset FIXTURE_ONLY\n${line}\n`)
  await claude.install('2.1.345', 'claude-opus-5-5')
  expect(await claude.read()).toEqual(OPUS_5_5)
  expect(await claude.read()).toEqual(OPUS_5_5)
  // Upstream lists any Claude catalog again after 15 minutes (v1.4.320).
  vi.setSystemTime(Date.now() + 14 * MINUTE)
  expect(await claude.read()).toEqual(OPUS_5_5)
  expect(claude.listings(), 'an unchanged CLI is not listed again').toBe(1)

  await claude.install('2.1.356', 'claude-opus-5-6')
  expect(await claude.read()).toEqual(OPUS_5_6)
  expect(claude.listings()).toBe(2)
})

it.skipIf(process.platform === 'win32')(
  'lists again after 15 minutes behind a launcher that cannot be followed',
  async () => {
    const claude = await wrappedClaude('#!/bin/sh\ncli=$(command -v claude)\n"$cli" "$@"\n')
    await claude.install('2.1.345', 'claude-opus-5-5')
    expect(await claude.read()).toEqual(OPUS_5_5)

    await claude.install('2.1.356', 'claude-opus-5-6')
    vi.setSystemTime(Date.now() + 14 * MINUTE)
    expect(await claude.read()).toEqual(OPUS_5_5)
    vi.setSystemTime(Date.now() + MINUTE)
    expect(await claude.read()).toEqual(OPUS_5_6)
    expect(claude.listings()).toBe(2)
  }
)
