// SLRM-1394 (split out in BAD-1205): a broker's provider spawned as a plain child, the way the
// broker always started it: upstream's Node supervisor under the broker entry, or any command in
// tests. The native launcher's provider is chat-survive-native-provider.ts.
import { spawnProcess } from '@orca/process-host'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  signalTarget,
  type ChatSurvivePlainProviderOptions,
  type ChatSurviveProvider
} from './chat-survive-broker-types'

/** Spawns the provider; null when it did not start. */
export async function spawnPlainChatSurviveProvider(
  options: ChatSurvivePlainProviderOptions
): Promise<ChatSurviveProvider | null> {
  const group = options.detached ?? true
  const child: ChildProcessWithoutNullStreams = spawnProcess({
    program: options.command,
    args: options.args,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: options.env ?? process.env,
    stdio: 'pipe',
    detached: group
  })
  const spawned = await new Promise<boolean>((resolve) => {
    child.once('spawn', () => resolve(true))
    child.once('error', () => resolve(false))
  })
  if (!spawned || child.pid === undefined) {
    return null
  }
  const pid = child.pid
  return {
    pid,
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    onExit: (listener) => child.once('exit', (code, signal) => listener({ code, signal })),
    onClose: (listener) => child.once('close', () => listener()),
    stop: () => signalTarget(pid, 'SIGTERM', group),
    kill: () => signalTarget(pid, 'SIGKILL', group),
    reapAfterExit: () => {
      if (group) {
        // The provider's helpers die with it.
        signalTarget(pid, 'SIGKILL', true)
      }
    }
  }
}
