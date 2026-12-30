// Fork BAD-2261: an answer or cancel the host refused says so when its question is over.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { forkQuestionTakesKeys } from '#shared/fork/question-takes-keys'

/** The card may be gone by now, so this is a toast. Any other refusal leaves the card to try again. */
export function forkNoticeQuestionOver(paneKey: string, request: string): void {
  const status = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
  if (status && !forkQuestionTakesKeys([status], request)) {
    toast.message(translate('fork.questionOver', 'This question is over. Nothing was sent.'))
  }
}
