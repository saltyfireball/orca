// BAD-2233 (FORK.md "Turn checkpoints"): the desktop's question about files the agent may not have
// made, on the phone. They stay unless the person turns the switch on, having seen each name.
import { StyleSheet, Text, View } from 'react-native'
import {
  forkRewindShownName,
  type ForkRewindUnsureFile
} from '../../../../../src/shared/fork/rewind-hand-made'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { MobileSwitch } from '../../controls/MobileSwitch'

export function ForkMobileRewindUnsureFiles({
  files,
  more,
  agreed,
  onAgreedChange
}: {
  files: readonly ForkRewindUnsureFile[]
  more: number
  agreed: boolean
  onAgreedChange: (agreed: boolean) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const agreeLabel = t('fork.rewindHandMade.agree', 'Rewind the files listed here too')
  return (
    <View style={styles.card}>
      <Text style={styles.title}>
        {t(
          'fork.rewindHandMade.title',
          "Orca can't tell that the agent made or changed these files"
        )}
      </Text>
      {files.map((file) => (
        <Text key={file.path} style={styles.note}>
          <Text style={styles.name}>{forkRewindShownName(file.path)}</Text>
          {'  '}
          {file.deletes
            ? t('fork.rewindHandMade.deletes', 'would be deleted')
            : t('fork.rewindHandMade.changes', 'would lose its changes')}
        </Text>
      ))}
      {more > 0 ? (
        <Text style={styles.note}>
          {t('fork.rewindHandMade.more', '+{{count}} more, which are kept', { count: more })}
        </Text>
      ) : null}
      <View style={styles.agree}>
        <Text style={[styles.title, styles.agreeLabel]}>{agreeLabel}</Text>
        <MobileSwitch
          value={agreed}
          onValueChange={onAgreedChange}
          accessibilityLabel={agreeLabel}
        />
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    gap: spacing.xs,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.control,
    backgroundColor: colors.sheetGroup,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  title: {
    ...type.button,
    color: colors.textPrimary
  },
  note: {
    ...type.footnote,
    color: colors.textSecondary
  },
  name: {
    color: colors.textPrimary
  },
  agree: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.xs
  },
  agreeLabel: {
    flex: 1
  }
}))
