// BAD-1192: a login shell whose profile exports a subscription token, through the real launch
// path (login-shell capture -> chat base env -> claudeStructuredLaunchPart, the launch live chats use,
// with the real account router -> child env) into a stub claude that records the env it got. Made-up values only. Each test fails without the fix.
// BAD-1202: the token is dropped only where System default has a login of its own; a host whose
// System default folder has none signs in with it, as a plain claude there does.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))
// The login check reads a temp folder's credentials file, never this machine's Keychain.
vi.mock('../../claude-accounts/runtime-auth/keychain', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readActiveClaudeKeychainCredentialsStrict: async () => null
}))

import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getPosixClaudeShellFunction } from '../../../shared/shell/launch/agents/claude-shell-function'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../../claude-accounts/profiles/routing/claude-profile-router'
import { buildClaudeChildProcessEnv } from '../../claude/child-process/claude-child-process-environment'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeStructuredLaunchPart } from '../../claude/structured/launch/claude-structured-launch-resolution'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import { retireOutgrownStructuredAgentSessionChild } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-outgrown-child'
import { POSIX_PROVIDER_SUPERVISOR_SCRIPT } from '../../provider-process/provider-process-supervisor'
import { structuredAgentBaseEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { captureLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { ClaudeAccountMoveService } from '../claude-account-move/claude-account-move-service'
import { forkPinTerminalClaudeAccount } from '../claude-account-move/claude-terminal-account-pin'
import { chatSurviveLaunchPrint } from '../chat-survive/chat-survive-launch-hash'
import { registerChatSurviveBroker } from '../chat-survive/chat-survive-registry'
import { forkClaudeShellAuth, forkClaudeStrayAuth } from './claude-stray-auth'
import { claudeInitializationAuthError } from '../../claude/structured/startup/claude-structured-init-proof'
import { formatWhich } from '../../../cli/fork/account-move-handlers'
import { prepareLocalCommitMessageAgentEnv } from '../../text-generation/execution/commit-message-agent-environment'

const SHELL_TOKEN = 'shell-profile-token-000000'
const ACCOUNT_TOKEN = 'account-token-111111'
const AUTH = /^(?:ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)=/
const roots: string[] = []

/** A test stand-in that carries only the fields the code under test reads. */
function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stand-ins only; each carries every field its caller reads.
  return value as T
}

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-launch-auth-'))
  roots.push(dir)
  return dir
}

function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

/** A home whose bash profile exports the token, as a user's dotfiles do in every shell. */
function profileHome(root: string): string {
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  const rc = `export CLAUDE_CODE_OAUTH_TOKEN='${SHELL_TOKEN}'\nexport FAKE_PROFILE_RAN=1\n`
  writeFileSync(join(home, '.bash_profile'), rc)
  writeFileSync(join(home, '.bashrc'), rc)
  return home
}

/** System default's folder in `root` signs in on its own, as after `claude /login` there. */
function systemLogin(root: string): void {
  const dir = join(root, 'home', '.claude')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: { accessToken: 'login-access-222', refreshToken: 'login-r-333' }
    })
  )
}

/** A claude that writes its env, one variable a line, to `out`. */
function stubClaude(root: string): { bin: string; out: string } {
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const out = join(root, 'claude-env.txt')
  script(join(bin, 'claude'), `env >> '${out}'\necho --- >> '${out}'`)
  return { bin, out }
}

function account(id: string, command?: string): ClaudeManagedAccount {
  return {
    id,
    email: `Account ${id}`,
    managedAuthPath: '/unused',
    managedAuthRuntime: 'host',
    authMethod: 'unknown',
    ...(command ? { tokenAuth: { kind: 'oauth-token' as const, command } } : {}),
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

function routerFor(root: string, accounts: ClaudeManagedAccount[], selected: string | null) {
  const settings = stub<ClaudeProfileRouterSettings>({
    claudeManagedAccounts: accounts,
    activeClaudeManagedAccountId: selected,
    activeClaudeManagedAccountIdsByRuntime: { host: selected, wsl: {} },
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  })
  return new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env: { PATH: process.env.PATH ?? '' },
    runSetup: async ({ profile }) => {
      mkdirSync(profile.home, { recursive: true })
      writeFileSync(join(profile.home, '..', 'profile.json'), '{}')
      return stub<never>({ outcome: 'prepared', surfaces: {}, warnings: [] })
    }
  })
}

/** Each stub claude run's auth lines. */
function authRuns(out: string): string[][] {
  return readFileSync(out, 'utf8')
    .split('---\n')
    .filter((run) => run.trim())
    .map((run) => run.split('\n').filter((line) => AUTH.test(line)))
}

/** A chat launch on `router`'s selection from a login shell's env, run in the stub claude. */
async function launchChat(
  root: string,
  router: ClaudeProfileRouter,
  sessionId: string,
  /** More the shell exports, and the Claude env set in Orca's own settings. */
  chat: { shell?: Record<string, string>; settings?: Record<string, string> } = {}
) {
  const home = profileHome(root)
  const claude = stubClaude(root)
  const shellEnv = await captureLoginShellEnvironment({
    shellOverride: '/bin/bash',
    env: { HOME: home, PATH: `${claude.bin}:/usr/bin:/bin` },
    timeoutMs: 20_000
  })
  expect(shellEnv.status).toBe('captured')
  expect(shellEnv.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(SHELL_TOKEN)
  const command = join(claude.bin, 'claude')
  const base = structuredAgentBaseEnvironment({
    shellEnv: { ...shellEnv.env, ...chat.shell },
    policy: { inheritAll: true, names: [] }
  })
  const systemHome = join(root, 'home', '.claude')
  const record = agentSessionRecordFixture({
    sessionId,
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: systemHome }
  })
  // BAD-2182: the whole launch a live chat runs, so a step that stops dropping the auth fails here.
  installClaudeProfileRouter(router)
  const { env } = await claudeStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    resolveCommand: () => ({ command, prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account: 'system', env: {} }),
    hasTranscript: async () => false
  })(
    {
      record,
      launchDirectory: async () => root,
      baseEnvironment: async () => base,
      launchEnv: () => chat.settings ?? {},
      environment: async () => base,
      visuals: async () => null,
      instructions: async () => null,
      toolServers: async () => SessionMcpTools.none,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {},
      commandSettings: () => ({}),
      readOnly: null,
      toolFree: false
    },
    stub({ sessionId, workspaceId: 'workspace-1', hostId: 'local', agent: 'claude' })
  ).finally(() => installClaudeProfileRouter(undefined))
  const childEnv = buildClaudeChildProcessEnv(env, { inheritedEnv: {} })
  expect(childEnv.FAKE_PROFILE_RAN).toBe('1')
  spawnSync(command, [], { env: childEnv })
  return { out: claude.out, env }
}

describe.skipIf(process.platform === 'win32')('Claude launches and the shell profile token', () => {
  afterEach(() => {
    for (const dir of roots.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a System default chat on a host with its own login starts with no auth from the shell', async () => {
    const root = tmp()
    systemLogin(root)
    const { out } = await launchChat(root, routerFor(root, [], null), 'chat-system')
    expect(authRuns(out)).toEqual([[]])
    expect(forkClaudeShellAuth('chat-system')).toEqual([])
  })

  it('a System default chat on a host with no login of its own runs on the shell token, not refused', async () => {
    const root = tmp()
    const sessionId = 'chat-shell-token'
    const router = routerFor(root, [], null)
    const { out } = await launchChat(root, router, sessionId)
    expect(authRuns(out)).toEqual([[`CLAUDE_CODE_OAUTH_TOKEN=${SHELL_TOKEN}`]])
    // Claude reports that token as its source at initialize, so the sign-in check passes.
    expect(
      claudeInitializationAuthError(
        { account: { tokenSource: 'CLAUDE_CODE_OAUTH_TOKEN' } },
        'system'
      )
    ).toBeNull()
    // Not a mismatch: nothing is stray, and `which` names System default on the shell token.
    expect(forkClaudeStrayAuth(sessionId)).toEqual([])
    expect(forkClaudeShellAuth(sessionId)).toEqual(['CLAUDE_CODE_OAUTH_TOKEN'])
    const record = agentSessionRecordFixture({ sessionId, provider: 'claude' })
    const service = new ClaudeAccountMoveService({
      hostName: 'host',
      records: () => [record],
      record: () => record,
      inView: () => true,
      summary: () => undefined,
      runningHome: () => '/system-home',
      launchHome: () => ({ home: '/system-home', accountId: null }),
      accountLabel: () => undefined,
      route: (pin) => (pin === null ? { kind: 'system' } : null),
      systemHome: () => '/system-home',
      selectedAccountId: () => null,
      sharesHistory: async () => true,
      prepareAccount: async () => {},
      pins: { get: () => undefined, set: async () => {} },
      stopTurn: async () => true,
      strayAuth: forkClaudeStrayAuth,
      shellAuth: forkClaudeShellAuth
    })
    const which = service.which({ sessionId })
    expect(which.sessions[0]?.strayAuth).toBeUndefined()
    expect(formatWhich(which)).toContain('System default (shell token)')
    // A commit message run on that host keeps it too; with a login of its own it goes.
    const commit = async () =>
      prepareLocalCommitMessageAgentEnv(
        'claude',
        {
          resolveBaseEnvironment: async () => ({ CLAUDE_CODE_OAUTH_TOKEN: SHELL_TOKEN }),
          prepareForClaudeLaunch: () => router.prepareLaunch()
        },
        { runtime: 'host' }
      )
    expect(await commit()).toMatchObject({ env: { CLAUDE_CODE_OAUTH_TOKEN: SHELL_TOKEN } })
    systemLogin(root)
    const withLogin = await commit()
    expect(withLogin.ok && withLogin.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })

  it('a browser account chat drops the shell token even when System default has no login', async () => {
    const root = tmp()
    const router = routerFor(root, [account('b1')], 'b1')
    const { out } = await launchChat(root, router, 'chat-browser')
    expect(authRuns(out)).toEqual([[]])
  })

  const EXPORTED = {
    ANTHROPIC_API_KEY: 'shell-key-444444',
    ANTHROPIC_AUTH_TOKEN: 'shell-bearer-555555'
  }

  it('every auth variable the shell exports goes, on System default with a login and on a browser account', async () => {
    const root = tmp()
    systemLogin(root)
    await launchChat(root, routerFor(root, [], null), 'chat-all-system', { shell: EXPORTED })
    const { out } = await launchChat(
      root,
      routerFor(root, [account('b1')], 'b1'),
      'chat-all-browser',
      { shell: EXPORTED }
    )
    expect(authRuns(out)).toEqual([[], []])
  })

  it('a value from Orca settings stays, and a gateway keeps the key the shell exports for it', async () => {
    const root = tmp()
    systemLogin(root)
    const router = routerFor(root, [], null)
    await launchChat(root, router, 'chat-settings', {
      shell: EXPORTED,
      settings: { ANTHROPIC_API_KEY: 'settings-key-666666' }
    })
    const { out } = await launchChat(root, router, 'chat-gateway', {
      shell: { ...EXPORTED, ANTHROPIC_BASE_URL: 'https://gateway.example.test' }
    })
    const [settings, gateway] = authRuns(out)
    expect(settings).toEqual(['ANTHROPIC_API_KEY=settings-key-666666'])
    expect(gateway).toEqual(
      expect.arrayContaining(Object.entries(EXPORTED).map(([key, value]) => `${key}=${value}`))
    )
  })

  // How a headless server runs: no login anywhere, a token account chosen in Orca.
  it('a token account chat on a host with no login starts with only its own value', async () => {
    const root = tmp()
    const command = `sh '${script(join(root, 'token.sh'), `printf '%s\\n' '${ACCOUNT_TOKEN}'`)}'`
    const router = routerFor(root, [account('t1', command)], 't1')
    const { out } = await launchChat(root, router, 'chat-token', { shell: EXPORTED })
    expect(authRuns(out)).toEqual([[`CLAUDE_CODE_OAUTH_TOKEN=${ACCOUNT_TOKEN}`]])
  })

  it('a pane Orca starts drops the profile token once; a later typed claude keeps the shell', async () => {
    const root = tmp()
    const home = profileHome(root)
    systemLogin(root)
    const claude = stubClaude(root)
    const pointer = join(root, 'pointer')
    writeFileSync(pointer, '')
    const router = routerFor(root, [], null)
    const pane = await forkPinTerminalClaudeAccount(
      { HOME: home, PATH: `${claude.bin}:/usr/bin:/bin`, ORCA_CLAUDE_PROFILE_POINTER: pointer },
      { runtime: 'host' },
      await router.prepareLaunch(),
      router
    )
    const functions = join(root, 'functions.sh')
    writeFileSync(functions, getPosixClaudeShellFunction())
    // The profile runs first (as a shell's startup files do), then Orca's function, then the launch.
    spawnSync(
      '/bin/bash',
      [
        '-c',
        `. "$HOME/.bashrc"; . '${functions}'; claude; export CLAUDE_CODE_OAUTH_TOKEN=typed-by-user; claude`
      ],
      { env: { ...pane.env, ...pane.auth?.envPatch } }
    )
    expect(authRuns(claude.out)).toEqual([[], ['CLAUDE_CODE_OAUTH_TOKEN=typed-by-user']])
  })

  it('a token account pane runs its own value over the profile export', async () => {
    const root = tmp()
    const home = profileHome(root)
    const claude = stubClaude(root)
    const command = `sh '${script(join(root, 'token.sh'), `printf '%s\\n' '${ACCOUNT_TOKEN}'`)}'`
    const router = routerFor(root, [account('t1', command)], 't1')
    const auth = await router.prepareLaunch()
    const pane = await forkPinTerminalClaudeAccount(
      { HOME: home, PATH: `${claude.bin}:/usr/bin:/bin` },
      { runtime: 'host' },
      auth,
      router
    )
    const functions = join(root, 'functions.sh')
    writeFileSync(functions, getPosixClaudeShellFunction())
    spawnSync('/bin/bash', ['-c', `. "$HOME/.bashrc"; . '${functions}'; claude`], {
      env: { ...pane.env, ...auth.envPatch }
    })
    expect(authRuns(claude.out)).toEqual([[`CLAUDE_CODE_OAUTH_TOKEN=${ACCOUNT_TOKEN}`]])
  })

  it('a provider still running on the shell token shows it, relaunches at its next message and on a move to its own account', async () => {
    const root = tmp()
    const sessionId = 'chat-survivor'
    systemLogin(root)
    // This build's launch of the chat (System default with its own login, so no auth) ...
    const { env } = await launchChat(root, routerFor(root, [], null), sessionId)
    // ... while the provider an earlier build started, with the token, survived and was adopted.
    const spec = {
      program: process.execPath,
      args: ['-e', POSIX_PROVIDER_SUPERVISOR_SCRIPT, '--', '/stub/claude', '--resume', 'x']
    }
    const old = chatSurviveLaunchPrint(
      spec,
      { ...env, CLAUDE_CODE_OAUTH_TOKEN: SHELL_TOKEN },
      () => null
    )
    const fresh = chatSurviveLaunchPrint(spec, env, () => null)
    expect(old && fresh).toBeTruthy()
    const child: never = stub({ stdin: {}, stdout: null, stderr: null, once: () => child })
    registerChatSurviveBroker({
      child,
      record: { v: 1, sessionId, brokerPid: 1, socketPath: '/x', token: 't', launch: old! },
      recordPath: join(root, 'record'),
      adopted: {
        tracker: stub({ stdout: () => {}, stderr: () => {}, stdin: () => {} }),
        fenceFloor: 0
      }
    })
    expect(forkClaudeStrayAuth(sessionId)).toEqual(['CLAUDE_CODE_OAUTH_TOKEN'])

    // The next message retires it, so the chat starts again with the clean env.
    const stopAgent = vi.fn(async () => {})
    const runningChild = { phase: 'ready', fence: 1, generation: 'g' }
    await retireOutgrownStructuredAgentSessionChild(
      sessionId,
      stub({
        child: runningChild,
        operationalRevision: 0,
        journal: {
          cursor: () => ({ epoch: 'e', sequence: 0 }),
          physicalCursor: () => ({ epoch: 'e', sequence: 0 }),
          reads: {
            outgrownChild: async () => ({ signedOut: false, nextMessage: null })
          }
        }
      }),
      {
        work: {
          currentWork: async () => null,
          childWorkOpen: () => false,
          hasOpenDispatch: () => false,
          providerHoldsDispatch: () => false,
          childWork: () => []
        },
        launchedOnStrayAuth: () => forkClaudeStrayAuth(sessionId).length > 0,
        stopAgent,
        logger: stub({ warn: () => {} })
      }
    )
    expect(stopAgent).toHaveBeenCalledWith(sessionId, expect.any(Function), undefined)

    // `account move system` names it, and moves it rather than calling it unchanged.
    const record = agentSessionRecordFixture({ sessionId, provider: 'claude' })
    const service = new ClaudeAccountMoveService({
      hostName: 'host',
      records: () => [record],
      record: () => record,
      inView: () => true,
      summary: () => undefined,
      runningHome: () => '/system-home',
      launchHome: () => ({ home: '/system-home', accountId: null }),
      accountLabel: () => undefined,
      route: (pin) => (pin === null ? { kind: 'system' } : null),
      systemHome: () => '/system-home',
      selectedAccountId: () => null,
      sharesHistory: async () => true,
      prepareAccount: async () => {},
      pins: { get: () => undefined, set: async () => {} },
      stopTurn: async () => true,
      strayAuth: forkClaudeStrayAuth
    })
    expect(service.which({ sessionId }).sessions[0]?.strayAuth).toEqual(['CLAUDE_CODE_OAUTH_TOKEN'])
    const moved = await service.move({ accountId: null, sessionId, now: true })
    expect(moved.results[0]).toMatchObject({ status: 'moved', relaunch: true })

    // Once it runs with this build's env, nothing is stray, so it is not relaunched again.
    registerChatSurviveBroker({
      child,
      record: { v: 1, sessionId, brokerPid: 2, socketPath: '/y', token: 't', launch: fresh! },
      recordPath: join(root, 'record2'),
      adopted: {
        tracker: stub({ stdout: () => {}, stderr: () => {}, stdin: () => {} }),
        fenceFloor: 0
      }
    })
    expect(forkClaudeStrayAuth(sessionId)).toEqual([])
  })
})
