// Fork (BAD-1227, BAD-1246): what a host that holds an update install for busy agents waits on,
// in the words the phone's Update Orca sheet and the desktop's server row both show.
import type { RemoteServerUpdateInstallWait } from '../host-catalog/remote-server-update'

/** The phone's and the desktop's translate: a key, its English fallback and interpolation values. */
export type InstallWaitingTranslate = (
  key: string,
  fallback: string,
  options?: { count?: number; what?: string; names?: string }
) => string

export function installWaitingLine(
  waiting: RemoteServerUpdateInstallWait,
  t: InstallWaitingTranslate
): string {
  const parts: string[] = []
  if (waiting.chats > 0) {
    parts.push(
      waiting.chats === 1
        ? t('fork.hostUpdates.waitChats_one', '{{count}} chat', { count: waiting.chats })
        : t('fork.hostUpdates.waitChats_other', '{{count}} chats', { count: waiting.chats })
    )
  }
  if (waiting.terminals > 0) {
    parts.push(
      waiting.terminals === 1
        ? t('fork.hostUpdates.waitTerminals_one', '{{count}} terminal agent', {
            count: waiting.terminals
          })
        : t('fork.hostUpdates.waitTerminals_other', '{{count}} terminal agents', {
            count: waiting.terminals
          })
    )
  }
  const what = parts.join(', ')
  const names = waiting.names.length > 0 ? ` (${waiting.names.join(', ')})` : ''
  return t(
    'fork.hostUpdates.installWaiting',
    'Waiting for {{what}}{{names}} to finish. Orca restarts by itself once they do.',
    { what, names }
  )
}
