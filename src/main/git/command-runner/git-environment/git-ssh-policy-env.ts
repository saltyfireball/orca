import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import {
  buildGitSshPolicyEnv,
  GIT_SSH_CONFIG_ARGS,
  parseGitSshConfig,
  type GitSshPolicyMode
} from '../../../../shared/git/commands/git-ssh-policy-env'
import { findGitSubcommandIndex } from '../../../../shared/git/commands/git-command-classification'
import { execFileCapture } from '../process-capture/exec-file-capture'
import { resolveGitCommand } from '../host-routing/git-command-resolution'
import { DEFAULT_GIT_MAX_BUFFER, type GitExecOptions } from '../git-exec-options'
import { promptGuardGitEnv } from './git-process-env'
import { acquireGitAdmission } from '../admission/git-subprocess-admission'
import {
  GIT_SSH_SCOPED_CONFIG_ARGS,
  parseScopedGitSshConfig
} from '../../../../shared/fork/git-repo-local-programs'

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
  if (promptEnv.GIT_SSH_COMMAND || promptEnv.GIT_SSH) {
    return { env: promptEnv, mode: 'explicit-env' }
  }

  // A login-shell banner must not become a configured SSH command.
  const subcommandIndex = findGitSubcommandIndex(args)
  // An automatic fetch takes core.sshCommand from system, global or command scope only (BAD-1477).
  const unattended = options.unattendedNetwork === true
  const probeArgs = [
    ...args.slice(0, Math.max(0, subcommandIndex)),
    ...(unattended ? GIT_SSH_SCOPED_CONFIG_ARGS : GIT_SSH_CONFIG_ARGS)
  ]
  const resolved = resolveGitCommand(probeArgs, options, true, true)
  const grant = await acquireGitAdmission({
    args: probeArgs,
    cwd: options.cwd,
    wslDistro: options.wslDistro,
    tier: options.admissionTier,
    signal: options.signal
  })
  let reportTerminated: () => void = () => {}
  const terminated = new Promise<void>((resolve) => {
    reportTerminated = resolve
  })
  let configured = parseGitSshConfig('')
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
      workerLossEndsLifetime: true
    })
    const payload = resolved.captured?.readStdout(String(stdout)) ?? String(stdout)
    configured = unattended ? parseScopedGitSshConfig(payload) : parseGitSshConfig(payload)
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 1) {
      throw error
    }
  } finally {
    void terminated.then(grant.release)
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
  return policy
}
