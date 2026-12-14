// BAD-1788 (FORK.md "Owner-only actions"): upstream's agentCliUpdate.run and agentCliUpdate.autoRun
// install a new build of an agent CLI (claude, codex and the rest) that every later session on this
// host runs. No orca command calls them (the window's CLI updates list does, over IPC or a paired
// window's pairing, and a phone's Edit computer page), so the orca CLI calling one is an agent
// speaking the RPC by hand: it waits for a person in the app, and a host with no window refuses.
// check, autoPlan, autoResult and subscribe only read and stay as they are. Since v1.4.310,
// consentSet (it sets agentCliUpdateMode, the switch for installing by itself) asks too, and
// consentGet and autoReceipts only read.
import { forkHoldByHandMethods, type ByHandHold } from './rpc-by-hand-person'

type UpdateParams = { agent?: unknown; targetVersion?: unknown; requestId?: unknown }

const field = (value: unknown): string | null =>
  typeof value === 'string' ? value.slice(0, 64) : null

function params(raw: unknown): UpdateParams {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is read as unknown.
  return (raw ?? {}) as UpdateParams
}

/** What each held method does, in the question: the CLI and the version, never a token. */
export const FORK_AGENT_CLI_UPDATE_HELD: Readonly<Record<string, ByHandHold>> = {
  'agentCliUpdate.run': {
    action: 'agent-cli-update',
    detail: (raw) => `Update the ${field(params(raw).agent) ?? 'agent'} CLI on this host.`
  },
  'agentCliUpdate.consentSet': {
    action: 'agent-cli-update',
    detail: (raw) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mode is read as unknown.
      const mode = field(((raw ?? {}) as { mode?: unknown }).mode)
      return `Set how this host installs agent CLI updates to ${mode ?? 'unknown'}.`
    }
  },
  'agentCliUpdate.autoRun': {
    action: 'agent-cli-update',
    detail: (raw) => {
      const p = params(raw)
      const request = field(p.requestId)
      return `Install ${field(p.agent) ?? 'agent'} CLI version ${field(p.targetVersion) ?? 'unknown'} on this host${request ? ` (request ${request})` : ''}.`
    }
  }
}

/** Reads, left as they are. With the held list it must name every method upstream defines. */
export const FORK_AGENT_CLI_UPDATE_OPEN: readonly string[] = [
  'agentCliUpdate.check',
  'agentCliUpdate.autoPlan',
  'agentCliUpdate.autoResult',
  'agentCliUpdate.subscribe',
  'agentCliUpdate.consentGet',
  'agentCliUpdate.autoReceipts'
]

/** Hook in agent-cli-update.ts: run and autoRun ask a person first when the orca CLI calls them. */
export function forkHoldAgentCliUpdateMethods<M extends readonly object[]>(
  methods: M
): M[number][] {
  return forkHoldByHandMethods(methods, 'agentCliUpdate', FORK_AGENT_CLI_UPDATE_HELD)
}
