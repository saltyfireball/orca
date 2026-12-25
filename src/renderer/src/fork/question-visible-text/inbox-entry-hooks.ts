// Fork hook for activity-inbox-entries.tsx, which sits at max-lines: one of its upstream imports
// comes through here with the fork's (BAD-1640).
export { markdownPlainText } from '../../../../shared/markdown/markdown-plain-text'
export { forkShownText } from '../../../../shared/fork/question-visible-text'
