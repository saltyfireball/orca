// BAD-964: the Claude model list is the account's own. The real catalog probe lists each account
// from its own folder, and the real picker rows show every model that account's CLI answered,
// beyond Orca's built-in list; an id it lacks can still be typed. Only the CLI's reply is stubbed.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))

import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentPickerModels } from '../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import { typedModelId } from '../../../shared/native-chat/input/session-options/native-chat-typed-model-id'
import { createClaudeModelCatalogProbe } from './claude-model-catalog-probe'

const roots: string[] = []

const BASE_ROWS = [
  { value: 'default', displayName: 'Default', resolvedModel: 'claude-opus-5-5' },
  { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' },
  { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-sonnet-5-5' }
]
// Made-up models only the extra account's CLI lists (its picker's More models).
const EXTRA_ROWS = [
  { value: 'claude-nimbus-9-2', displayName: 'Nimbus 9.2', resolvedModel: 'claude-nimbus-9-2' },
  { value: 'claude-nimbus-9-1', displayName: 'Nimbus 9.1', resolvedModel: 'claude-nimbus-9-1' }
]

function cliReply(models: unknown[]): string {
  const frame = (id: string, response: unknown) =>
    JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: id, response }
    })
  return [
    frame('orca-model-discovery', { models }),
    frame('orca-model-settings', { applied: {}, effective: { env: {} } }),
    frame('orca-signin-discovery', { account: { tokenSource: 'claude.ai' } })
  ].join('\n')
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Claude model list per account', () => {
  it('lists each account from its own folder and the picker shows its extra models', async () => {
    const root = mkdtempSync(join(tmpdir(), 'claude-account-models-'))
    roots.push(root)
    const plainHome = join(root, 'plain')
    const extraHome = join(root, 'extra')
    const probe = createClaudeModelCatalogProbe({
      resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
      resolveInheritedEnv: async () => ({ PATH: process.env.PATH ?? '' }),
      resolveAuthPolicy: () => ({ account: 'managed' }),
      runListing: async (_launch, options) =>
        cliReply(
          options.inheritedEnv?.CLAUDE_CONFIG_DIR === extraHome
            ? [...BASE_ROWS, ...EXTRA_ROWS]
            : BASE_ROWS
        )
    })
    const list = async (home: string) => {
      const listing = await probe(
        agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, home),
        { cwd: root }
      )
      return agentPickerModels(
        { agent: 'claude', catalog: { origin: 'probe', fetchedAt: 1, models: listing.models } },
        'chat'
      )
    }

    const plain = await list(plainHome)
    const extra = await list(extraHome)
    const shown = (rows: typeof extra) =>
      rows.filter((row) => !row.hidden && !row.isLegacy).map((row) => row.id)

    expect(shown(plain)).not.toContain('claude-nimbus-9-2')
    expect(shown(extra)).toEqual(expect.arrayContaining(['claude-opus-5-5', 'claude-nimbus-9-2']))
    // Since v1.4.322 an older release of a family is offered under More models.
    expect(extra.find((row) => row.id === 'claude-nimbus-9-1')).toMatchObject({
      isLegacy: true,
      label: 'Nimbus 9.1'
    })
    expect(extra.find((row) => row.id === 'claude-nimbus-9-2')?.label).toBe('Nimbus 9.2')

    // The picker's search offers a typed id only when no listed row matches it.
    const rows = extra.map((row) => [row.id, row.label])
    expect(typedModelId('nimbus 9.1', rows)).toBeNull()
    expect(typedModelId('claude-zephyr-3-0', rows)).toBe('claude-zephyr-3-0')
    expect(typedModelId('two words', rows)).toBeNull()
  })
})
