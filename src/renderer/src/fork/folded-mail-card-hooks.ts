// Fork hook for NativeChatFoldedMailCard.tsx, which sits at max-lines: an item mail's subject is
// shown as its visible text (BAD-1965), through one import line with upstream's owner name hook.
export { forkShownText } from '../../../shared/fork/question-visible-text'
export { useBotItemOwnerName } from '@/lib/bot-item-owner-name'
