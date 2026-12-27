// A read-only Claude session (a bot's look-around or tidy-up): every tool call is decided by Orca.
import type { HookCallback, Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import { MANAGED_MCP_DISALLOWED_TOOLS } from '#shared/text-generation/launch/claude-background-run-isolation'
import {
  LOOK_AROUND_DISALLOWED_TOOLS,
  lookAroundToolDecision,
  type ReadOnlySessionMode,
  REPLY_ONLY_REFUSAL
} from '../bots/bot-look-around-policy'

const READ_ONLY_ASK_REFUSAL =
  'This call needs a confirmation that no one can give in this run. Carry on without it, and do not retry it outside the sandbox.'

/** Claude still asks past the hook's allow (an unsandboxed retry, a safety check on a network
 *  path). A read-only run has no one to answer, and the model controls what raises those asks
 *  (`dangerouslyDisableSandbox`, the paths it reads), so every ask is refused, never approved. */
export function claudeReadOnlyAskRefusal(mode: ReadOnlySessionMode): string {
  return mode === 'look-around' ? READ_ONLY_ASK_REFUSAL : REPLY_ONLY_REFUSAL
}

/** An SDK hook beats the user's allow rules and full access, and covers MCP tools. */
function preToolUse(mode: ReadOnlySessionMode): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse') {
      return {}
    }
    const answer =
      mode === 'look-around'
        ? lookAroundToolDecision(input.tool_name, input.tool_input)
        : { decision: 'deny' as const, reason: REPLY_ONLY_REFUSAL }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: answer.decision,
        ...(answer.decision === 'deny' ? { permissionDecisionReason: answer.reason } : {})
      }
    }
  }
}

export type ClaudeReadOnlyOptions = Pick<
  ClaudeAgentSdkOptions,
  'hooks' | 'disallowedTools' | 'tools' | 'strictMcpConfig' | 'settings' | 'persistSession'
>

/** Read-only runs never save a transcript on disk, and get no MCP servers from any config and none
 *  of the hooks the project's or the user's settings or plugins configure (BAD-2128: those are
 *  programs). The hooks here are in-process callbacks, which Claude Code still asks. A reply-only
 *  run also gets no built-in tools.
 *  Claude refuses strict MCP while an enterprise managed-mcp.json exists, so then its servers load
 *  but their tools are denied. */
export function claudeReadOnlyOptions(
  mode: ReadOnlySessionMode = 'look-around',
  { managedMcp = false }: { managedMcp?: boolean } = {}
): ClaudeReadOnlyOptions {
  const guarded = {
    hooks: { PreToolUse: [{ hooks: [preToolUse(mode)] }] },
    disallowedTools: [
      ...LOOK_AROUND_DISALLOWED_TOOLS,
      ...(managedMcp ? MANAGED_MCP_DISALLOWED_TOOLS : [])
    ],
    persistSession: false,
    ...(managedMcp ? {} : { strictMcpConfig: true }),
    settings: { disableAllHooks: true }
  }
  return mode === 'look-around' ? guarded : { ...guarded, tools: [] }
}
