// Blackfish first (BAD-1950, BAD-1953, FORK.md "Blackfish first in About and Help"): Settings >
// General's About Blackfish card. Blackfish and its version, who makes it with the maker's website
// (build defines; unset shows neither), Blackfish's GitHub and issue page, then one small
// Acknowledgements and Licenses link that opens the bundled notices (Orca's MIT notice first), the
// one place the card credits Orca (BAD-1985).
import type React from 'react'
import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SettingsRow } from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  forkBrandCompany,
  forkBrandCompanyUrl,
  FORK_BRAND_NAME,
  FORK_UPSTREAM_CREDIT
} from '../../../../shared/fork/brand/fork-brand'
import { FORK_LINKS, FORK_REPO } from '../../../../shared/fork/brand/fork-links'

function open(url: string): void {
  openAppHttpLink(url)
}

/** The bundled notices; where there are none (the web client), Orca's license page. */
async function openAcknowledgements(): Promise<void> {
  const result = await window.api.forkThirdPartyNotices?.open().catch(() => null)
  if (!result?.ok) {
    open(FORK_UPSTREAM_CREDIT.licenseUrl)
  }
}

function LinkButton({ url, label }: { url: string; label: string }): React.JSX.Element {
  return (
    <Button size="sm" variant="outline" onClick={() => open(url)}>
      <ExternalLink />
      {label}
    </Button>
  )
}

export function ForkAboutCredits(): React.JSX.Element {
  const t = useTranslate()
  const company = forkBrandCompany()
  const website = forkBrandCompanyUrl()
  const [version, setVersion] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    void window.api.updater
      .getVersion()
      .then((value) => {
        if (!cancelled) {
          setVersion(value)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <SettingsGroup title={t('fork.about.title', 'About {{product}}', { product: FORK_BRAND_NAME })}>
      <SettingsRow
        label={FORK_BRAND_NAME}
        description={
          version ? t('fork.about.version', 'Version {{version}}', { version }) : undefined
        }
        control={null}
      />
      {company ? (
        <SettingsRow
          label={t('fork.about.byMaker', 'by {{company}}', { company })}
          description={website ?? undefined}
          control={
            website ? <LinkButton url={website} label={t('fork.about.website', 'Website')} /> : null
          }
        />
      ) : null}
      <SettingsRow
        label={t('fork.about.github', '{{product}} on GitHub', { product: FORK_BRAND_NAME })}
        description={FORK_REPO}
        control={
          <div className="flex gap-2">
            <LinkButton url={FORK_LINKS.github} label={t('fork.about.githubButton', 'GitHub')} />
            <LinkButton
              url={FORK_LINKS.newIssue}
              label={t('fork.about.reportIssue', 'Report an Issue')}
            />
          </div>
        }
      />
      <div className="px-5 pb-3">
        <button
          type="button"
          className="text-xs text-muted-foreground underline-offset-2 hover:underline"
          onClick={() => void openAcknowledgements()}
        >
          {t('fork.about.acknowledgements', 'Acknowledgements and Licenses')}
        </button>
      </div>
    </SettingsGroup>
  )
}
