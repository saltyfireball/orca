// SLRM-1394: the chat-survive broker process. The app runs it (Electron as Node, detached) in
// place of a provider supervisor:
//
//   app -> broker (this file) -> provider supervisor -> provider
//
// While the app lives, the broker is a transparent pipe: stdin, stdout, stderr, the close request
// (stdin end) and stop signals reach the supervisor as they would directly, and this process exits
// with the supervisor's code or signal, so the app's exit proof is unchanged. When the app dies the
// provider keeps running and its output goes to the broker's rings until a new owner attaches over
// the socket or the orphan timeout stops it. The supervisor treats the broker as its owner, so the
// provider dies with the broker.
//
// BAD-1205: when the app names upstream's native launcher, the broker starts the provider through
// it instead of the supervisor, so a chat costs one Electron runtime instead of two:
//
//   app -> broker (this file) -> orca-provider-exec -> provider
//
// The launcher's watcher stops the provider's tree when the broker dies, as the supervisor did.
//
// Loaded under plain Node: keep this graph free of Electron and of lazy loads, because an update
// can replace the app bundle while a broker still runs.
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname } from 'node:path'
import { getSystemErrorName } from 'node:util'
import { startChatSurviveBroker } from './chat-survive-broker'
import type { ChatSurviveBrokerOptions } from './chat-survive-broker-types'
import { prepareChatSurviveSocketDir } from './chat-survive-launch'
import {
  CHAT_SURVIVE_SPEC_ENV,
  parseChatSurviveBrokerSpec,
  supervisorEnvOwnedBy
} from './chat-survive-broker-spec'
import { startNativeChatSurviveProvider } from './chat-survive-native-provider'
import { supervisedProviderLaunch } from './chat-survive-supervised-launch'
import {
  PROVIDER_SUPERVISOR_MAX_STOP_MS,
  PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL
} from '../../provider-process/provider-process-supervisor'
import { PROVIDER_SPAWN_FAILURE_MARKER } from '../../provider-process/provider-spawn-failure-report'

/** The supervisor's whole stop budget, so the broker never SIGKILLs it while it stops its group. */
const SUPERVISOR_STOP_GRACE_MS = PROVIDER_SUPERVISOR_MAX_STOP_MS + 1_000

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The supervisor's own report of a provider that never started: the app reads it the same way. */
function failProviderExec(command: string, errno: number): never {
  let code = 'UNKNOWN'
  try {
    code = getSystemErrorName(-errno)
  } catch {
    // Not a known errno.
  }
  const report = { thrown: false, code, message: `spawn ${command} ${code}` }
  try {
    process.stderr.write(`${PROVIDER_SPAWN_FAILURE_MARKER}${JSON.stringify(report)}\n`)
  } catch {
    // Nothing to tell.
  }
  process.exit(127)
}

/**
 * The provider started through the native launcher, or null to run the supervisor as before (no
 * launcher named or usable, or a spawn it does not recognise).
 */
async function nativeProviderOptions(
  providerExec: string | undefined,
  supervisorArgs: readonly string[],
  env: NodeJS.ProcessEnv
): Promise<Pick<Extract<ChatSurviveBrokerOptions, { provider: unknown }>, 'provider'> | null> {
  if (!providerExec || !(await executable(providerExec))) {
    return null
  }
  const launch = supervisedProviderLaunch(supervisorArgs, env, providerExec)
  if (!launch) {
    return null
  }
  const started = await startNativeChatSurviveProvider(launch)
  if (started.kind === 'exec-failed') {
    failProviderExec(launch.command, started.errno)
  }
  return started.kind === 'started' ? { provider: started.provider } : null
}

function fail(message: string, code: number): never {
  try {
    process.stderr.write(`[chat-survive-broker] ${message}\n`)
  } catch {
    // Nothing to tell.
  }
  process.exit(code)
}

async function main(): Promise<void> {
  const spec = parseChatSurviveBrokerSpec(process.env[CHAT_SURVIVE_SPEC_ENV])
  if (!spec) {
    fail('missing or unreadable spec', 2)
  }
  // The app can die before this runs; a provider started now would have no owner at all.
  if (process.ppid !== spec.ownerPid) {
    process.exit(1)
  }
  // The app's group guard listens for a supervisor's group report; the broker has none to send.
  if (typeof process.disconnect === 'function' && process.connected) {
    process.disconnect()
  }
  const separator = process.argv.indexOf('--', 2)
  const [command, ...args] = separator === -1 ? [] : process.argv.slice(separator + 1)
  if (!command) {
    fail('no provider command after --', 2)
  }
  const inherited: NodeJS.ProcessEnv = { ...process.env }
  delete inherited[CHAT_SURVIVE_SPEC_ENV]
  const env = supervisorEnvOwnedBy(inherited, process.pid)
  if (!env) {
    // Without a supervisor that answers to the broker, the provider would outlive everything.
    fail('the provider command is not a provider supervisor', 2)
  }
  // The app checked the folder before this spawn; the system may have cleaned it up since.
  if (!(await prepareChatSurviveSocketDir(dirname(spec.socketPath)))) {
    fail('the socket folder is not private', 2)
  }
  const native = await nativeProviderOptions(spec.providerExec, args, inherited)
  const broker = await startChatSurviveBroker({
    ...(native ?? { command, args, env, detached: false }),
    socketPath: spec.socketPath,
    token: spec.token,
    orphanTimeoutMs: spec.orphanTimeoutMs,
    stopGraceMs: SUPERVISOR_STOP_GRACE_MS,
    directOwner: {
      input: process.stdin,
      output: process.stdout,
      errOutput: process.stderr,
      gone: () => process.ppid !== spec.ownerPid
    }
  })
  // A stop from the app (or anyone after it) is a stop of the provider, as with the supervisor.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => void broker.close())
  }
  if (native) {
    // The app's brief stop asks a supervisor to reap now; the launcher's watcher does it here.
    process.on(PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL, () => void broker.reapNow())
  }
  const end = await broker.done
  if (end.reason === 'spawn-failed') {
    fail('could not start the provider supervisor', 127)
  }
  const signal = end.exit?.signal
  if (signal) {
    // Re-raise with the default action; the handlers above would swallow it.
    process.removeAllListeners(signal)
    process.kill(process.pid, signal)
    return
  }
  process.exit(end.exit?.code ?? 1)
}

void main().catch((error: unknown) => fail(String(error), 1))
