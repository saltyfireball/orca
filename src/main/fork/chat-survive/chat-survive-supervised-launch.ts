// BAD-1205: the provider launch inside the supervisor spawn the app hands a broker. The app still
// plans a broker around upstream's Node supervisor (chat-survive-launch.ts), so the launch
// fingerprint and every older broker stay as they are; a broker with the native launcher reads
// the provider, its cwd, graces and close request from that spawn and runs the provider itself.
// Anything it does not recognise is null, and the broker runs the supervisor as before.
import { PROVIDER_SUPERVISOR_SPEC_ENV } from './chat-survive-broker-spec'
import type { ChatSurviveNativeLaunch } from './chat-survive-native-provider'
import { isRecord } from './chat-survive-protocol'
import {
  PROVIDER_SIGTERM_GRACE_MS,
  PROVIDER_STDIN_END_GRACE_MS
} from '../../provider-process/provider-process-supervisor'

function graceWithin(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

function readSupervisorSpec(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) {
    return null
  }
  try {
    const spec: unknown = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
    return isRecord(spec) ? spec : null
  } catch {
    return null
  }
}

/**
 * The provider launch for the native launcher, from the supervisor's argv (after its program:
 * `-e <script> -- <provider> ...args`) and the env the broker was given. Only a session provider
 * (a chat) qualifies; a one-shot keeps its supervisor.
 */
export function supervisedProviderLaunch(
  supervisorArgs: readonly string[],
  env: NodeJS.ProcessEnv,
  execPath: string
): ChatSurviveNativeLaunch | null {
  const [flag, , separator, command, ...args] = supervisorArgs
  if (flag !== '-e' || separator !== '--' || !command) {
    return null
  }
  const spec = readSupervisorSpec(env[PROVIDER_SUPERVISOR_SPEC_ENV])
  if (
    !spec ||
    spec.lifetime !== 'session' ||
    (spec.closeRequest !== 'stdin-end' && spec.closeRequest !== 'stdin-end-and-sigterm') ||
    typeof spec.cwd !== 'string' ||
    spec.cwd.length === 0 ||
    // The supervisor's maxima are the native launcher's too (provider-exec.c).
    !graceWithin(spec.stdinEndGraceMs, PROVIDER_STDIN_END_GRACE_MS) ||
    !graceWithin(spec.sigtermGraceMs, PROVIDER_SIGTERM_GRACE_MS)
  ) {
    return null
  }
  // What the supervisor gives its provider: its own env without its spec and Electron's Node
  // mode, plus the Node startup options the app kept off the supervisor.
  const providerEnv: NodeJS.ProcessEnv = { ...env }
  delete providerEnv[PROVIDER_SUPERVISOR_SPEC_ENV]
  delete providerEnv.ELECTRON_RUN_AS_NODE
  if (isRecord(spec.nodeEnv)) {
    for (const [key, value] of Object.entries(spec.nodeEnv)) {
      if (typeof value === 'string') {
        providerEnv[key] = value
      }
    }
  }
  return {
    execPath,
    command,
    args,
    cwd: spec.cwd,
    env: providerEnv,
    stdinEndGraceMs: spec.stdinEndGraceMs,
    sigtermGraceMs: spec.sigtermGraceMs,
    closeRequest: spec.closeRequest
  }
}
