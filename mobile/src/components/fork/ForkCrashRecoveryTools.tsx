// Fork (BAD-1993): what the error screen and safe mode offer when a screen keeps crashing. Copy
// report puts the phone's crash records on the clipboard; Forget removes a paired computer whose
// data may be the cause; Connection log opens the log when the app shell is still up. None of it
// needs a host connection, so it works while every screen crashes.
import { useCallback, useEffect, useState } from 'react'
import { Alert, Platform, Pressable, Text, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import Constants from 'expo-constants'
import { loadHosts, removeHost } from '../../host-catalog/host-store'
import type { HostProfile } from '../../host-catalog/host-profile'
import { connectionLogStore } from '../../diagnostics/connection/persisted-connection-log-store'
import { readHydratedConnectionLog } from '../../diagnostics/connection-diagnostics-screen-data'
import { NATIVE_APP_LOG_ID } from '../../diagnostics/native-render-log'
import { crashReportText } from '../../fork/crash-safety/crash-report-text'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

type ForkCrashRecoveryToolsProps = {
  safeMode: boolean
  /** Opens the Connection log; absent when the app shell itself is down. */
  onConnectionLog?: () => void
}

function hostLabel(host: HostProfile): string {
  return host.personalName?.trim() || host.name
}

export function ForkCrashRecoveryTools({ safeMode, onConnectionLog }: ForkCrashRecoveryToolsProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [hosts, setHosts] = useState<HostProfile[] | null>(null)
  const [copied, setCopied] = useState(false)

  const refreshHosts = useCallback(() => {
    loadHosts().then(setHosts, () => setHosts([]))
  }, [])
  useEffect(refreshHosts, [refreshHosts])

  const copyReport = async () => {
    const appLog = await readHydratedConnectionLog(connectionLogStore, NATIVE_APP_LOG_ID).catch(
      () => []
    )
    const text = crashReportText(
      {
        appVersion: Constants.expoConfig?.version ?? null,
        buildNumber: Constants.expoConfig?.ios?.buildNumber ?? null,
        platform: `${Platform.OS} ${Platform.Version ?? ''}`.trim(),
        pairedComputers: hosts?.length ?? null,
        safeMode,
        now: Date.now()
      },
      appLog
    )
    try {
      await Clipboard.setStringAsync(text)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const forget = (host: HostProfile) => {
    Alert.alert(
      t('fork.crashRecovery.forgetTitle', 'Forget {{name}}?', { name: hostLabel(host) }),
      t(
        'fork.crashRecovery.forgetMessage',
        'This phone unpairs from it. Pair again from that computer to use it here.'
      ),
      [
        { text: t('fork.crashRecovery.cancel', 'Cancel'), style: 'cancel' },
        {
          text: t('fork.crashRecovery.forget', 'Forget'),
          style: 'destructive',
          onPress: () => {
            removeHost(host.id).then(refreshHosts, refreshHosts)
          }
        }
      ]
    )
  }

  return (
    <View style={styles.tools}>
      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [styles.toolButton, pressed && pressedStyle]}
        onPress={() => void copyReport()}
      >
        <Text style={styles.toolText}>
          {copied
            ? t('fork.crashRecovery.copied', 'Report copied')
            : t('fork.crashRecovery.copyReport', 'Copy report')}
        </Text>
      </Pressable>
      {onConnectionLog ? (
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.toolButton, pressed && pressedStyle]}
          onPress={onConnectionLog}
        >
          <Text style={styles.toolText}>
            {t('fork.crashRecovery.connectionLog', 'Connection log')}
          </Text>
        </Pressable>
      ) : null}
      {hosts && hosts.length > 0 ? (
        <View style={styles.hosts}>
          <Text style={styles.hostsHeading}>
            {t(
              'fork.crashRecovery.hostsHeading',
              'If one computer causes this, forget it here and pair it again later.'
            )}
          </Text>
          {hosts.map((host) => (
            <View key={host.id} style={styles.hostRow}>
              <Text style={styles.hostName} numberOfLines={1}>
                {hostLabel(host)}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('fork.crashRecovery.forgetLabel', 'Forget {{name}}', {
                  name: hostLabel(host)
                })}
                style={({ pressed }) => [styles.forgetButton, pressed && pressedStyle]}
                onPress={() => forget(host)}
              >
                <Text style={styles.forgetText}>{t('fork.crashRecovery.forget', 'Forget')}</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  tools: { gap: spacing.sm, marginTop: spacing.md },
  toolButton: {
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
    alignItems: 'center'
  },
  toolText: { ...type.rowTitle, color: colors.textPrimary },
  hosts: { gap: spacing.xs, marginTop: spacing.md },
  hostsHeading: {
    ...type.footnote,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xs
  },
  hostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs
  },
  hostName: { ...type.rowTitle, flex: 1, color: colors.textPrimary },
  forgetButton: { paddingVertical: spacing.xs, paddingHorizontal: spacing.md },
  forgetText: { ...type.buttonCompact, color: colors.statusRed }
}))
