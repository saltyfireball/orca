import { parseNativeChatApprovalEnvelope } from '#shared/native-chat/input/approvals/native-chat-approval-envelope'
import { forkQuestionTakesKeys } from '#shared/fork/question-takes-keys'
import { claimIdleShellPrompt } from '../../terminal/input/idle-shell-prompt-claim'
import type { PaneAgentIdentities } from './pane-agent-identities'
import type { PaneAgentsDeps } from './pane-agents-contract'

/** Claims what a screen waits for, once, so two senders never both answer it. */
export class PaneScreenClaims {
  constructor(
    private readonly deps: Pick<
      PaneAgentsDeps,
      'host' | 'records' | 'ptyHost' | 'output' | 'screens'
    >,
    private readonly identities: PaneAgentIdentities
  ) {}

  shellPrompt(ptyId: string): Promise<boolean> {
    const { host, screens, ptyHost } = this.deps
    const readPane = host.inputs.getAgentStatusSnapshotForPane
    return claimIdleShellPrompt({
      hasPaneAgent: () => this.mayHoldAgent(ptyId, readPane),
      claimPromptMarker: () =>
        screens.headlessTerminals.get(ptyId)?.ownership.claimIdlePrompt() === true,
      confirmShellForeground: async () =>
        (await ptyHost.ptyController?.confirmShellForeground?.(ptyId)) === true
    })
  }

  /** Succeeds only while the screen still reads as the dialog `prompt` came from. */
  startupDialogChoice(ptyId: string, prompt: string): boolean {
    const { output, screens } = this.deps
    const received = output.getPtyOutputSequence(ptyId)
    // A model behind received output could vouch for a screen Claude has already changed.
    return (
      screens.headlessTerminals.get(ptyId)?.outputSequence === received &&
      screens.trustDialogStatus.claimChoice(ptyId, prompt, received)
    )
  }

  /** Fork BAD-2221: succeeds only while the pane's row still shows the approval `requestId` names. */
  approvalOpen(ptyId: string, requestId: string): boolean {
    const readPane = this.deps.host.inputs.getAgentStatusSnapshotForPane
    return [...this.deps.records.ptyPaneKeys.collect(ptyId)].some((paneKey) =>
      readPane?.(paneKey).some(
        (row) => parseNativeChatApprovalEnvelope(row.interactivePrompt)?.id === requestId
      )
    )
  }

  /** Fork BAD-2261: succeeds only while the pane's row still shows the question `request` names. */
  questionTakesKeys(ptyId: string, request: string): boolean {
    const readPane = this.deps.host.inputs.getAgentStatusSnapshotForPane
    const paneKeys = [...this.deps.records.ptyPaneKeys.collect(ptyId)]
    return forkQuestionTakesKeys(
      paneKeys.flatMap((paneKey) => readPane?.(paneKey) ?? []),
      request
    )
  }

  /** With no hook store, no pane or any row at all the answer is yes: a stale row costs only the wait. */
  private mayHoldAgent(
    ptyId: string,
    readPane: PaneAgentsDeps['host']['inputs']['getAgentStatusSnapshotForPane']
  ): boolean {
    const paneKeys = [...this.deps.records.ptyPaneKeys.collect(ptyId)]
    return (
      this.identities.paneAgent(ptyId) !== null ||
      !readPane ||
      paneKeys.length === 0 ||
      paneKeys.some((paneKey) => readPane(paneKey).length > 0)
    )
  }
}
