// Fork BAD-2261: whether the keys that answer or cancel a question may still go to its terminal.
import { parseInteractivePrompt } from '../native-chat/input/native-chat-interactive-prompt'
import { forkQuestionWords, forkReadQuestionRequest } from './question-request'

/** `rows`: the pane's agent status. `request`: what the card sent with its keys. */
export function forkQuestionTakesKeys(
  rows: readonly { interactivePrompt?: string; toolName?: string }[],
  request: string
): boolean {
  const { id, words } = forkReadQuestionRequest(request)
  const open = rows.map(({ interactivePrompt, toolName }) => ({
    id: forkReadQuestionRequest(interactivePrompt).id,
    card: parseInteractivePrompt(interactivePrompt, toolName)
  }))
  if (words === undefined) {
    return !open.some(({ card }) => card?.kind === 'approval')
  }
  return open.some(
    ({ id: openId, card }) =>
      card?.kind === 'question' &&
      (id && openId ? id === openId : forkQuestionWords(card.prompt) === words)
  )
}
