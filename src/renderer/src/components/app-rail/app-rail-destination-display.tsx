// The rail's page labels and icons, shared by its buttons, More menu and Customize menu. Moved out of
// AppRail.tsx (at its line limit) for the fork's Mobile label (BAD-1935): with forkCloudProvider
// blackfish the Mobile page is Blackfish Mobile, as on the page itself (useForkMobileCopy).
import { Blocks, BookOpen, CalendarClock, Files, List, Smartphone } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useForkMobileCopy } from '@/fork/cloud-sign-in-copy/fork-mobile-copy'
import type { AppRailDestinationId } from './app-rail-destinations'

/** The list rows' labels, so the rail reads the same. */
export function useAppRailDestinationLabel(): (id: AppRailDestinationId) => string {
  const t = useTranslate()
  const forkMobile = useForkMobileCopy()
  return (id) => {
    switch (id) {
      case 'tasks':
        return t('auto.components.sidebar.SidebarNav.fee535205b', 'Tasks')
      case 'automations':
        return t('auto.components.sidebar.SidebarNav.f323383e9a', 'Automations')
      case 'artifacts':
        return t('auto.components.sidebar.SidebarNav.artifacts', 'Artifacts')
      case 'skills':
        return t('auto.components.sidebar.SidebarNav.skills', 'Skills')
      case 'plugins':
        return t('auto.components.settings.PluginsSettingsSection.title', 'Plugins')
      case 'mobile':
        return (
          forkMobile?.mobileName ??
          t('auto.components.sidebar.SidebarNav.1b5c41caee', 'Orca Mobile')
        )
    }
  }
}

/** The list rows' icons. */
export function appRailDestinationIcon(
  id: AppRailDestinationId,
  size: number,
  strokeWidth?: number,
  className?: string
): React.ReactNode {
  const props = { size, strokeWidth, className, 'aria-hidden': true }
  switch (id) {
    case 'tasks':
      return <List {...props} />
    case 'automations':
      return <CalendarClock {...props} />
    case 'artifacts':
      return <Files {...props} />
    case 'skills':
      return <BookOpen {...props} />
    case 'plugins':
      return <Blocks {...props} />
    case 'mobile':
      return <Smartphone {...props} />
  }
}
