import { captureDescendantSnapshot } from '../../pty/process-retirement/pty-descendant-termination'
import { terminateDescendantSnapshotWithVerdict } from '../../pty/process-retirement/pty-descendant-exit-verification'

/** Ends a hung probe with everything it started: its launcher can exit and leave Codex behind.
 *  Windows already ends the tree inside `stop`. */
export async function forkStopHungCodexProbe(
  pid: number | undefined,
  stop: () => Promise<void>
): Promise<void> {
  // Read before the stop: once the launcher exits, nothing links its children to it.
  const tree = pid === undefined ? null : await captureDescendantSnapshot(pid).catch(() => null)
  await stop()
  if (tree && tree.descendants.length > 0) {
    await terminateDescendantSnapshotWithVerdict(tree, { requireIdentityBeforeSignal: true })
  }
}
