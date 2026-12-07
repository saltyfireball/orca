// BAD-1548: Orca counts the files a review covers in the checkout, not from a listing the runner
// may cut to its tail.
import { describe, expect, it } from 'vitest'
import type { CheckRunner } from '../completion-contract/check-runner'
import { readChangedFileCount } from './reviewer-run'

function workspace(output: string, exitCode = 0) {
  const commands: string[] = []
  const runner: CheckRunner = async (_target, command) => {
    commands.push(command)
    return { exitCode, output, timedOut: false }
  }
  return { commands, workspace: { target: { cwd: '/w', connectionId: null }, git: true, runner } }
}

describe('readChangedFileCount (BAD-1548)', () => {
  const base = { ref: 'main', sha: 'abcdef1234567' }

  it('counts in the checkout and reads only the number', async () => {
    const w = workspace('   17\n')
    expect(await readChangedFileCount(w.workspace, base)).toBe(17)
    expect(w.commands).toEqual([
      'GIT_GRAFT_FILE=/dev/null/no-grafts git --no-replace-objects diff --name-only abcdef1234567 | wc -l'
    ])
  })

  it('has no count without a base or when the read fails', async () => {
    expect(await readChangedFileCount(workspace('3\n').workspace, null)).toBeNull()
    expect(
      await readChangedFileCount(workspace('fatal: bad revision', 128).workspace, base)
    ).toBeNull()
    expect(await readChangedFileCount(workspace('a.ts\nb.ts\n').workspace, base)).toBeNull()
  })
})
