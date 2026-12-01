import type { MessageBoxOptions } from 'electron'
import { describe, expect, it } from 'vitest'
import { programResumeLine } from './program-resume-command'
import { askProgramResume } from './program-resume-dialog'

describe('the Program Resume confirm', () => {
  it('shows the program, the folder and the pane on their own lines before the full line', async () => {
    const argv = ['pi', '--session', 'x'.repeat(400)]
    const cwd = '/work/demo project'
    const line = programResumeLine(argv, cwd)!
    let shown: MessageBoxOptions | undefined
    const answer = await askProgramResume(
      async (options) => {
        shown = options
        return { response: 1, checkboxChecked: false }
      },
      { paneKey: 'tab-1:leaf-1', ptyId: 'pty-1', argv, cwd, pane: 'demo-shop - Terminal 2', line }
    )
    expect(answer).toBe(false)
    expect(shown?.defaultId).toBe(1)
    expect(shown?.detail?.split('\n').slice(0, 5)).toEqual([
      'Program: pi',
      'Folder: /work/demo project',
      'Pane: demo-shop - Terminal 2',
      '',
      line
    ])
  })
})
