// Idle recovery (FORK.md), item E1: the runtime RPC behind `orca inbox` and the Decision inbox
// on paired hosts. Contract: each host answers for its own chats, through the same service
// calls the window bridge uses; the names and payloads are in `idle-recovery-wire.ts`.
import { defineMethod } from '../../core'
import {
  FORK_IDLE_RECOVERY_METHODS as NAMES,
  ForkIdleRecoveryAnswerParams,
  ForkIdleRecoveryInboxParams,
  ForkIdleRecoveryPauseParams,
  ForkIdleRecoveryStatusParams
} from '../../../../../shared/fork/idle-recovery-wire'
import {
  listIdleRecoveryInbox,
  readIdleRecoveryStatus
} from '../../../../fork/idle-recovery/idle-recovery-service'
import {
  forkInboxAnswer,
  forkInboxSetPaused
} from '../../../../fork/idle-recovery/idle-recovery-answer-caller'
import { FORK_PR_BABYSIT_RPC_METHODS } from './fork-pr-babysit'

export const FORK_IDLE_RECOVERY_RPC_METHODS = [
  defineMethod({
    name: NAMES.inbox,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkIdleRecoveryInboxParams,
    handler: async () => listIdleRecoveryInbox()
  }),
  defineMethod({
    name: NAMES.answer,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkIdleRecoveryAnswerParams,
    // BAD-1484: an agent's answer is the agent's; on a guard's row it waits for a person.
    handler: async (params, ctx) => forkInboxAnswer(params, ctx)
  }),
  defineMethod({
    name: NAMES.pause,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkIdleRecoveryPauseParams,
    handler: async (params, ctx) => forkInboxSetPaused(params, ctx)
  }),
  defineMethod({
    name: NAMES.status,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkIdleRecoveryStatusParams,
    handler: async () => readIdleRecoveryStatus()
  }),
  // SLRM-2386: the PR babysitter, whose stuck pull requests join this inbox (`orca babysit`).
  ...FORK_PR_BABYSIT_RPC_METHODS
] as const
