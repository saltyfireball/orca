// BAD-1530: a review Orca closed during, through the real wiring. The home stores and starts the
// Task (real task-create, real --on route); the server gates the done with the real gate and starts
// the real reviewer command, which is still running when Orca "closes": the server's database file
// is opened anew, as the next start opens it, and the start hook `getOrchestrationDb` installs is
// run on it. The old reviewer is then killed by its pid, as the quit would have ended it.
// BAD-1687: under Pause all (the real switch file) that rerun starts no reviewer until resume-all.
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  listReviewRuns,
  readReviewGate,
  readReviewWorkerTold,
  REVIEW_CLOSED_OUTPUT,
  setReviewWorkerTold
} from './reviewer-store'
import { installForkReviewResume } from './reviewer-resume'
import {
  removeRigFolders,
  rig
} from '../completion-contract/remote-owned-contract-rig.test-fixture'
import { CLEAN_REVIEWER_COMMAND } from './reviewer-proof.test-fixture'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { resetForkPauseAllWorkerWakesForTests } from '../pause-all/pause-all-worker-wakes'

const pidDirs: string[] = []
afterEach(() => {
  resetForkPauseAllWorkerWakesForTests()
  resetForkPauseAllCacheForTests()
  removeRigFolders()
  for (const dir of pidDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const CLEAN = CLEAN_REVIEWER_COMMAND

type Rig = ReturnType<typeof rig>

function setReviewer(r: Rig, command: string): void {
  Object.assign(r.serverRuntime.parts.host.requireStore().getSettings(), {
    forkReviewerClaudeCommand: command,
    forkReviewerCodexCommand: command
  })
}

/** A reviewer that runs until it is killed, and says where it runs. */
function hangingReviewer(r: Rig): string {
  const dir = mkdtempSync(join(tmpdir(), 'review-pid-'))
  pidDirs.push(dir)
  const pidFile = join(dir, 'pid')
  setReviewer(r, `sh -c 'echo $$ > ${pidFile}; exec sleep 60'`)
  return pidFile
}

function mailTo(r: Rig, dispatchId: string): { subject: string; body: string }[] {
  return r.serverDb.db
    .prepare('SELECT subject, body FROM messages WHERE to_handle = ? ORDER BY rowid')
    .all(`dispatch:${dispatchId}`) as { subject: string; body: string }[]
}

/** Orca on the server closes while the reviewer runs, and starts again. */
async function closeAndStart(r: Rig, pidFile: string, nextReviewer: string): Promise<void> {
  const before = r.restartServer()
  before.close()
  process.kill(Number(readFileSync(pidFile, 'utf8').trim()), 'SIGKILL')
  rmSync(pidFile, { force: true })
  setReviewer(r, nextReviewer)
  await installForkReviewResume(r.serverRuntime, r.serverDb, 0)
}

async function reviewRunningOnServer() {
  const r = rig({ git: true, peerRun: true, serverDbFile: true })
  const pidFile = hangingReviewer(r)
  const taskId = await r.taskCreate({ forkReview: true })
  const started = await r.startOnHome({ task: taskId })
  r.serverDb.workerDispatches.markWorkerDispatchReady(started.dispatchId)
  expect(await r.workerDone(started.dispatchId)).toMatchObject({
    kind: 'answer',
    receipt: { lifecycle: { code: 'review_pending' } }
  })
  await expect.poll(() => existsSync(pidFile)).toBe(true)
  expect(listReviewRuns(r.serverDb, taskId).map((run) => run.status)).toEqual(['running'])
  return { r, taskId, dispatchId: started.dispatchId, pidFile }
}

describe('a review Orca closed during (BAD-1530)', () => {
  it('reviews the same head again when Orca starts, and the worker gets the result', async () => {
    const { r, taskId, dispatchId, pidFile } = await reviewRunningOnServer()

    await closeAndStart(r, pidFile, CLEAN)

    await expect.poll(() => readReviewWorkerTold(r.serverDb, taskId)).toBe('mailed')
    const runs = listReviewRuns(r.serverDb, taskId)
    expect(runs.map((run) => [run.status, run.output])).toEqual([
      ['error', REVIEW_CLOSED_OUTPUT],
      ['clean', expect.any(String)]
    ])
    expect(runs[1]!.headSha).toBe(runs[0]!.headSha)
    const mail = mailTo(r, dispatchId)
    expect(mail).toHaveLength(1)
    expect(mail[0]!.body).toContain('found nothing that must change')

    // The worker reports again and the Task settles on the clean review.
    const again = await r.workerDone(dispatchId)
    expect(again.kind).toBe('carry-on')
  })

  it('tells the worker the reviewer failed when Orca closes during the rerun too', async () => {
    const { r, taskId, dispatchId, pidFile } = await reviewRunningOnServer()

    // The rerun hangs as well, and Orca closes again during it.
    await closeAndStart(r, pidFile, `sh -c 'echo $$ > ${pidFile}; exec sleep 60'`)
    await expect.poll(() => existsSync(pidFile)).toBe(true)
    expect(listReviewRuns(r.serverDb, taskId).map((run) => run.status)).toEqual([
      'error',
      'running'
    ])
    await closeAndStart(r, pidFile, CLEAN)

    await expect.poll(() => readReviewWorkerTold(r.serverDb, taskId)).toBe('mailed')
    // No third run: the head used its error runs, so the coordinator decides.
    expect(listReviewRuns(r.serverDb, taskId).map((run) => run.status)).toEqual(['error', 'error'])
    expect(readReviewGate(r.serverDb, taskId)?.escalated).toBe(true)
    const mail = mailTo(r, dispatchId)
    expect(mail).toHaveLength(1)
    expect(mail[0]!.body).toContain('Wait for the coordinator to settle the Task')
    expect(mail[0]!.body).toContain(REVIEW_CLOSED_OUTPUT)
  })

  it('sends a finished result the worker was never told, without reviewing again', async () => {
    const { r, taskId, dispatchId, pidFile } = await reviewRunningOnServer()
    await closeAndStart(r, pidFile, CLEAN)
    await expect.poll(() => readReviewWorkerTold(r.serverDb, taskId)).toBe('mailed')
    // Orca closed again while that letter was on its way: nothing recorded that it was told.
    setReviewWorkerTold(r.serverDb, taskId, null)
    r.restartServer().close()

    await installForkReviewResume(r.serverRuntime, r.serverDb, 0)

    expect(readReviewWorkerTold(r.serverDb, taskId)).toBe('mailed')
    expect(listReviewRuns(r.serverDb, taskId).map((run) => run.status)).toEqual(['error', 'clean'])
    const mail = mailTo(r, dispatchId)
    expect(mail).toHaveLength(2)
    expect(mail[1]!.body).toContain('found nothing that must change')
  })

  it('leaves a settled worker alone', async () => {
    const { r, taskId, dispatchId, pidFile } = await reviewRunningOnServer()
    r.serverDb.workerStops.beginWorkerStop(dispatchId, 'epoch-test')
    r.serverDb.workerStops.settleWorkerStop(dispatchId)

    await closeAndStart(r, pidFile, CLEAN)

    expect(listReviewRuns(r.serverDb, taskId).map((run) => run.status)).toEqual(['error'])
    expect(readReviewWorkerTold(r.serverDb, taskId)).toBeNull()
    expect(mailTo(r, dispatchId)).toEqual([])
  })

  it('starts no reviewer under Pause all, and resumes the review once at resume-all (BAD-1687)', async () => {
    const { r, taskId, dispatchId, pidFile } = await reviewRunningOnServer()
    const data = mkdtempSync(join(tmpdir(), 'review-pause-'))
    pidDirs.push(data)
    installFakeAppEnvironment({ getPath: () => data })
    resetForkPauseAllCacheForTests()
    await writeForkPauseAll(true, { by: 'test' })

    await closeAndStart(r, pidFile, CLEAN)

    expect(listReviewRuns(r.serverDb, taskId).map((run) => run.status)).toEqual(['error'])
    expect(readReviewWorkerTold(r.serverDb, taskId)).toBeNull()
    expect(mailTo(r, dispatchId)).toEqual([])

    await writeForkPauseAll(false, { by: 'test' })
    await expect.poll(() => readReviewWorkerTold(r.serverDb, taskId)).toBe('mailed')
    expect(listReviewRuns(r.serverDb, taskId).map((run) => run.status)).toEqual(['error', 'clean'])
    expect(mailTo(r, dispatchId)).toHaveLength(1)
  })
})
