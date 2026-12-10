// BAD-1673: Claude Code 2.1.341 stops a print-mode resume of a session another account started
// unless --allow-account-switch is passed. The native chat's launch options come from the real Claude
// launch resolution with the real CLI flag support (its version probe answers a fixed version, as
// `claude --version` would): an Orca resume passes the flag on 2.1.341 and later, an older claude
// and a fresh start get nothing.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => paths.userData }),
  hasAppEnvironment: () => paths.userData !== ''
}))

import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createClaudeCliFlagSupport } from '../../claude/cli-capabilities/claude-cli-flag-support'
import { claudeStructuredLaunchPart } from '../../claude/structured/launch/claude-structured-launch-resolution'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  CLAUDE_ACCOUNT_DIALOG_ENV,
  forkClaudeAccountSwitchRestartEnv
} from './claude-account-switch-resume'

const SESSION = '55555555-5555-4555-8555-555555555555'
const HANDLE = claudeProviderHandle('provider-session-1', 'leaf-1')
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-account-switch-resume-'))
  for (const folder of ['data', 'repo', 'agent-home']) {
    mkdirSync(join(root, folder))
  }
  writeFileSync(join(root, 'agent-home', '.claude.json'), '{}')
  paths.userData = join(root, 'data')
})

afterEach(() => {
  paths.userData = ''
  rmSync(root, { recursive: true, force: true })
})

function basis(resumes: boolean): StructuredAgentLaunchBasis {
  const env = { PATH: '/usr/bin', HOME: root }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record fields a Claude chat's launch reads.
  const record = {
    sessionId: SESSION,
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: join(root, 'agent-home') },
    providerHandleChain: resumes ? [{ handle: HANDLE }] : [],
    location: {},
    options: {}
  } as never
  return {
    record,
    launchDirectory: async () => join(root, 'repo'),
    baseEnvironment: async () => env,
    launchEnv: () => ({}),
    environment: async () => env,
    visuals: async () => null,
    instructions: async () => null,
    toolServers: async () => SessionMcpTools.none,
    linkedSkills: async () => NO_LINKED_SKILLS,
    ownSkills: async () => [],
    linkedSkillsRefused: () => undefined,
    commandSettings: () => ({}),
    readOnly: null,
    toolFree: false
  }
}

/** The chat's launch options from the real resolution, on a claude of `version`. */
async function launchOptions(version: string, resumes: boolean): Promise<Options> {
  const cliFlags = createClaudeCliFlagSupport({
    probe: async () => version,
    keyOf: async (command, cwd) => `${command}\n${cwd}`,
    budgetMs: 1_000,
    now: () => 0
  })
  const part = claudeStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only the account kind.
    resolveAuthPolicy: () => ({ account: 'system' }) as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stock CLI path, never run.
    resolveCommand: () => ({ command: '/opt/claude/bin/claude', prefixArgs: [] }) as never,
    hasTranscript: async () => resumes,
    cliFlags
  })
  const identity = resumes ? { sessionId: SESSION, providerHandle: HANDLE } : { sessionId: SESSION }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch part reads only these.
  const { launch } = await part(basis(resumes), identity as never)
  return launch.options
}

describe('Claude resumes after an account switch (BAD-1673)', () => {
  it('passes --allow-account-switch on an Orca resume with claude 2.1.341 or newer', async () => {
    for (const version of ['2.1.341', '2.2.0']) {
      const options = await launchOptions(version, true)
      expect(options.resume).toBe('provider-session-1')
      expect(options.extraArgs).toHaveProperty('allow-account-switch', null)
    }
  })

  it('leaves the launch unchanged on an older claude', async () => {
    const options = await launchOptions('2.1.340', true)
    expect(options.resume).toBe('provider-session-1')
    expect(options.extraArgs).not.toHaveProperty('allow-account-switch')
  })

  it('passes nothing on a fresh start, which resumes no session', async () => {
    const options = await launchOptions('2.1.341', false)
    expect(options.resume).toBeUndefined()
    expect(options.extraArgs).not.toHaveProperty('allow-account-switch')
  })

  it('gives a Claude terminal restart the dialog variable and no other agent anything', () => {
    expect(forkClaudeAccountSwitchRestartEnv('claude')).toEqual({
      [CLAUDE_ACCOUNT_DIALOG_ENV]: '1'
    })
    expect(forkClaudeAccountSwitchRestartEnv('codex')).toBeUndefined()
  })
})
