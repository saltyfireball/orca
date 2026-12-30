// BAD-1856 (FORK.md "Approval cards show hidden characters"): the phone's approval card says when its
// text holds hidden or direction-changing characters, which it draws as [U+XXXX] marks.
import { Text } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { type } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export function MobileForkApprovalHiddenWarning({ count }: { count: number }): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <Text
      testID="fork-approval-hidden-characters"
      style={{ ...type.rowSubtitle, color: colors.statusAmberText }}
    >
      {t(
        'fork.approvalHidden.warning',
        'Holds {{count}} hidden or direction-changing characters, shown as [U+...]. Read the request with care.',
        { count }
      )}
    </Text>
  )
}

/** BAD-2241: part of the request is not in the card at all, not even behind Show more. */
export function MobileForkApprovalMissing({ count }: { count: number }): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <Text
      testID="fork-approval-missing"
      style={{ ...type.rowSubtitle, color: colors.statusAmberText }}
    >
      {t(
        'fork.approvalCut.missing',
        '{{count}} characters of this request are too many to show here.',
        { count }
      )}
    </Text>
  )
}

/** The Show all label of a cut command: how much the preview leaves out. */
export function mobileForkShowAllLabel(
  t: ReturnType<typeof useMobileTranslation>,
  cut: { characters: number; lines: number } | null,
  missing = false
): string {
  if (missing) {
    return t('fork.approvalCut.showMore', 'Show more')
  }
  return cut
    ? t('fork.approvalHidden.showAllCut', 'Show all ({{characters}} more characters)', {
        characters: cut.characters
      })
    : t('chat.permission.showAll', 'Show all')
}
