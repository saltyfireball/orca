// BAD-1856 (FORK.md "Approval cards show hidden characters"): the card draws its text with hidden
// and direction characters as [U+XXXX] marks, says so under the title, and says how much a cut
// preview leaves out. Display only: the choice sends the option id, never this text.
import React, { useMemo } from 'react'
import { AlertTriangle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  approvalCutAmount,
  approvalShownFields
} from '../../../../shared/fork/approval-visible-text'
import type { ChatApproval } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'

export function useForkApprovalShown(approval: ChatApproval): {
  approval: ChatApproval
  warning: React.JSX.Element
} {
  const shown = useMemo(() => approvalShownFields(approval), [approval])
  return {
    approval: shown.approval,
    warning: (
      <>
        {shown.marked > 0 ? <ForkApprovalHiddenWarning count={shown.marked} /> : null}
        {approval.forkCut ? <ForkApprovalMissing count={approval.forkCut} /> : null}
      </>
    )
  }
}

function ForkApprovalHiddenWarning({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p
      data-fork-approval-hidden-characters={count}
      className="mt-1 flex min-w-0 items-start gap-1.5 text-xs text-destructive"
    >
      <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>
        {t(
          'fork.approvalHidden.warning',
          'Holds {{count}} hidden or direction-changing characters, shown as [U+...]. Read the request with care.',
          { count }
        )}
      </span>
    </p>
  )
}

/** BAD-2241: part of the request is not in the card at all, not even behind Details. */
function ForkApprovalMissing({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p
      data-fork-approval-missing={count}
      className="mt-1 flex min-w-0 items-start gap-1.5 text-xs text-destructive"
    >
      <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>
        {t(
          'fork.approvalCut.missing',
          '{{count}} characters of this request are too many to show here.',
          { count }
        )}
      </span>
    </p>
  )
}

/** Under a cut preview: how much it leaves out, and that Details shows it. */
export function ForkApprovalCutNote({
  full,
  shown,
  missing
}: {
  full: string
  shown: string
  missing?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const cut = approvalCutAmount(full, shown)
  if (!cut) {
    return null
  }
  return (
    <p data-fork-approval-cut={cut.characters} className="text-xs">
      {missing
        ? t('fork.approvalCut.preview', 'Details shows more of it.')
        : t(
            'fork.approvalHidden.cut',
            '{{characters}} more characters ({{lines}} more lines) not shown. Details shows all of it.',
            { characters: cut.characters, lines: cut.lines }
          )}
    </p>
  )
}

/** Under a clamped detail: its whole size, since the clamp hides an unknown part of it. */
export function ForkApprovalSizeNote({
  text,
  missing
}: {
  text: string
  missing?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const characters = Array.from(text).length
  const lines = text.split('\n').length
  return (
    <p data-fork-approval-size={characters} className="text-xs">
      {missing
        ? t('fork.approvalCut.preview', 'Details shows more of it.')
        : t(
            'fork.approvalHidden.size',
            '{{characters}} characters on {{lines}} lines in all. Details shows all of it.',
            { characters, lines }
          )}
    </p>
  )
}
