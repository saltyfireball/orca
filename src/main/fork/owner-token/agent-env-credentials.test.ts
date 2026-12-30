// BAD-2259: with the owner token and Orca's own credentials set where Orca starts, nothing an agent
// runs in or reads the output of finds them: a chat, a terminal, a done check, an automation's
// precheck and a workspace hook. The real runners print what their command got.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runAutomationPrecheck } from '../../automations/dispatch/precheck-runner'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
import { structuredAgentBaseEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { runHook } from '../../workspace-hooks/hooks'
import { localCheckRunner } from '../completion-contract/check-runner'

const HIDDEN = {
  ORCA_OWNER_TOKEN: 'orcaown_dummy',
  ORCA_CLOUD_AUTH_TOKEN: 'cloud-dummy',
  ORCA_GITEA_TOKEN: 'gitea-dummy'
}
// A host signed in by token only, with no saved login: its agents have nothing else to sign in with.
const KEPT = {
  GH_TOKEN: 'gh-dummy',
  CLAUDE_CODE_OAUTH_TOKEN: 'claude-dummy',
  SAMPLE_USER_VARIABLE: 'sample'
}
const NAMES = [...Object.keys(HIDDEN), ...Object.keys(KEPT)]

let dir: string
let command: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-agent-env-'))
  const script = join(dir, 'print-env.cjs')
  writeFileSync(
    script,
    `const seen = {}; for (const name of ${JSON.stringify(NAMES)}) if (name in process.env) seen[name] = process.env[name]; console.log('SEEN' + JSON.stringify(seen))`
  )
  command = `"${process.execPath}" "${script}"`
  for (const [name, value] of Object.entries({ ...HIDDEN, ...KEPT })) {
    vi.stubEnv(name, value)
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const printed = (output: string): unknown => JSON.parse(/SEEN(\{.*\})/u.exec(output)?.[1] ?? 'null')
const named = (env: NodeJS.ProcessEnv): unknown =>
  Object.fromEntries(NAMES.filter((name) => name in env).map((name) => [name, env[name]]))

it('a done check', async () => {
  const run = await localCheckRunner({ cwd: dir, connectionId: null }, command, 30_000)
  expect(printed(run.output), run.output).toEqual(KEPT)
})

it("an automation's precheck, which still gets the variables named for it", async () => {
  const run = await runAutomationPrecheck({
    precheck: { command, timeoutSeconds: 30 },
    target: { type: 'local', cwd: dir },
    env: { SAMPLE_USER_VARIABLE: 'for this precheck' }
  })
  expect(printed(run.stdout), JSON.stringify(run)).toEqual({
    ...KEPT,
    SAMPLE_USER_VARIABLE: 'for this precheck'
  })
})

it('a workspace hook', async () => {
  const run = await runHook(
    'setup',
    dir,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the repo's path and name.
    { id: 'repo-sample', path: dir, displayName: 'Sample', badgeColor: '', addedAt: 0 } as never,
    dir,
    undefined,
    { hooks: { scripts: { setup: command } } }
  )
  expect(printed(run.output), run.output).toEqual(KEPT)
})

it('a chat and a terminal', () => {
  const shellEnv = { ...process.env }
  for (const inheritAll of [true, false]) {
    const chat = structuredAgentBaseEnvironment({ shellEnv, policy: { inheritAll, names: [] } })
    expect(named(chat), `inheritAll ${inheritAll}`).toEqual(KEPT)
  }
  expect(named(buildInheritedLocalPtyEnvironment(undefined))).toEqual(KEPT)
})
