// BAD-1230: the confirm before a command's first resume in a pane. It shows the program, the folder
// and the pane on their own lines, then the exact line that will be typed; Don't run is the default,
// and the yes is remembered for that executable, the shape of its other arguments (a new session id
// does not ask again, BAD-1336), its cwd and its file's content (BAD-2106) only. BAD-2056: Don't Run is button 0, as BAD-2045 made
// Don't Allow, so a box that lost its options (Electron then shows one OK, response 0) runs nothing.
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import type { ProgramResumeOffer } from './program-resume-types'

type ShowMessageBox = (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>

const SKIP_BUTTON = 0
const RUN_BUTTON = 1

export async function askProgramResume(
  showMessageBox: ShowMessageBox,
  offer: ProgramResumeOffer
): Promise<boolean> {
  const { response } = await showMessageBox({
    type: 'question',
    buttons: [
      translateMain('fork.programResume.skip', "Don't Run"),
      translateMain('fork.programResume.run', 'Run')
    ],
    defaultId: SKIP_BUTTON,
    cancelId: SKIP_BUTTON,
    noLink: true,
    title: translateMain('fork.programResume.title', 'Resume a program'),
    message: translateMain(
      'fork.programResume.message',
      'A program in a terminal pane asked to be started again after the restart.'
    ),
    detail: programResumeDetail(offer)
  })
  return response === RUN_BUTTON
}

/** The program, the folder and the pane on their own lines first, so a long line cannot hide them. */
export function programResumeDetail(offer: ProgramResumeOffer): string {
  const program = translateMain('fork.programResume.program', 'Program: {{executable}}', {
    executable: offer.argv[0]
  })
  const folder = translateMain('fork.programResume.folder', 'Folder: {{cwd}}', {
    cwd: offer.cwd ?? translateMain('fork.programResume.noFolder', "(the shell's current folder)")
  })
  const pane = offer.pane
    ? `\n${translateMain('fork.programResume.pane', 'Pane: {{pane}}', { pane: offer.pane })}`
    : ''
  const note = offer.remembers
    ? translateMain(
        'fork.programResume.detail',
        "The program announced this command itself. Run types exactly this line into the pane, and later restarts run this same command in this folder without asking again, also for another session, until the program's file changes."
      )
    : translateMain(
        'fork.programResume.detailOnce',
        'The program announced this command itself. Run types exactly this line into the pane this one time. The next restart asks again, because Orca cannot tell whether the files this command runs have changed.'
      )
  return `${program}\n${folder}${pane}\n\n${offer.line}\n\n${note}`
}
