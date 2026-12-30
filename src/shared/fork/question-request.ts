// Fork BAD-2261: which question an answer or a cancel is for, so the host can refuse one that comes late.
import type { AskPrompt } from '../native-chat/input/questions/native-chat-ask-types'

export type ForkQuestionRequest = {
  /** The agent's own id of the call that asks; only Claude's hooks give one. */
  id?: string
  /** The questions' words, for an agent whose hook names no id. */
  words?: string
}

// Hosts and transcripts shorten long question text; both keep this much of it.
const WORDS_PREFIX = 200

/** Sent for keys that follow an answer's first, and for a card the agent status never showed. */
export const FORK_ANY_QUESTION = '{}'

/** The `refusedReason` of a send whose question is over. */
export const FORK_QUESTION_OVER = 'question-over'

export const forkQuestionWords = (prompt: AskPrompt): string =>
  JSON.stringify(prompt.questions.map(({ question }) => question.slice(0, WORDS_PREFIX)))

function readRecord(text: string | undefined | null): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text ?? '')
    return typeof parsed === 'object' && parsed !== null
      ? Object.fromEntries(Object.entries(parsed))
      : {}
  } catch {
    return {}
  }
}

const filled = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined

/** The id and words of a request, or the id a status row's question carries. */
export function forkReadQuestionRequest(json: string | undefined | null): ForkQuestionRequest {
  const { id, words } = readRecord(json)
  return { id: filled(id), words: filled(words) }
}

/** The request a status-backed question card answers. */
export function forkQuestionRequest(interactivePrompt: string, prompt: AskPrompt): string {
  const { id } = forkReadQuestionRequest(interactivePrompt)
  return JSON.stringify({
    ...(id ? { id } : {}),
    words: forkQuestionWords(prompt)
  } satisfies ForkQuestionRequest)
}

/** Whether a `terminal.send` answer says the question it was for is over. */
export function forkQuestionIsOver(result: unknown): boolean {
  if (typeof result !== 'object' || result === null || !('send' in result)) {
    return false
  }
  const { send } = result
  return (
    typeof send === 'object' &&
    send !== null &&
    'refusedReason' in send &&
    send.refusedReason === FORK_QUESTION_OVER
  )
}
