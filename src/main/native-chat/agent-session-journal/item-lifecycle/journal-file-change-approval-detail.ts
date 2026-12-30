import { forkCutCharacters } from '#shared/fork/approval-cut'
import type { ForkShownDetail } from '../../../fork/approval-cut/whole-tool-input'
import { boundInlineText, type JournalPayloadLimits } from './journal-payload-bounds'

/** `label` is empty when the approval's title already names the file. */
export type ApprovalFileChange = { path: string; label: string; diff: string }

/** The file changes an approval asks for: every file's label, then the diffs. */
export function fileChangeApprovalDetail(
  files: readonly ApprovalFileChange[],
  limits: JournalPayloadLimits
): ForkShownDetail | null {
  // List every file before diff content so a large first diff cannot hide later paths.
  const summary = files.flatMap((file) => file.label || []).join('\n')
  const patches = files
    .filter((file) => file.diff.length > 0)
    .map((file) => (files.length === 1 ? file.diff : `${file.path}\n${file.diff}`))
  const detail = [summary, ...patches].filter(Boolean).join('\n\n')
  if (!detail) {
    return null
  }
  const shown = boundInlineText(detail, limits).text
  return { detail: shown, missing: forkCutCharacters(detail, shown) }
}
