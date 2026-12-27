// BAD-1687: upstream's worker auto-continue under Pause all. Through upstream's real failure handling
// (escalateChatWorkerError), the real chat host rig and orchestration database of its own tests, and
// the real switch file in a temporary data folder: engaged, an Antigravity worker whose turn fails with
// NOT_FOUND gets no continue turn and its row says it is held; released, the continue is sent once.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { escalateChatWorkerError } from '../../runtime/orchestration/workers/turn-stops/chat-worker-error-escalation'
import {
  createSupervisedHarness,
  disposeSupervisedHarnesses,
  EXACT_404_WARNING
} from '../../runtime/orchestration/workers/turn-stops/chat-worker-not-found-continue.test-fixture'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from './pause-all-state'
import { FORK_PAUSE_ALL_AUTO_CONTINUE_NOTE } from './pause-all-worker-auto-continue'
import { resetForkPauseAllWorkerWakesForTests } from './pause-all-worker-wakes'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pause-all-auto-continue-'))
  installFakeAppEnvironment({ getPath: () => dir })
  resetForkPauseAllCacheForTests()
  resetForkPauseAllWorkerWakesForTests()
})
afterEach(async () => {
  resetForkPauseAllWorkerWakesForTests()
  resetForkPauseAllCacheForTests()
  await disposeSupervisedHarnesses()
  rmSync(dir, { recursive: true, force: true })
})

describe("upstream's worker auto-continue under Pause all (BAD-1687)", () => {
  it('sends no continue while paused, says so on the row, and sends it once at resume-all', async () => {
    const h = await createSupervisedHarness()
    h.db.workerProgress.recordWorkerProgress({ dispatchId: h.dispatch!.id, note: 'working on it' })
    await writeForkPauseAll(true, { by: 'test' })

    const failed = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(failed.failure, h.deps)
    // A second delivery of the same failure while paused holds nothing more.
    await escalateChatWorkerError(failed.failure, h.deps)

    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.dispatchedTexts()).toEqual([])
    expect(h.coordinatorMail()).toHaveLength(0)
    expect(h.db.dispatches.getDispatchContextById(h.dispatch!.id)?.progress_note).toBe(
      FORK_PAUSE_ALL_AUTO_CONTINUE_NOTE
    )

    await writeForkPauseAll(false, { by: 'test' })
    await eventually(() =>
      expect(h.dispatchedTexts()).toEqual([NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE])
    )
    expect(await h.hostContinuations()).toHaveLength(1)
    await eventually(() => expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status']))
    expect(JSON.parse(h.coordinatorMail()[0]!.payload!)).toMatchObject({ autoContinued: true })
  })

  it('holds nothing once the continue is spent: the second NOT_FOUND escalates while paused', async () => {
    const h = await createSupervisedHarness()
    const first = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(first.failure, h.deps)
    const [continued] = await h.hostContinuations()
    await h.rig.settleAccepted(continued!.clientMessageId, 'cont-1')

    await writeForkPauseAll(true, { by: 'test' })
    const second = await h.appendFailedTurn('turn-2', EXACT_404_WARNING)
    await escalateChatWorkerError(second.failure, h.deps)

    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status', 'escalation'])
  })
})
