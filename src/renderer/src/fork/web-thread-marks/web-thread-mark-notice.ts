// BAD-2337 (FORK.md): a server's web page keeps its Done marks on the server, by the thread's session.
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'

/** A terminal whose agent has reported no session has no name there, so its mark lasts as long as the page. */
export function forkTellMarkEndsWithPage(thread: {
  chat: string | null
  provider: string | null
}): void {
  if (isWebClientLocation() && !thread.chat && !thread.provider) {
    toast(translate('fork.webThreadMarks.title', 'Done is kept only until this page reloads'), {
      description: translate(
        'fork.webThreadMarks.why',
        'This agent has not reported its session to the server yet.'
      )
    })
  }
}
