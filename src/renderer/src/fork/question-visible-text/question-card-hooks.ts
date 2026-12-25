// Fork hook for NativeChatQuestionCard.tsx, which sits at max-lines: one of its upstream imports
// comes through here with the fork's (BAD-1640).
export { cn } from '@/lib/class-names'
export { forkAskQuestionShown } from '../../../../shared/fork/question-visible-text'
