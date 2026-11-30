// Fork (BAD-1227): the computer accepted Restart Orca but holds it until its busy agents finish,
// then restarts by itself. The sheet says so and names what it waits on, instead of a restart
// spinner that would run out while the agents work.
import { Text } from 'react-native'
import type { RemoteServerUpdateInstallWait } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import { installWaitingLine } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-install-waiting-line'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'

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
