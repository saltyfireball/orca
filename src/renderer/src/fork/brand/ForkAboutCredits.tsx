// Blackfish branding (BAD-1950, FORK.md "Blackfish everywhere the product is named"):
// Settings > General's About card is followed by who makes Blackfish and the credit to Orca, open
// source by Stably AI, with links to the project and its license.
import type React from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SettingsRow } from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import {
  forkBrandCompany,
  FORK_BRAND_NAME,
  FORK_UPSTREAM_CREDIT
} from '../../../../shared/fork/brand/fork-brand'

export function ForkAboutCredits(): React.JSX.Element {
  const t = useTranslate()
  const company = forkBrandCompany()
  const open = (url: string): void => {
    void window.api.shell.openUrl(url)
  }
  return (
    <SettingsGroup
      title={
        company
          ? t('fork.credits.title', '{{product}} by {{company}}', {
              product: FORK_BRAND_NAME,
              company
            })
          : FORK_BRAND_NAME
      }
    >
      <SettingsRow
        label={t('fork.credits.upstreamLabel', 'Built on {{upstream}}', {
          upstream: FORK_UPSTREAM_CREDIT.name
        })}
        description={t(
          'fork.credits.upstreamDescription',
          '{{upstream}} is open source by {{author}}, under the {{license}}.',
          {
            upstream: FORK_UPSTREAM_CREDIT.name,
            author: FORK_UPSTREAM_CREDIT.author,
            license: FORK_UPSTREAM_CREDIT.license
          }
        )}
        control={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => open(FORK_UPSTREAM_CREDIT.url)}>
              <ExternalLink />
              {t('fork.credits.project', 'Project')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => open(FORK_UPSTREAM_CREDIT.licenseUrl)}
            >
              <ExternalLink />
              {t('fork.credits.license', 'License')}
            </Button>
          </div>
        }
      />
    </SettingsGroup>
  )
}
