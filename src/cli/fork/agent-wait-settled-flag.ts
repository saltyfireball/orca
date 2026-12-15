// Fork (BAD-1828, FORK.md "orca agent wait --until settled"): the flag, its host check, its output.
import type { CommandSpec } from '../discovery/command-spec'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  FORK_AGENT_WAIT_SETTLED_RUNTIME_CAPABILITY,
  FORK_AGENT_WAIT_UNTIL_SETTLED,
  forkAgentWaitSettledExitCode,
  formatForkAgentWaitSettled,
  type ForkAgentWaitSettledResult
} from '../../shared/fork/agent-wait-settled'

const FLAG = 'until'
const NOTE =
  "--until settled waits past the message's own turn: it returns settled only when that turn ended, the chat has no running or queued turn and no background task, every worker it started (here or on a paired server) has ended or reported, and no mail is waiting to wake it. It returns needs_answer (exit 3) with the id of a question or permission request the chat waits on, worker_lost naming a worker that ended without a report once everything else finished, and on --timeout timed_out (exit 2) with what is still running."

/** The param for `--until settled`, after checking the host answers it (an older host would
 *  drop it and answer the plain wait, which a script would read as settled). */
export async function forkAgentWaitUntilParam(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<{ until?: typeof FORK_AGENT_WAIT_UNTIL_SETTLED }> {
  if (!flags.has(FLAG)) {
    return {}
  }
  if (flags.get(FLAG) !== FORK_AGENT_WAIT_UNTIL_SETTLED) {
    throw new RuntimeClientError('invalid_argument', `--${FLAG} takes settled.`)
  }
  const status = await client.call<RuntimeStatus>('status.get')
  if (!(status.result.capabilities ?? []).includes(FORK_AGENT_WAIT_SETTLED_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `This Orca host cannot wait --${FLAG} settled. Update Orca on that host.`
    )
  }
  return { until: FORK_AGENT_WAIT_UNTIL_SETTLED }
}

/** The line and exit code of a settled wait's own answers; null leaves the plain wait's. */
export function forkAgentWaitSettledOutput(
  result: unknown,
  settled: boolean
): { line: string; exitCode: number } | null {
  if (!settled) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host answered `until: settled`, whose result is this union.
  const answer = result as ForkAgentWaitSettledResult
  const line = formatForkAgentWaitSettled(answer)
  return line === null ? null : { line, exitCode: forkAgentWaitSettledExitCode(answer) }
}

export function withForkAgentWaitUntilFlag(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) =>
    spec.path.join(' ') === 'agent wait'
      ? {
          ...spec,
          usage: spec.usage.replace(/ \[--json\]$/, ` [--${FLAG} settled] [--json]`),
          allowedFlags: [...spec.allowedFlags, FLAG],
          notes: [...(spec.notes ?? []), NOTE],
          examples: [
            ...(spec.examples ?? []),
            'orca agent wait 0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e --until settled --timeout 600'
          ]
        }
      : spec
  )
}
