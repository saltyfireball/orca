// Pause all (BAD-818, FORK.md "Pause all"): each call of a start primitive outside tests, and the
// row of `PAUSE_ALL_STARTERS` it belongs to, one entry per call. `pause-all-starters.test.ts` fails
// when the code calls a primitive somewhere this list does not name.
import type { PauseAllStartPrimitive } from './pause-all-start-primitives'
import { PAUSE_ALL_PERSON_STARTER as PERSON } from './pause-all-starters'

const M = 'src/main/'
const RESTORED_PANES = `${M}runtime/session-lifecycle/restored-panes-part.ts`
const REBOOTED = `${M}runtime/terminal/recovery/rebooted-terminal-turns.ts`
const SITES: readonly [file: string, primitive: PauseAllStartPrimitive, starter: string][] = [
  [`${M}agent-launch/startup-agent-worktree-create.ts`, 'executeAgentLaunch', PERSON],
  [`${M}automations/automation-chain-start.ts`, 'runForEvent', 'automations'],
  [`${M}automations/automation-service.ts`, 'runForEvent', 'automations'],
  [`${M}automations/bot-automation-launch.ts`, 'startConversation', 'automations'],
  [`${M}bots/groups/bot-group-automation-run.ts`, 'deliverTurn', 'automations'],
  [`${M}bots/groups/bot-group-delivery.ts`, 'deliverTurn', PERSON],
  // v1.4.314: the delivery's second call is its own resume retry of the same operation; the restart
  // replay of pending turns moved to the runtime's resumePending.
  [`${M}bots/groups/bot-group-delivery.ts`, 'deliverTurn', 'pending-room-turns'],
  [`${M}bots/groups/bot-group-runtime.ts`, 'deliverTurn', 'pending-room-turns'],
  [`${M}bots/groups/bot-group-mention-handoffs.ts`, 'deliverTurn', 'room-handoffs'],
  // v1.4.324: a member's self-started reply names others through the same held call.
  [`${M}bots/groups/bot-group-woken-reply.ts`, 'handOffGroupMentions', 'room-handoffs'],
  [`${M}bots/look-around/bot-look-around-runner.ts`, 'startConversation', 'look-around'],
  [`${M}bots/soul-memory/bot-memory-tidy-up-reply.ts`, 'startConversation', 'tidy-up'],
  // v1.4.328: the wiring below calls the automations part by the primitive's own name.
  [`${M}connector-cloud/connector-cloud-install.ts`, 'runForEvent', 'automations'],
  [`${M}connector-cloud/connector-cloud-install.ts`, 'seam.send', 'pr-waker'],
  [`${M}connector-cloud/connector-host-install.ts`, 'runForEvent', 'automations'],
  [`${M}connector-cloud/connector-host-install.ts`, 'runForEvent', 'automations'],
  [`${M}fork/agent-events/agent-event-install.ts`, 'runForEvent', 'automations'],
  [`${M}connector-cloud/connector-deliveries.ts`, 'seam.start', 'connector-turns'],
  [`${M}connector-cloud/connector-deliveries.ts`, 'seam.send', 'connector-turns'],
  // v1.4.322: a typed answer to a bot's open question; `seam.send` asks the same connector gate.
  [`${M}external-conversations/external-conversation-answer.ts`, 'seam.send', 'connector-turns'],
  // v1.4.309: Telegram and iMessage reach the seam through one helper; the connector gate refuses it.
  [`${M}external-conversations/local-connector-admission.ts`, 'seam.start', 'connector-turns'],
  [`${M}external-conversations/local-connector-admission.ts`, 'seam.send', 'connector-turns'],
  [`${M}fork/agent-events/agent-event-source.ts`, 'runForEvent', 'automations'],
  [`${M}fork/agent-guards/agent-guards-act.ts`, 'idleRecoveryTerminalPort', 'agent-guards'],
  [
    `${M}fork/boundary-compaction/boundary-compaction-host.ts`,
    'idleRecoveryChatPort',
    'boundary-compaction'
  ],
  [`${M}fork/bot-room-hops/bot-room-hop-inbox.ts`, 'handOffGroupMentions', PERSON],
  [`${M}fork/bot-rooms/bot-room-post.ts`, 'handOffGroupMentions', 'room-handoffs'],
  [`${M}fork/chat-handoff/chat-handoff-host.ts`, 'idleRecoveryChatPort', 'limit-handoff'],
  [`${M}fork/chat-handoff/chat-handoff-on-limit.ts`, 'forkChatHandoffService', 'limit-handoff'],
  [`${M}fork/goal-loop/goal-send.ts`, 'idleRecoveryPorts', 'goal-steps'],
  [`${M}fork/idle-recovery/idle-recovery-ports.ts`, 'idleRecoveryChatPort', 'idle-recovery'],
  [`${M}fork/idle-recovery/idle-recovery-ports.ts`, 'idleRecoveryTerminalPort', 'idle-recovery'],
  [`${M}fork/idle-recovery/idle-recovery-wake.ts`, 'idleRecoveryPorts', 'idle-recovery'],
  [`${M}fork/idle-recovery/idle-recovery-wake.ts`, 'idleRecoveryPorts', 'idle-recovery'],
  [`${M}fork/letters/letters-deps.ts`, 'idleRecoveryChatPort', 'letters'],
  [`${M}fork/letters/letters-deps.ts`, 'idleRecoveryTerminalPort', 'letters'],
  [`${M}fork/limit-resume/limit-carry-on-host.ts`, 'idleRecoveryChatPort', 'limit-resume'],
  [`${M}fork/limit-resume/limit-resume-host.ts`, 'idleRecoveryTerminalPort', 'limit-resume'],
  [`${M}fork/limit-resume/limit-resume-service.ts`, 'idleRecoveryChatPort', PERSON],
  // BAD-2052's CI fix loop: the same automation service start as the guard's.
  [`${M}fork/own-pr-loop/ci-fix-loop-guard.ts`, 'runForEvent', 'automations'],
  [`${M}fork/own-pr-loop/own-pr-loop-guard.ts`, 'runForEvent', 'automations'],
  [`${M}fork/own-pr-loop/own-pr-loop-guard.ts`, 'runForEvent', 'automations'],
  // BAD-2031's CI loop and BAD-2001's outside-start skip: the same automation service start.
  [`${M}fork/own-pr-loop/own-pr-loop-guard.ts`, 'runForEvent', 'automations'],
  [`${M}fork/own-pr-loop/own-pr-loop-guard.ts`, 'runForEvent', 'automations'],
  [`${M}fork/own-pr-loop/own-pr-loop-run.ts`, 'runForEvent', 'automations'],
  [`${M}fork/pause-all/pause-all-room-release.ts`, 'handOffGroupMentions', 'room-handoffs'],
  [`${M}fork/pause-all/pause-all-wakeup-hold.ts`, 'idleRecoveryChatPort', 'claude-wakeup'],
  [`${M}fork/pr-babysit/pr-babysit-hooks.ts`, 'idleRecoveryChatPort', 'pr-babysit'],
  [`${M}fork/pr-nudge/pr-nudge-hooks.ts`, 'idleRecoveryChatPort', 'pr-nudge'],
  [`${M}google/google-trigger-checker.ts`, 'runForEvent', 'automations'],
  [`${M}google/google-trigger-runtime.ts`, 'runForEvent', 'automations'],
  [
    `${M}runtime/integrations/automations/runtime-automation-controller.ts`,
    'runForEvent',
    'automations'
  ],
  [
    `${M}runtime/orchestration/workers/restart-resume/reopened-worker-terminals.ts`,
    'sendRestartContinuePrompt',
    'terminal-worker-restart-resume'
  ],
  [
    `${M}runtime/orchestration/legacy-remote/federated-worker-agent-launch.ts`,
    'executeAgentLaunch',
    'legacy-attach'
  ],
  [
    `${M}runtime/orchestration/legacy-remote/federation.ts`,
    'launchFederatedWorkerAgent',
    'legacy-attach'
  ],
  [
    `${M}runtime/orchestration/mailbox/routing/slept-agent-controls.ts`,
    'ensureRestoredPaneStarted',
    'slept-mail-wake'
  ],
  [
    `${M}native-chat/prompt-suggestions/structured-prompt-suggestion-controller.ts`,
    'runSidecarPromptSuggestion',
    'prompt-suggestions'
  ],
  [`${M}runtime/rpc/methods/agent-launch/agent-launch.ts`, 'executeAgentLaunch', PERSON],
  [`${M}runtime/rpc/methods/fork/fork-chat-handoff.ts`, 'forkChatHandoffService', PERSON],
  [
    `${M}runtime/rpc/methods/orchestration/worker/start/placement/worker-start-agent-placement.ts`,
    'executeAgentLaunch',
    'terminal-worker-start'
  ],
  [
    `${M}runtime/session-tabs/layout/listed-tab-activation.ts`,
    'ensureRestoredPaneStarted',
    'restored-pane-open'
  ],
  // A layout command's start and Reopen, the workspace wake, Start on a held WSL pane, and an open
  // pane refused while its project was offline.
  [RESTORED_PANES, 'ensureRestoredPaneStarted', 'restored-pane-open'],
  [RESTORED_PANES, 'ensureRestoredPaneStarted', 'restored-pane-open'],
  [RESTORED_PANES, 'ensureRestoredPaneStarted', 'restored-pane-open'],
  [
    `${M}runtime/session-lifecycle/slept-workspaces.ts`,
    'ensureRestoredPaneStarted',
    'restored-pane-open'
  ],
  [
    `${M}runtime/session-lifecycle/pane-restarts-part.ts`,
    'ensureRestoredPaneStarted',
    'restored-pane-open'
  ],
  [REBOOTED, 'ensureRestoredPaneStarted', 'reboot-recovery'],
  [REBOOTED, 'sendRestartContinuePrompt', 'reboot-recovery'],
  [
    `${M}runtime/terminal/query/terminal-query-controls.ts`,
    'ensureRestoredPaneStarted',
    'restored-pane-open'
  ],
  [
    `${M}runtime/integrations/automations/runtime-automation-commands.ts`,
    'runForEvent',
    'automations'
  ],
  [
    `${M}runtime/workspaces/sleep/workspace-sleep-runtime.ts`,
    'ensureRestoredPaneStarted',
    'restored-pane-open'
  ],
  [`${M}webhooks/webhook-call-runs.ts`, 'runForEvent', 'automations']
]

export const PAUSE_ALL_START_SITES = SITES.map(([file, primitive, starter]) => ({
  file,
  primitive,
  starter
}))

/** Each file that inserts a message and calls notify (`PAUSE_ALL_MAIL_WAKE_CALLS`), and the row of
 *  `PAUSE_ALL_STARTERS` that answers for it: a held row names the file as a gate, an allowed row says why. */
const MAIL_WAKE_SITES: readonly [file: string, starter: string][] = [
  [`${M}automations/observation/automation-run-owner-notice.ts`, 'automation-run-owner-notice'],
  [`${M}fork/agent-events/agent-event-trip-notice.ts`, 'agent-event-notice'],
  [`${M}runtime/orchestration/db/remote-owned/remote-owned-import.ts`, 'remote-worker-import'],
  [`${M}runtime/orchestration/workers/reports/worker-failure-escalation.ts`, 'worker-reports'],
  [
    `${M}runtime/orchestration/workers/turn-stops/chat-worker-background-wake.ts`,
    'chat-worker-background-wake'
  ],
  [`${M}runtime/rpc/methods/orchestration/messaging/send-point-to-point.ts`, 'orchestration-mail']
]

export const PAUSE_ALL_MAIL_WAKE_SITES = MAIL_WAKE_SITES.map(([file, starter]) => ({
  file,
  starter
}))
