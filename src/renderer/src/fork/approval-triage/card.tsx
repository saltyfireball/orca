// Approval triage (FORK.md, SLRM-2397): everything `NativeChatApprovalCard` takes from the fork in
// one hook, so the stock card carries one import and a few short lines. `line` is the grade under
// the title; `hold(send, disabled)` adds the high-risk hold on the allow-for-session options.
import React from 'react'
import { ForkApprovalRiskLine } from './ForkApprovalRiskLine'
import {
  forkApprovalOptionHeld,
  useForkApprovalRisk,
  type ForkApprovalTriage
} from './fork-approval-triage'
import { useForkApprovalArrival } from '../approval-arrival/approval-arrival'
import { useForkApprovalShown } from '../approval-hidden-text/ForkApprovalHiddenText'
import type { ChatApproval } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'

export type { ForkApprovalTriage }

export function useForkApprovalCard(
  approval: ChatApproval,
  triage: ForkApprovalTriage | undefined,
  opened?: boolean
): {
  line: React.JSX.Element
  hold: (send: string, disabled: boolean) => boolean
  /** BAD-1856: the approval as the card draws it, hidden characters marked. */
  shown: ChatApproval
  /** BAD-2096: the card just appeared by itself, so it takes no answer yet. */
  arrival: ReturnType<typeof useForkApprovalArrival>
} {
  const grade = useForkApprovalRisk(approval, triage)
  const shown = useForkApprovalShown(approval)
  const arrival = useForkApprovalArrival(opened)
  return {
    line: (
      <>
        <ForkApprovalRiskLine grade={grade} />
        {shown.warning}
      </>
    ),
    shown: shown.approval,
    arrival,
    hold: (send, disabled) => disabled || forkApprovalOptionHeld(grade, triage, send)
  }
}
