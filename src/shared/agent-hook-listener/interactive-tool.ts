import { isAskUserQuestionTool } from '../agent-status/lifecycle/agent-question-answered-intent'
import type { ToolSnapshot } from './listener-event'
import { parseAgentHookJson } from './request-body'
import { readString, toolUpdate } from './tool-input-preview'
import { normalizeHookEventName } from './provider-event-names'
import { createNonSecureContextUuid } from '../identifiers/non-secure-context-uuid'
import { isPlainRecord } from '../validation/plain-record'
import { ellipsizeCodeUnits } from '../text/surrogate-safe-text-slice'

/** Clear failed-tool metadata so compact rows show the error instead of an in-flight tool. */
export function clearActiveToolFieldsUpdate(): ToolSnapshot {
  return toolUpdate(
    { toolName: undefined, toolInput: undefined, interactivePrompt: undefined },
    { hasToolInputField: true }
  )
}

/** Drop the hook envelope keys a plugin merges into event properties so the serialized prompt holds only the question structure. */
export function stripHookEnvelopeKeys(record: Record<string, unknown>): Record<string, unknown> {
  const { hook_event_name: _h, hookEventName: _he, ...rest } = record
  return rest
}

function clipApprovalText(text: string): { summary: string; cut?: number } {
  const summary = ellipsizeCodeUnits(text, 200)
  // Fork BAD-2241: all but the ellipsis stands in the text.
  return summary === text
    ? { summary }
    : { summary, cut: Array.from(text.slice(summary.length - 1)).length }
}

/** One-line description of a tool call for an approval card (Bash command, file path, else clipped JSON),
 *  and how many characters that leaves out. */
function summarizeApprovalInput(toolInput: unknown): { summary: string; cut?: number } {
  if (toolInput && typeof toolInput === 'object') {
    const obj = toolInput as Record<string, unknown>
    const direct = obj.command ?? obj.file_path ?? obj.path ?? obj.url ?? obj.pattern
    if (typeof direct === 'string' && direct.length > 0) {
      return clipApprovalText(direct)
    }
  }
  try {
    const json = JSON.stringify(toolInput) ?? ''
    return clipApprovalText(json)
  } catch {
    return { summary: '' }
  }
}

/** Keep legacy AskUserQuestion {questions} shape; PermissionRequest approvals use {approval}, other events return undefined. */
export function deriveInteractivePrompt(
  toolName: string | undefined,
  toolInput: unknown,
  eventName?: unknown,
  approvalFacts?: { noAlways?: true; requestId?: string }
): string | undefined {
  // Normalize provider casing; post-tool events must not recreate an answered card.
  const normalizedEventName = normalizeHookEventName(eventName)
  const isPostToolEvent =
    normalizedEventName === 'post_tool_use' || normalizedEventName === 'post_tool_use_failure'
  if (
    isAskUserQuestionTool(toolName) &&
    !isPostToolEvent &&
    toolInput !== undefined &&
    toolInput !== null
  ) {
    try {
      // Fork BAD-2261: tells this question from the next, so a late answer cannot reach another one.
      const id = approvalFacts?.requestId
      return JSON.stringify(id && isPlainRecord(toolInput) ? { ...toolInput, id } : toolInput)
    } catch {
      // Unserializable input must not throw on the hook hot path.
      return undefined
    }
  }
  if (eventName === 'PermissionRequest' && typeof toolName === 'string' && toolName.length > 0) {
    const { requestId, ...facts } = approvalFacts ?? {}
    try {
      return JSON.stringify({
        approval: {
          tool: toolName,
          ...summarizeApprovalInput(toolInput),
          ...facts,
          // Fork BAD-2221: tells this request from the next, so a late answer cannot reach another one.
          id: requestId ?? createNonSecureContextUuid()
        }
      })
    } catch {
      return undefined
    }
  }
  return undefined
}

export function readFirstString(
  record: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  for (const key of keys) {
    const value = readString(record, key)
    if (value) {
      return value
    }
  }
  return undefined
}

export function parseJsonObjectString(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined
  }
  try {
    const parsed = parseAgentHookJson(value)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

export function extractToolResponseText(toolResponse: unknown): string | undefined {
  if (typeof toolResponse === 'string' && toolResponse.length > 0) {
    return toolResponse
  }
  if (typeof toolResponse !== 'object' || toolResponse === null) {
    return undefined
  }
  const record = toolResponse as Record<string, unknown>
  const directText = readFirstString(record, ['text_result_for_llm', 'textResultForLlm', 'text'])
  if (directText) {
    return directText
  }
  const content = record.content
  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'object' && part !== null) {
        const text = (part as Record<string, unknown>).text
        if (typeof text === 'string' && text.trim().length > 0) {
          return text
        }
      }
    }
  }
  return undefined
}
