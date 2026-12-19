// Fork (BAD-1993): the launch after repeated crashing launches. Nothing below the root layout mounts,
// so no computer is dialed and no stored host data is drawn; the owner copies the crash report,
// forgets a computer, or starts normally.
import { useEffect, useState } from 'react'
import { Pressable, ScrollView, Text } from 'react-native'
import * as SplashScreen from 'expo-splash-screen'
import { launchCrashStreak } from '../../fork/crash-safety/launch-crash-streak'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { ForkCrashRecoveryTools } from './ForkCrashRecoveryTools'

export function ForkSafeModeScreen({ onStartNormally }: { onStartNormally: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [starting, setStarting] = useState(false)

  useEffect(() => {
    void SplashScreen.hideAsync().catch(() => {})
  }, [])

  const start = () => {
    if (starting) {
      return
    }
    setStarting(true)
    // Started by hand: a crash on this launch counts from one again.
    void launchCrashStreak
      .reset()
      .catch(() => {})
      .finally(onStartNormally)
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <Text style={styles.title}>{t('fork.safeMode.title', 'Safe mode')}</Text>
      <Text style={styles.body}>
        {t(
          'fork.safeMode.body',
          'Blackfish crashed as it opened, more than once, so it has not connected to any computer this time.'
        )}
      </Text>
      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [styles.startButton, pressed && pressedStyle]}
        onPress={start}
      >
        <Text style={styles.startText}>{t('fork.safeMode.start', 'Start normally')}</Text>
      </Pressable>
      <ForkCrashRecoveryTools safeMode />
    </ScrollView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  scroll: { flex: 1, backgroundColor: colors.bgBase },
  container: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.md
  },
  title: { ...type.detailTitle, color: colors.textPrimary, textAlign: 'center' },
  body: { ...type.body, color: colors.textSecondary, textAlign: 'center' },
  startButton: {
    backgroundColor: colors.surfaceBright,
    borderRadius: radii.control,
    padding: spacing.md,
    alignItems: 'center'
  },
  startText: { ...type.button, color: colors.bgBase }
}))
