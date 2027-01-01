// The fork.customAcpAgents.* RPC contract between `orca agent custom`, the new-chat menu and the host.
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { CUSTOM_ACP_AGENT_LIMITS, type ForkCustomAcpAgent } from './custom-acp-agent-types'
import { pairingCallerReportParams } from '../pairing-caller-report-params'

const name = () => z.string().min(1).max(40)

export const ForkCustomAcpAgentsListParams = lazyZodSchema(() => z.object({}))

export const ForkCustomAcpAgentAddParams = lazyZodSchema(() =>
  z.object({
    name: name(),
    command: z.string().min(1).max(CUSTOM_ACP_AGENT_LIMITS.commandChars),
    args: z
      .array(z.string().max(CUSTOM_ACP_AGENT_LIMITS.argChars))
      .max(CUSTOM_ACP_AGENT_LIMITS.args)
      .optional(),
    cwd: z.string().min(1).max(4096).optional(),
    /** Name to value; only the names are saved in settings, the values in the host's private store. */
    env: z
      .record(z.string().max(128), z.string().max(CUSTOM_ACP_AGENT_LIMITS.envValueChars))
      .refine((env) => Object.keys(env).length <= CUSTOM_ACP_AGENT_LIMITS.env)
      .optional(),
    ownsPrompt: z.boolean().optional(),
    /** Replace an agent of the same name; without it a taken name is refused. */
    replace: z.boolean().optional(),
    // BAD-2053: an agent's save waits for a person.
    ...pairingCallerReportParams()
  })
)

export const ForkCustomAcpAgentRemoveParams = lazyZodSchema(() => z.object({ name: name() }))

/** BAD-1252: adds or updates only these variables of a saved agent; its other values stay. */
export const ForkCustomAcpAgentEnvSetParams = lazyZodSchema(() =>
  z.object({
    name: name(),
    env: z
      .record(z.string().max(128), z.string().max(CUSTOM_ACP_AGENT_LIMITS.envValueChars))
      .refine((env) => {
        const count = Object.keys(env).length
        return count >= 1 && count <= CUSTOM_ACP_AGENT_LIMITS.env
      }),
    ...pairingCallerReportParams()
  })
)

/** BAD-1252: removes only these variables (names and values) of a saved agent. */
export const ForkCustomAcpAgentEnvUnsetParams = lazyZodSchema(() =>
  z.object({
    name: name(),
    names: z.array(z.string().min(1).max(128)).min(1).max(CUSTOM_ACP_AGENT_LIMITS.env),
    ...pairingCallerReportParams()
  })
)

export const ForkCustomAcpAgentStartChatParams = lazyZodSchema(() =>
  z.object({
    name: name(),
    /** A worktree selector, as `orca agent launch --worktree` takes. */
    worktree: z.string().min(1).max(4096),
    prompt: z.string().max(200_000).optional(),
    focus: z.boolean().optional()
  })
)

export const FORK_CUSTOM_ACP_CHAT_AGENT_METHOD = 'fork.customAcpAgents.chatAgent'

/** BAD-2375: the saved agent one chat runs. */
export const ForkCustomAcpChatAgentParams = lazyZodSchema(() =>
  z.object({ sessionId: z.string().min(1).max(512) })
)

/** BAD-2375: `problem` is why the chat's next start would fail; null when it would not, or runs now. */
export type ForkCustomAcpChatAgent =
  | { name: string; problem: null }
  | { name: string; problem: 'removed' }
  | { name: string; problem: 'program-missing'; command: string }

/** Null for a chat on another agent. */
export type ForkCustomAcpChatAgentResult = { agent: ForkCustomAcpChatAgent | null }

/** A saved agent as reads show it: env names, never their values. */
export type ForkCustomAcpAgentRow = ForkCustomAcpAgent & {
  /** Env names with no value in this host's store, so the agent starts without them. */
  envMissing?: string[]
}

export type ForkCustomAcpAgentsListResult = { agents: ForkCustomAcpAgentRow[] }

/** BAD-1252: what `env set` changed, by name only. */
export type ForkCustomAcpAgentEnvSetResult = {
  agent: ForkCustomAcpAgentRow
  added: string[]
  updated: string[]
}

/** BAD-1252: what `env unset` removed, and the names the agent did not have. */
export type ForkCustomAcpAgentEnvUnsetResult = {
  agent: ForkCustomAcpAgentRow
  removed: string[]
  notSaved: string[]
}

export type ForkCustomAcpAgentStartChatResult = {
  sessionId: string
  tabId?: string
}
