// Fork (BAD-1227): the computer accepted Restart Orca but holds it until its busy agents finish,
// then restarts by itself. The sheet says so and names what it waits on, instead of a restart
// spinner that would run out while the agents work.
import { Text } from 'react-native'
import type { RemoteServerUpdateInstallWait } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'

export function installWaitingLine(waiting: RemoteServerUpdateInstallWait, t: Translate): string {
  const parts: string[] = []
  if (waiting.chats > 0) {
    parts.push(
      waiting.chats === 1
        ? t('host.updates.waitChats_one', '{{count}} chat', { count: waiting.chats })
        : t('host.updates.waitChats_other', '{{count}} chats', { count: waiting.chats })
    )
  }
  if (waiting.terminals > 0) {
    parts.push(
      waiting.terminals === 1
        ? t('host.updates.waitTerminals_one', '{{count}} terminal agent', {
            count: waiting.terminals
          })
        : t('host.updates.waitTerminals_other', '{{count}} terminal agents', {
            count: waiting.terminals
          })
    )
  }
  const what = parts.join(', ')
  const names = waiting.names.length > 0 ? ` (${waiting.names.join(', ')})` : ''
  return t(
    'host.updates.installWaiting',
    'Waiting for {{what}}{{names}} to finish. Orca restarts by itself once they do.',
    { what, names }
  )
}

export function HostOrcaInstallWaitingNote(props: {
  waiting: RemoteServerUpdateInstallWait | undefined
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  if (!props.waiting) {
    return null
  }
  return <Text style={styles.note}>{installWaitingLine(props.waiting, t)}</Text>
}

const stylesSheet = themedStyleSheet((colors) => ({
  note: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textPrimary
  }
}))
