// The owner's deputy (BAD-1505): the automation card says "Made by BOT for NAME" when the owner's
// deputy made or last re-aimed it.
import type { Translate } from '@/i18n/use-translate'
import type { Automation } from '../../../../shared/automations/automation-definition'
import { forkDeputyByLine } from '../../../../shared/fork/deputy'

export function automationDeputyProperties(
  automation: Pick<Automation, 'forkMaker'>,
  t: Translate
): { key: string; label: string; value: string; title?: string }[] {
  const maker = automation.forkMaker
  if (maker?.kind !== 'agent' || !maker.deputy || !maker.bot) {
    return []
  }
  return [
    {
      key: 'fork-deputy-maker',
      label: t('fork.deputy.madeBy', 'Made by'),
      value: forkDeputyByLine({ bot: maker.bot, ownerName: maker.deputy.ownerName }),
      title: maker.deputy.host
        ? t('fork.deputy.madeByFrom', 'Your deputy, from {{host}}, under the grant in Settings.', {
            host: maker.deputy.host
          })
        : t('fork.deputy.madeByHere', 'Your deputy, under the grant in Settings.')
    }
  ]
}
