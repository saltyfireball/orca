import type {
  AgentJournalFreeTextInput,
  AgentJournalQuestion
} from '../../../agent-session/journal/agent-session-journal-types'
import {
  isAgentSessionQuestionAnswered,
  type AgentSessionQuestionAnswer
} from '../../../agent-session/requests/prompts/agent-session-question-answer'
import type { AskAnswerSelection } from './native-chat-ask-answer'
import type { AskPrompt } from './native-chat-ask-types'
import { askTypedText } from './native-chat-ask-card-rules'
import { forkAskPromptShown, forkFreeTextInputShown } from '../../../fork/question-visible-text'

/** A structured prompt drawn with the same stepped card as a terminal ask. */
type StructuredQuestionCard = {
  prompt: AskPrompt
  allowOther: boolean[]
  freeTextInputs: (AgentJournalFreeTextInput | undefined)[]
}

export function structuredQuestionCard(
  questions: readonly AgentJournalQuestion[]
): StructuredQuestionCard {
  return {
    // Fork (BAD-1924): hidden and direction characters drawn as [U+XXXX]; answers go by index.
    prompt: forkAskPromptShown({
      questions: questions.map((question) => ({
        question: question.question,
        ...(question.header ? { header: question.header } : {}),
        multiSelect: question.multiSelect,
        options: question.options.map((option) => ({
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
          ...(option.preview ? { preview: option.preview } : {})
        })),
        ...(question.skippable ? {} : { required: true as const })
      }))
    }),
    allowOther: questions.map((question) => Boolean(question.freeTextQuestionId)),
    // Fork (BAD-1924): a form field's placeholder drawn with its hidden characters marked.
    freeTextInputs: questions.map((question) => forkFreeTextInputShown(question.freeTextInput))
  }
}

/** One entry per question, a skipped one left empty; null when nothing was answered. */
export function structuredQuestionAnswers(
  questions: readonly AgentJournalQuestion[],
  selections: readonly AskAnswerSelection[]
): AgentSessionQuestionAnswer[] | null {
  const answers = questions.map((question, index) => {
    const selection = selections[index]
    const other =
      selection?.other === undefined
        ? undefined
        : askTypedText(selection.other, question.freeTextInput)
    return {
      questionId: question.id,
      optionIds: (selection?.indices ?? []).flatMap((optionIndex) => {
        const id = question.options[optionIndex]?.id
        return id ? [id] : []
      }),
      ...(other !== undefined && (other.length > 0 || question.freeTextInput?.allowEmpty)
        ? { other }
        : {}),
      ...(selection?.attachments?.length ? { attachments: selection.attachments } : {})
    }
  })
  return answers.some((answer, index) => isAgentSessionQuestionAnswered(questions[index]!, answer))
    ? answers
    : null
}
