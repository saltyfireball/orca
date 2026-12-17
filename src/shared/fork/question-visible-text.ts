// BAD-1924 (FORK.md "Approval cards show hidden characters"): BAD-1856 drew hidden and direction
// characters as [U+XXXX] marks on approval cards only, so a question card, an MCP server's form or
// a chat app's question could still hide or reorder what the person answers. Display only: an
// answer goes by option index or id, and a field's initial value is never touched.
import { approvalVisibleText } from './approval-visible-text'
import type {
  AskOption,
  AskPrompt,
  AskQuestion
} from '../native-chat/input/questions/native-chat-ask-types'

/** `text` with its hidden characters marked; `undefined` stays `undefined`. */
export function forkShownText(text: string): string
export function forkShownText(text: string | undefined): string | undefined
export function forkShownText(text: string | undefined): string | undefined {
  return text === undefined ? undefined : approvalVisibleText(text).text
}

function shownOption(option: AskOption): AskOption {
  const label = forkShownText(option.label)
  const description = forkShownText(option.description)
  const preview = forkShownText(option.preview)
  return label === option.label && description === option.description && preview === option.preview
    ? option
    : {
        ...option,
        label,
        ...(description !== undefined ? { description } : {}),
        ...(preview !== undefined ? { preview } : {})
      }
}

// One marked copy per question object, so a card that renders it again gets the same object.
const shownQuestions = new WeakMap<AskQuestion, AskQuestion>()

/** The question as a card draws it: its words, header and every option marked. The same object when
 *  nothing is hidden. */
export function forkAskQuestionShown(question: AskQuestion): AskQuestion {
  const cached = shownQuestions.get(question)
  if (cached) {
    return cached
  }
  const text = forkShownText(question.question)
  const header = forkShownText(question.header)
  const options = question.options.map(shownOption)
  const same =
    text === question.question &&
    header === question.header &&
    options.every((option, index) => option === question.options[index])
  const shown = same
    ? question
    : { ...question, question: text, ...(header !== undefined ? { header } : {}), options }
  shownQuestions.set(question, shown)
  return shown
}

/** A free-text field's placeholder marked; its initial value, which an answer may send, is left. */
export function forkFreeTextInputShown<T extends { placeholder?: string }>(
  input: T | undefined
): T | undefined {
  const placeholder = forkShownText(input?.placeholder)
  return input && placeholder !== input.placeholder ? { ...input, placeholder } : input
}

const shownPrompts = new WeakMap<AskPrompt, AskPrompt>()

/** The whole ask as a card draws it; the same object when nothing is hidden. Answers stay with the
 *  caller's own prompt. */
export function forkAskPromptShown(prompt: AskPrompt): AskPrompt {
  const cached = shownPrompts.get(prompt)
  if (cached) {
    return cached
  }
  const questions = prompt.questions.map(forkAskQuestionShown)
  const shown = questions.every((question, index) => question === prompt.questions[index])
    ? prompt
    : { ...prompt, questions }
  shownPrompts.set(prompt, shown)
  return shown
}
