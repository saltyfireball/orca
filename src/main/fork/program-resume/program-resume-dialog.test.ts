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
        return { response: 0, checkboxChecked: false }
      },
      {
        paneKey: 'tab-1:leaf-1',
        ptyId: 'pty-1',
        argv,
        cwd,
        pane: 'demo-shop - Terminal 2',
        line,
        remembers: true
      }
    )
    expect(answer).toBe(false)
    expect(shown?.defaultId).toBe(0)
    expect(shown?.cancelId).toBe(0)
    expect(shown?.buttons).toEqual(["Don't Run", 'Run'])
    expect(shown?.detail?.split('\n').slice(0, 5)).toEqual([
      'Program: pi',
      'Folder: /work/demo project',
      'Pane: demo-shop - Terminal 2',
      '',
      line
    ])
  })

  // BAD-2056: a box that lost its options shows Electron's lone OK, which answers 0.
  it('runs nothing when the box answers 0, and runs on the Run button only', async () => {
    const offer = {
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      argv: ['pi'],
      cwd: '/work/demo',
      pane: null,
      line: programResumeLine(['pi'], '/work/demo')!,
      remembers: true
    }
    const press = (label: string) => async (options: MessageBoxOptions) => ({
      response: Math.max(0, (options.buttons ?? ['OK']).indexOf(label)),
      checkboxChecked: false
    })
    expect(
      await askProgramResume(async () => ({ response: 0, checkboxChecked: false }), offer)
    ).toBe(false)
    expect(await askProgramResume(press('OK'), offer)).toBe(false)
    expect(await askProgramResume(press("Don't Run"), offer)).toBe(false)
    expect(await askProgramResume(press('Run'), offer)).toBe(true)
  })
})
