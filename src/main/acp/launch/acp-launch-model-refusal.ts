import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { agyRefusesModel } from '../../antigravity/antigravity-agy-model-gate'
import type { AcpLaunchSpec } from './acp-launch-contract'

type ModelRefusal = (model: string, version: string | null) => string | null

// Fork (BAD-836): the agents whose release can refuse a saved model, by the spec's agent. Kept here,
// not as a field of AcpLaunchSpec, as upstream keeps that file at max-lines (BAD-1640).
const MODEL_REFUSALS: Readonly<Record<string, ModelRefusal>> = { antigravity: agyRefusesModel }

/** Why the launched release of the spec's agent cannot run `model`; null when it can. */
export function acpLaunchModelRefusal(
  spec: Pick<AcpLaunchSpec, 'agent'>,
  model: string,
  version: string | null
): string | null {
  return Object.hasOwn(MODEL_REFUSALS, spec.agent)
    ? MODEL_REFUSALS[spec.agent](model, version)
    : null
}

/** Refuses, before anything spawns, a saved model the launched release cannot run. */
export function assertAcpLaunchRunsModel(
  spec: Pick<AcpLaunchSpec, 'agent'>,
  model: string | undefined,
  version: string | null
): void {
  const refusal = model ? acpLaunchModelRefusal(spec, model, version) : null
  if (refusal) {
    throw new AgentSessionPreSpawnError(new Error(refusal), { reason: 'launchPreparationFailed' })
  }
}
