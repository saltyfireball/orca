// Agent slice limits (BAD-684, FORK.md): the daemon's one hook, called once after the terminal
// scopes resolve. Logs `agent-slice` once, whether the limits applied or why they did not.
// BAD-1652: the limits are read and applied off the daemon's main thread; the hook does not wait
// (a slice's limits hold for every scope in it, whenever they land).
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import type { TerminalScopeResolution } from '../../daemon/process-scopes/terminal-scopes'
import {
  applyAgentSliceLimits,
  readAgentSliceFacts,
  requestedAgentSliceLimits
} from './agent-slice-limits'

/**
 * The agents the slice does not hold, said in the one `agent-slice` line (BAD-684): native chat
 * providers are started by the provider supervisor, not the terminal host, so they stay in the
 * server's own scope.
 */
export const AGENT_SLICE_NOT_COVERED = 'native chat providers'

type DaemonLog = (event: string, details?: Record<string, unknown>) => void

async function hasBusSocket(runtimeDir: string): Promise<boolean> {
  try {
    return (await stat(join(runtimeDir, 'bus'))).isSocket()
  } catch {
    return false
  }
}

/** Upstream's userManagerEnv (daemon-cgroup-scope.ts) without its synchronous stat: the per-UID
 *  runtime folder first, then XDG_RUNTIME_DIR, whichever holds the user bus socket. */
export async function agentSliceManagerEnv(
  env: NodeJS.ProcessEnv,
  canonicalRuntimeDir: string | null = typeof process.getuid === 'function'
    ? `/run/user/${process.getuid()}`
    : null
): Promise<NodeJS.ProcessEnv> {
  let runtimeDir: string | null = null
  if (canonicalRuntimeDir && (await hasBusSocket(canonicalRuntimeDir))) {
    runtimeDir = canonicalRuntimeDir
  } else if (env.XDG_RUNTIME_DIR && (await hasBusSocket(env.XDG_RUNTIME_DIR))) {
    runtimeDir = env.XDG_RUNTIME_DIR
  }
  const next: NodeJS.ProcessEnv = runtimeDir ? { ...env, XDG_RUNTIME_DIR: runtimeDir } : { ...env }
  removeChromiumDisabledSessionBus(next)
  return next
}

export async function forkApplyAgentSlice(
  resolved: TerminalScopeResolution,
  log: DaemonLog,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  if (platform !== 'linux') {
    return
  }
  try {
    const request = requestedAgentSliceLimits(env, await readAgentSliceFacts())
    if (!request) {
      return
    }
    if (!('on' in resolved.scopes)) {
      log('agent-slice', {
        applied: [],
        reason: `terminal scopes off: ${resolved.scopes.off}`,
        notCovered: AGENT_SLICE_NOT_COVERED
      })
      return
    }
    const managerEnv = await agentSliceManagerEnv(env)
    const report = await applyAgentSliceLimits({
      slice: resolved.scopes.on.slice,
      sliceCgroupPath: resolved.scopes.on.sliceCgroupPath,
      request,
      run: (args) => runProcess({ program: 'systemctl', args, env: managerEnv, timeoutMs: 1_500 })
    })
    log('agent-slice', {
      slice: resolved.scopes.on.slice,
      ...report,
      notCovered: AGENT_SLICE_NOT_COVERED
    })
  } catch (error) {
    log('agent-slice', { applied: [], reason: String(error), notCovered: AGENT_SLICE_NOT_COVERED })
  }
}
