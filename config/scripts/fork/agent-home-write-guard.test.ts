// BAD-2334: a test that writes to a real agent folder fails. The folders come from Orca's own tables
// where it has one, so a new agent whose folder the guard lacks fails here.
import { randomUUID } from 'node:crypto'
import { rmdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { SKILL_INSTALL_PROVIDERS } from '../../../src/shared/skills/installation/skill-install-providers'
import { collectFootprintCandidates } from '../../../src/main/agent-hooks/installation/local-agent-hook-footprint-candidates'
import { takeRealAgentHomeWriteViolations } from '../test-runtime/environment/vitest-real-agent-home-write-guard'

const home = userInfo().homedir
const hooks = collectFootprintCandidates(home, {}, process.platform)

/** Changes nothing even with no guard: it removes a folder that does not exist. */
function refusal(folder: string): string {
  try {
    rmdirSync(join(folder, `orca-guard-test-${randomUUID()}`, 'none'))
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  } finally {
    takeRealAgentHomeWriteViolations()
  }
  return 'removed'
}

it.each([
  ['hooks', [...hooks.fileProbes, ...hooks.directoryProbes].map(({ path }) => path)],
  [
    'skills',
    SKILL_INSTALL_PROVIDERS.flatMap(({ globalSegments }) =>
      globalSegments ? [join(home, ...globalSegments)] : []
    )
  ],
  [
    'MCP servers, trust, shared skills and deleted sessions',
    [
      '.pi/agent',
      '.omp/agent',
      '.prime/agent',
      '.agents/skills',
      '.kimi-code/workspace-trust',
      '.cline/data',
      '.clawdbot',
      '.openclaw',
      '.rovodev/sessions',
      '.local/share/devin/cli',
      '.local/share/mimocode',
      '.local/share/muse/sessions',
      '.local/share/opencode'
    ].map((folder) => join(home, folder))
  ]
])('refuses a write where Orca keeps %s', (_, folders) => {
  expect(folders.length).toBeGreaterThan(0)
  const open = folders.filter(
    (folder) => !refusal(folder).includes('would write the real agent home')
  )
  expect(open).toEqual([])
})
