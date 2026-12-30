// BAD-2277 (FORK.md "Marks keep the order of the lines"): the process each marked pane is rooted at,
// kept with its marks. After a restart the host answers calls before it has registered the surviving
// panes; until then this tells which pane a caller runs in.
// Keep electron out of this file: orcad loads it.
import { forkHeldProcessRuns, forkProcessStart, type HeldProcess } from './pane-process-snapshot'

const shells = new Map<string, HeldProcess>()

/** Takes over the shells a record of an earlier run names. */
export function forkKeepShells(records: Record<string, { shell?: HeldProcess }>): void {
  for (const [ptyId, { shell }] of Object.entries(records)) {
    if (shell) {
      shells.set(ptyId, shell)
    }
  }
}

/** The shell to keep for a pane registered at process `root` (null: not registered now). */
export async function forkShellToKeep(
  ptyId: string,
  root: number | null
): Promise<HeldProcess | undefined> {
  if (root !== null && shells.get(ptyId)?.pid !== root) {
    const started = await forkProcessStart(root)
    if (started === null) {
      return undefined
    }
    shells.set(ptyId, { pid: root, started })
  }
  return shells.get(ptyId)
}

/** The pane whose kept shell runs as `pid` now. */
export async function forkPaneOfShell(pid: number): Promise<string | undefined> {
  for (const [ptyId, shell] of shells) {
    if (shell.pid === pid && (await forkHeldProcessRuns(shell))) {
      return ptyId
    }
  }
  return undefined
}

export function forkForgetShell(ptyId: string): void {
  shells.delete(ptyId)
}

/** Tests only. */
export function forkForgetAllShells(): void {
  shells.clear()
}
