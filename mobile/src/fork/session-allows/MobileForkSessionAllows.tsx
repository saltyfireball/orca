// BAD-2322 (FORK.md): the agent's own rules behind "Allow for this session", on the phone's cards.
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { FORK_SESSION_ALLOWS_LISTED } from '#shared/fork/session-allows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, type } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export function MobileForkSessionAllows({
  allows
}: {
  allows: readonly string[]
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [open, setOpen] = useState(false)
  const long = allows.length > FORK_SESSION_ALLOWS_LISTED
  const text = { ...type.rowSubtitle, color: colors.answerCardTextSecondary }
  return (
    <View testID="fork-session-allows">
      <Text style={text}>
        <Text style={{ color: colors.textPrimary, fontWeight: '600' }}>
          {t('fork.sessionAllows.lead', 'If allowed for this session:')}
        </Text>{' '}
        {allows.length === 0
          ? t('fork.sessionAllows.none', 'only this request. The agent gave no rule to keep.')
          : long
            ? t('fork.sessionAllows.rules', '{{count}} rules', { count: allows.length })
            : null}
      </Text>
      {!long || open
        ? allows.map((rule) => (
            <Text key={rule} selectable style={{ ...type.codeDense, color: colors.textPrimary }}>
              {rule}
            </Text>
          ))
        : null}
      {long ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((shown) => !shown)}
          style={({ pressed }) => [
            { minHeight: 44, justifyContent: 'center' },
            pressed && pressedStyle
          ]}
        >
          <Text style={{ ...type.buttonCompact, color: colors.answerCardTextSecondary }}>
            {open ? t('common.hideDetails', 'Hide details') : t('common.details', 'Details')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}
