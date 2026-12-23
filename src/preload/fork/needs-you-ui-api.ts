// Fork hook for UiCommandEventApi (FORK.md "Needs you"). That upstream type's file sits at
// max-lines, so the fork's event joins it as one intersected type, and the markdown document type
// it imports comes through here with it: one import line, no added lines (BAD-1640).
export type { MarkdownDocument } from '../../shared/file-listing/file-document'

export type ForkNeedsYouUiApi = {
  /** Absent in the web client, which has no app menu or global shortcut to raise it. */
  onOpenNeedsYou?: (callback: () => void) => () => void
}
