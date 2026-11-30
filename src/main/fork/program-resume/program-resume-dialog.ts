// BAD-1230: the confirm before an executable's first resume in a pane. It shows the exact line that
// will be typed; Don't run is the default, and the yes is remembered for that executable only.
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import type { ProgramResumeOffer } from './program-resume-service'

type ShowMessageBox = (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>

const RUN_BUTTON = 0
const SKIP_BUTTON = 1

export async function askProgramResume(
  showMessageBox: ShowMessageBox,
  offer: ProgramResumeOffer
): Promise<boolean> {
  const { response } = await showMessageBox({
    type: 'question',
    buttons: [
      translateMain('fork.programResume.run', 'Run'),
      translateMain('fork.programResume.skip', "Don't Run")
    ],
    defaultId: SKIP_BUTTON,
    cancelId: SKIP_BUTTON,
    noLink: true,
    title: translateMain('fork.programResume.title', 'Resume a program'),
    message: translateMain(
      'fork.programResume.message',
      'A program in a terminal pane asked to be started again after the restart.'
    ),
    detail: `${offer.line}\n\n${translateMain(
      'fork.programResume.detail',
      'The program announced this command itself. Run types exactly this line into the pane, and later restarts run {{executable}} without asking again.',
      { executable: offer.argv[0] }
    )}`
  })
  return response === RUN_BUTTON
}
