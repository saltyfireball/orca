import React from 'react'
import {
  BookOpen,
  ExternalLink,
  Github,
  Globe,
  Keyboard,
  Loader2,
  MessageSquareText,
  RefreshCw,
  RotateCw,
  School,
  ScrollText
} from 'lucide-react'
// BAD-1950: Blackfish's mark (FORK.md "Blackfish art").
import { FORK_BRAND_MARK_URL as logo } from '@/fork/brand/fork-brand-art'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { showOnboardingFromRenderer } from '../../onboarding/show-onboarding-event'
import { SetupGuideProgressRing } from '../../setup-guide/SetupGuideProgressRing'
import { useTranslate } from '@/i18n/use-translate'
import {
  getUpdateCheckClickOptions,
  getUpdateCheckHint
} from '@/app-shell/updates/update-check-click-options'
import { forkFeedbackEndpoint } from '#shared/fork/feedback-endpoint'
import { FORK_LINKS } from '#shared/fork/brand/fork-links'
import { forkBrandCompanyUrl, FORK_BRAND_NAME } from '#shared/fork/brand/fork-brand'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { openHelpLink } from './help-link-open'
import type { HelpMenuScope, SetupMilestones } from './help-menu-controller'
import { appStoreActions } from '@/store/actions'

// Fork (BAD-1953, BAD-1985): Blackfish's docs, releases and GitHub, and the maker's website when the
// build names one; upstream's Discord and X are not offered (Orca is credited in Acknowledgements).
const DOCS_URL = FORK_LINKS.docs
const CHANGELOG_URL = FORK_LINKS.releases
const GITHUB_URL = FORK_LINKS.github
const NO_UPDATE_CHECK_MODIFIERS = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false
}

function ExternalMenuItem({
  label,
  url,
  icon
}: {
  label: string
  url: string
  icon: React.ReactNode
}): React.JSX.Element {
  return (
    <DropdownMenuItem onSelect={() => openHelpLink(url)}>
      {icon}
      {label}
      <ExternalLink className="ml-auto size-3 text-muted-foreground" />
    </DropdownMenuItem>
  )
}

/** External docs and community links shared between Help and the rail's Resources submenu. */
export function HelpExternalMenuItems({
  showInnerSeparator = false
}: {
  showInnerSeparator?: boolean
} = {}): React.JSX.Element {
  const t = useTranslate()
  const makerUrl = forkBrandCompanyUrl()
  return (
    <>
      <ExternalMenuItem
        label={t('fork.help.docs', '{{product}} Docs', { product: FORK_BRAND_NAME })}
        url={DOCS_URL}
        icon={<BookOpen className="size-3.5" />}
      />
      <ExternalMenuItem
        label={t('auto.components.sidebar.SidebarSettingsHelpMenu.5f83d86d92', 'Changelog')}
        url={CHANGELOG_URL}
        icon={<ScrollText className="size-3.5" />}
      />
      {showInnerSeparator ? <DropdownMenuSeparator /> : null}
      <ExternalMenuItem
        label={t('auto.components.sidebar.SidebarSettingsHelpMenu.5687ab246a', 'GitHub')}
        url={GITHUB_URL}
        icon={<Github className="size-3.5" />}
      />
      {makerUrl ? (
        <ExternalMenuItem
          label={t('fork.help.website', '{{product}} Website', { product: FORK_BRAND_NAME })}
          url={makerUrl}
          icon={<Globe className="size-3.5" />}
        />
      ) : null}
    </>
  )
}

/** Help's Milestones row (opens the setup guide). `badge` shows done/total as text (the rail's account menu). */
export function MilestonesMenuItemContent({
  milestones,
  progress = 'ring'
}: {
  milestones: SetupMilestones
  progress?: 'ring' | 'badge'
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuItem
      onSelect={() =>
        useAppStore.getState().openModal('setup-guide', { telemetrySource: 'help_menu' })
      }
    >
      <img
        src={logo}
        alt=""
        aria-hidden="true"
        className="size-3.5 object-contain invert opacity-55 dark:invert-0"
      />
      {t('auto.components.sidebar.SidebarSettingsHelpMenu.f8a2c91d4e', 'Milestones')}
      {progress === 'badge' ? (
        <span className="ml-auto rounded-full bg-muted px-1.5 text-[10px] leading-4 text-muted-foreground tabular-nums">
          {milestones.done}/{milestones.total}
        </span>
      ) : (
        <SetupGuideProgressRing
          done={milestones.done}
          total={milestones.total}
          sizeClassName="size-4"
          className="ml-auto"
        />
      )}
    </DropdownMenuItem>
  )
}

export function HelpMenuItems({
  milestones,
  scope,
  isRestartingOrca,
  onRestartOrca,
  onOpenFeedback,
  lastShowOnboardingAtRef
}: {
  milestones: SetupMilestones | null
  scope: HelpMenuScope
  isRestartingOrca: boolean
  onRestartOrca: () => void
  onOpenFeedback: () => void
  lastShowOnboardingAtRef: React.RefObject<number>
}): React.JSX.Element {
  const t = useTranslate()
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const updateStatus = useAppStoreKey('updateStatus')
  const feedbackOn = useAppStoreKey(
    'settings',
    (settings) => forkFeedbackEndpoint(settings) !== null
  )
  const updateCheckModifiersRef = React.useRef(NO_UPDATE_CHECK_MODIFIERS)
  const updateCheckHint = getUpdateCheckHint()

  const handleShowOnboarding = (): void => {
    const now = Date.now()
    if (now - lastShowOnboardingAtRef.current < 500) {
      return
    }
    lastShowOnboardingAtRef.current = now
    void showOnboardingFromRenderer()
  }

  const openShortcutsSettings = (): void => {
    openSettingsTarget({ pane: 'shortcuts', repoId: null })
    openSettingsPage()
  }

  const handleCheckForUpdatesPointerDown = (event: React.PointerEvent): void => {
    updateCheckModifiersRef.current = {
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey
    }
  }

  const handleCheckForUpdates = (): void => {
    const modifiers = updateCheckModifiersRef.current
    updateCheckModifiersRef.current = NO_UPDATE_CHECK_MODIFIERS
    void window.api.updater.check(getUpdateCheckClickOptions(modifiers))
  }

  const showAll = scope === 'all'

  return (
    <>
      <DropdownMenuItem onSelect={openShortcutsSettings}>
        <Keyboard className="size-3.5" />
        {t('auto.components.sidebar.SidebarSettingsHelpMenu.e565171a7c', 'Keyboard Shortcuts')}
      </DropdownMenuItem>
      {showAll ? <DropdownMenuSeparator /> : null}
      {showAll && feedbackOn && !isWebClientLocation() ? (
        <DropdownMenuItem onSelect={onOpenFeedback}>
          <MessageSquareText className="size-3.5" />
          {t('auto.components.sidebar.SidebarSettingsHelpMenu.4cf5b868d7', 'Send Feedback')}
        </DropdownMenuItem>
      ) : null}
      {milestones ? <MilestonesMenuItemContent milestones={milestones} /> : null}
      <DropdownMenuItem
        className="whitespace-nowrap"
        onClick={handleShowOnboarding}
        onSelect={handleShowOnboarding}
      >
        <School className="size-3.5" />
        {t('auto.components.sidebar.SidebarSettingsHelpMenu.b7e4d2a19c', 'Onboarding')}
      </DropdownMenuItem>
      {showAll ? (
        <>
          <HelpExternalMenuItems showInnerSeparator />
          <DropdownMenuSeparator />
        </>
      ) : null}
      {/* The web client's update check does nothing. */}
      {isWebClientLocation() ? null : (
        <>
          <DropdownMenuItem
            disabled={updateStatus.state === 'checking' || updateStatus.state === 'downloading'}
            onPointerDown={handleCheckForUpdatesPointerDown}
            onSelect={handleCheckForUpdates}
            title={updateCheckHint}
          >
            {updateStatus.state === 'checking' ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {t('auto.components.sidebar.SidebarSettingsHelpMenu.29c56f30ee', 'Check for Updates')}
          </DropdownMenuItem>
          {showAll ? <DropdownMenuSeparator /> : null}
        </>
      )}
      <DropdownMenuItem onSelect={onRestartOrca} disabled={isRestartingOrca}>
        <RotateCw className="size-3.5" />
        {t('auto.components.sidebar.SidebarSettingsHelpMenu.ad3d3ed7f1', 'Restart Orca')}
      </DropdownMenuItem>
    </>
  )
}
