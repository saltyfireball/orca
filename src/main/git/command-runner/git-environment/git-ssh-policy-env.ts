import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import {
  buildGitSshPolicyEnv,
  GIT_SSH_CONFIG_ARGS,
  parseGitSshConfig,
  type GitSshPolicyMode
} from '#shared/git/commands/git-ssh-policy-env'
import { findGitSubcommandIndex } from '#shared/git/commands/git-command-classification'
import { execFileCapture } from '../process-capture/exec-file-capture'
import { resolveGitCommandAsync } from '../host-routing/git-command-resolution'
import { DEFAULT_GIT_MAX_BUFFER, type GitExecOptions } from '../git-exec-options'
import { promptGuardGitEnv } from './git-process-env'
import { acquireGitAdmission } from '../admission/git-subprocess-admission'
import {
  GIT_SSH_SCOPED_CONFIG_ARGS,
  parseScopedGitSshConfig,
  type ScopedUnattendedFetchConfig
} from '../../../../shared/fork/git-repo-local-programs'
import { readValidGitConfigEnvCount } from '../../../../shared/git/commands/git-credential-prompt-env'

const CORE_SSH_COMMAND_PROBE_TIMEOUT_MS = 2500
// Windows process creation (cold WSL, AV hooks) can eat the deadline; a timeout must not drop core.sshCommand.
const WINDOWS_CORE_SSH_COMMAND_PROBE_TIMEOUT_MS = 10_000

export async function buildNetworkSshPolicyEnv(
  options: GitExecOptions,
  args: readonly string[] = []
): Promise<{
  env: NodeJS.ProcessEnv
  mode: GitSshPolicyMode
}> {
  const promptEnv = promptGuardGitEnv(options.env)
  // An automatic fetch takes core.sshCommand from system, global or command scope only (BAD-1477).
  const unattended = options.unattendedNetwork === true
  const explicitSsh = Boolean(promptEnv.GIT_SSH_COMMAND || promptEnv.GIT_SSH)
  if (explicitSsh && !unattended) {
    return { env: promptEnv, mode: 'explicit-env' }
  }

  // A login-shell banner must not become a configured SSH command.
  const subcommandIndex = findGitSubcommandIndex(args)
  const probeArgs = [
    ...args.slice(0, Math.max(0, subcommandIndex)),
    ...(unattended ? GIT_SSH_SCOPED_CONFIG_ARGS : GIT_SSH_CONFIG_ARGS)
  ]
  const resolved = await resolveGitCommandAsync(probeArgs, options, true, true)
  const grant = await acquireGitAdmission({
    args: probeArgs,
    cwd: options.cwd,
    wslDistro: options.wslDistro,
    tier: options.admissionTier,
    signal: options.admissionSignal ?? options.signal
  })
  let reportTerminated: () => void = () => {}
  const terminated = new Promise<void>((resolve) => {
    reportTerminated = resolve
  })
  let configured: { command: string; variant?: string } = parseGitSshConfig('')
  let scoped = parseScopedGitSshConfig('')
  try {
    const { stdout } = await execFileCapture(resolved.binary, resolved.args, {
      cwd: resolved.cwd,
      ownedPosixGroup: process.platform !== 'win32' && !resolved.wsl,
      encoding: 'utf-8',
      maxBuffer: DEFAULT_GIT_MAX_BUFFER,
      timeout: Math.min(
        options.timeout && options.timeout > 0 ? options.timeout : Infinity,
        process.platform === 'win32'
          ? WINDOWS_CORE_SSH_COMMAND_PROBE_TIMEOUT_MS
          : CORE_SSH_COMMAND_PROBE_TIMEOUT_MS
      ),
      env: promptEnv,
      signal: options.signal,
      onChildTerminated: reportTerminated,
      // A read-only probe holds only admission, which a lost worker returns.
      workerLossEndsLifetime: true,
      boundOutputAfterExit: true
    })
    const payload = resolved.captured?.readStdout(String(stdout)) ?? String(stdout)
    if (unattended) {
      scoped = parseScopedGitSshConfig(payload)
      configured = scoped
    } else {
      configured = parseGitSshConfig(payload)
    }
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 1) {
      throw error
    }
  } finally {
    void terminated.then(grant.release)
  }

  if (explicitSsh) {
    return {
      env: withUnattendedFetchConfig(promptEnv, scoped, Boolean(resolved.wsl)),
      mode: 'explicit-env'
    }
  }
  const built = buildGitSshPolicyEnv(promptEnv, configured.command, configured.variant)
  // Git would read a repository's own core.sshCommand when the env names none; name the chosen one.
  const policy =
    unattended && built.mode === 'configured-wrapper-passthrough'
      ? { ...built, env: { ...built.env, GIT_SSH_COMMAND: configured.command } }
      : built
  if (resolved.wsl && policy.env.GIT_SSH_COMMAND && policy.env !== promptEnv) {
    addWslEnvKeys(policy.env, ['GIT_SSH_COMMAND'])
  }
  return unattended
    ? { ...policy, env: withUnattendedFetchConfig(policy.env, scoped, Boolean(resolved.wsl)) }
    : policy
}

// BAD-1586: credential helpers, core.gitProxy, uploadpack and ext:: never come from the checkout;
// BAD-2199: nor does a hook, such as the reference-transaction one each updated ref runs.
function withUnattendedFetchConfig(
  baseEnv: NodeJS.ProcessEnv,
  scoped: ScopedUnattendedFetchConfig,
  wsl: boolean
): NodeJS.ProcessEnv {
  if (scoped.repositoryUploadPacks.length > 0) {
    throw new Error(
      `Automatic fetch skipped: the checkout's own config names ${scoped.repositoryUploadPacks.join(', ')}, a program Orca does not run for a fetch nobody asked for. Fetch by hand, or move the setting to your global config.`
    )
  }
  const count = readValidGitConfigEnvCount(baseEnv)
  if (count === null) {
    throw new Error(
      'Automatic fetch skipped: GIT_CONFIG_COUNT in the environment does not match its GIT_CONFIG_KEY_n and GIT_CONFIG_VALUE_n entries.'
    )
  }
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  const config: [string, string][] = [
    ['protocol.ext.allow', 'never'],
    ['core.hooksPath', '/dev/null'],
    ...scoped.repositoryHooks.map((key): [string, string] => [key, 'false']),
    ...scoped.config
  ]
  config.forEach(([key, value], offset) => {
    env[`GIT_CONFIG_KEY_${count + offset}`] = key
    env[`GIT_CONFIG_VALUE_${count + offset}`] = value
  })
  env.GIT_CONFIG_COUNT = String(count + config.length)
  const keys = Object.keys(env).filter((key) =>
    /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(key)
  )
  if (scoped.clearGitProxy) {
    // Git reads no core.gitProxy at all once GIT_PROXY_COMMAND is set; empty means no proxy.
    env.GIT_PROXY_COMMAND = ''
    keys.push('GIT_PROXY_COMMAND')
  }
  if (wsl) {
    addWslEnvKeys(env, keys)
  }
  return env
}
