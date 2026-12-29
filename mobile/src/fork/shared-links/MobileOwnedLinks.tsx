// Shared links' artifact and skill groups on the phone (FORK.md, BAD-2164): read and copy only;
// stopping one is done on the computer.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react-native'
import { botShareDate } from '../../bots/sharing/bot-share-copy'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { ListRow } from '../../components/list/ListGroup'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import type { Translate } from '../../i18n/mobile-i18n'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  readArtifactLinks,
  readSkillLinks,
  type OwnedLinksPage,
  type OwnedLinksProblem,
  type ReadOwnedLinks
} from './owned-links'

type Kind = 'artifacts' | 'skills'

const READ: Record<Kind, ReadOwnedLinks> = { artifacts: readArtifactLinks, skills: readSkillLinks }

function problemText(problem: OwnedLinksProblem, kind: Kind, t: Translate): string {
  switch (problem) {
    case 'sign-in':
      return t('fork.sharedLinks.signIn', 'Sign in to the account on the computer to see these.')
    case 'off':
      return t(
        'fork.sharedLinks.artifactsOff',
        'Publishing artifacts is off on the computer. Links published before may still work; its Settings › Shared links lists them.'
      )
    case 'update':
      return t('fork.sharedLinks.update', 'Update the app on the computer to see these here.')
    case 'failed':
      return kind === 'artifacts'
        ? t('fork.sharedLinks.artifactsFailed', 'Couldn’t load the artifact links.')
        : t('fork.sharedLinks.skillsFailed', 'Couldn’t load the skill links.')
  }
}

function OwnedLinks(props: {
  kind: Kind
  client: RpcClient | null
  showToast: (message: string, durationMs?: number) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const clipboard = useClipboardWriter()
  const { client, kind } = props
  const [page, setPage] = useState<OwnedLinksPage | null>(null)
  const [problem, setProblem] = useState<OwnedLinksProblem | null>(null)
  const [loading, setLoading] = useState(false)
  // A reply for a client or a read that was replaced is dropped.
  const latest = useRef(0)

  const load = useCallback(
    async (after: OwnedLinksPage | null) => {
      if (!client) {
        return
      }
      const read = ++latest.current
      setProblem(null)
      setLoading(true)
      const result = await READ[kind](client, after?.nextCursor)
      if (read !== latest.current) {
        return
      }
      setLoading(false)
      if (!result.ok) {
        setProblem(result.problem)
        return
      }
      const known = new Set(after?.links.map((link) => link.url))
      setPage({
        links: [...(after?.links ?? []), ...result.links.filter((link) => !known.has(link.url))],
        unreadable: (after?.unreadable ?? 0) + result.unreadable,
        ...(result.nextCursor ? { nextCursor: result.nextCursor } : {})
      })
    },
    [client, kind]
  )
  useEffect(() => {
    void load(null)
    return () => {
      latest.current += 1
    }
  }, [load])

  const copy = (url: string) =>
    void clipboard.writeText(url).then(
      () => props.showToast(t('bots.share.linkCopied', 'Link copied')),
      () => props.showToast(t('bots.share.copyFailed', 'Couldn’t copy the link'))
    )
  const links = page?.links ?? []
  const retry = problem === 'failed' || problem === 'sign-in'

  return (
    <>
      <SettingsSection
        title={
          kind === 'artifacts'
            ? t('fork.sharedLinks.artifacts', 'Artifacts')
            : t('fork.sharedLinks.skills', 'Skills')
        }
      >
        {links.map((link) => (
          <ListRow
            key={link.url}
            title={link.name}
            subtitle={link.url.replace(/^https:\/\//, '')}
            subtitleMono
            subtitleLines={1}
            value={botShareDate(link.at, intlLocale)}
            accessory={
              <NavBarButton
                icon={Copy}
                accessibilityLabel={t('fork.sharedLinks.copy', 'Copy the link of {{name}}', {
                  name: link.name
                })}
                onPress={() => copy(link.url)}
              />
            }
          />
        ))}
        {loading || (!page && !problem) ? (
          <ListRow
            leading={<LoadingSpinner size={18} color={colors.textMuted} />}
            title={t('bots.share.loadingLinks', 'Loading shared links…')}
          />
        ) : problem ? (
          retry ? (
            <ListRow title={t('common.retry', 'Retry')} onPress={() => void load(page)} />
          ) : null
        ) : page?.nextCursor ? (
          <ListRow
            title={t('fork.sharedLinks.loadMore', 'Load more')}
            onPress={() => void load(page)}
          />
        ) : links.length === 0 && page?.unreadable === 0 ? (
          <ListRow
            title={
              kind === 'artifacts'
                ? t('fork.sharedLinks.noArtifacts', 'No published artifacts.')
                : t('fork.sharedLinks.noSkills', 'No skill links.')
            }
          />
        ) : null}
      </SettingsSection>
      {problem ? <SettingsNote error>{problemText(problem, kind, t)}</SettingsNote> : null}
      {page && page.unreadable > 0 ? (
        <SettingsNote error>
          {t(
            'fork.sharedLinks.unreadable',
            'Some links here can’t be shown by this version of the app.'
          )}
        </SettingsNote>
      ) : null}
    </>
  )
}

export function MobileOwnedLinks(props: {
  client: RpcClient | null
  showToast: (message: string, durationMs?: number) => void
}) {
  return (
    <>
      <OwnedLinks {...props} kind="skills" />
      <OwnedLinks {...props} kind="artifacts" />
    </>
  )
}
