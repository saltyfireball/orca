// Settings > Shared links > Artifacts (FORK.md, BAD-2164): every artifact page the owner published,
// with a way to stop each one. The list and the stop are the Artifacts page's own.
import { Link2Off } from 'lucide-react'
import { ShareLinkCopyButton } from '@/components/bots/sharing/ShareLinkCopyButton'
import { artifactName, formatArtifactExpiry } from '@/components/artifacts/artifact-display-labels'
import { useArtifactDeletion } from '@/components/artifacts/use-artifact-deletion'
import { useArtifactPagination } from '@/components/artifacts/useArtifactPagination'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ArtifactListItem } from '#shared/artifacts/artifacts'

function ArtifactSharedLinkRow({
  item,
  disabled,
  onStop
}: {
  item: ArtifactListItem
  disabled: boolean
  onStop: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const name = artifactName(item)
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        <span className="block truncate font-mono text-[11px] text-muted-foreground">
          {item.shareUrl}
        </span>
      </span>
      <span className="shrink-0 text-[11px] text-muted-foreground">
        {formatArtifactExpiry(item.artifact.expiresAt, t, intlLocale)}
      </span>
      <ShareLinkCopyButton url={item.shareUrl} />
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled}
        aria-label={t('fork.sharedLinks.stopArtifact', 'Stop sharing {{name}}', { name })}
        onClick={onStop}
      >
        <Link2Off />
        {t('fork.sharedLinks.stop', 'Stop sharing')}
      </Button>
    </li>
  )
}

export function ArtifactSharedLinksSection({
  scrollPast
}: {
  /** Rows shown before the list scrolls, as the page's other lists. */
  scrollPast: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">
        {t('fork.sharedLinks.artifacts', 'Artifacts')}
      </h3>
      <ArtifactSharedLinksList scrollPast={scrollPast} />
    </section>
  )
}

function ArtifactSharedLinksList({ scrollPast }: { scrollPast: number }): React.JSX.Element {
  const t = useTranslate()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const refreshAuth = appStoreActions.refreshCurrentOrcaProfileAuth
  const list = useArtifactPagination(authStatus, refreshAuth)
  const { artifacts, error, loading, nextCursor } = list
  const { deleteBusy, deleteArtifacts } = useArtifactDeletion({
    accountIdentity: list.accountIdentity,
    refreshAuth,
    removeArtifact: list.removeArtifact,
    setError: list.setError
  })

  if (list.accountIdentity === null) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {t(
            'fork.sharedLinks.artifactsSignIn',
            'Sign in to your account to see the artifacts you’ve published.'
          )}
        </p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => appStoreActions.openSettingsTarget({ pane: 'orca-account', repoId: null })}
        >
          {t('fork.sharedLinks.openAccount', 'Open account settings')}
        </Button>
      </div>
    )
  }

  return (
    <>
      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
          <p className="min-w-0 flex-1 text-xs text-destructive" role="alert">
            {error}
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={loading}
            onClick={() => void list.loadArtifacts()}
          >
            {t('fork.sharedLinks.retry', 'Retry')}
          </Button>
        </div>
      ) : artifacts.length > 0 ? null : loading || !list.hasLoadedCurrentPage ? (
        <p className="rounded-md border border-border p-3 text-xs text-muted-foreground">
          {t('fork.sharedLinks.loading', 'Loading shared links…')}
        </p>
      ) : nextCursor ? null : (
        <p className="rounded-md border border-border p-3 text-xs text-muted-foreground">
          {t('fork.sharedLinks.noArtifacts', 'No published artifacts.')}
        </p>
      )}
      {artifacts.length > 0 ? (
        <ul
          className={cn(
            'divide-y divide-border rounded-md border border-border',
            // Rows are ~53px, as the bot links above; past five the list scrolls.
            artifacts.length > scrollPast &&
              'scrollbar-sleek scrollbar-sleek-persistent max-h-74 overflow-y-auto overscroll-contain'
          )}
        >
          {artifacts.map((item) => (
            <ArtifactSharedLinkRow
              key={item.artifact.slug}
              item={item}
              disabled={deleteBusy}
              onStop={() => void deleteArtifacts([item])}
            />
          ))}
        </ul>
      ) : null}
      {nextCursor ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={loading || list.loadingMore}
          onClick={() => void list.loadMoreArtifacts()}
        >
          {t('fork.sharedLinks.loadMore', 'Load more')}
        </Button>
      ) : null}
    </>
  )
}
