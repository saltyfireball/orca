// The fork's sidebar hooks (FORK.md "Workspace tags" SLRM-2397, "Snooze" SLRM-2269). The sidebar's
// index.tsx sits at its line budget, so since the v1.4.310 merge it takes them through one
// namespace import, each on an upstream line: the tag filter rides the cards intro notice, and the
// sections under the project list ride the projects fragment.
import React from 'react'
import { ForkSnoozedSection } from '@/fork/snooze/ForkSnoozedSection'
import { ForkArchivedSection } from '@/fork/workspace-tags/ForkArchivedSection'
import { ForkTagFilterBar } from '@/fork/workspace-tags/ForkTagFilterBar'
import { WorktreeCardsIntroNotice } from '@/components/sidebar/workspace-card/template/WorktreeCardsIntroNotice'

/** The fork's sections under the project list. */
export function ForkSidebarSections(): React.JSX.Element {
  return (
    <>
      <ForkSnoozedSection />
      <ForkArchivedSection />
    </>
  )
}

/** Upstream's cards intro notice, then the workspace tag filter. */
export function IntroNoticeAndTagFilter({
  threadListOnly
}: {
  threadListOnly: boolean
}): React.JSX.Element | null {
  // Upstream v1.4.326's thread-only list has no worktree cards to introduce or filter.
  if (threadListOnly) {
    return null
  }
  return (
    <>
      <WorktreeCardsIntroNotice />
      <ForkTagFilterBar />
    </>
  )
}

/** The sidebar's projects fragment, with the fork's sections after it while projects are shown. */
export function ProjectsFragment({
  collapsed,
  children
}: {
  collapsed: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      {children}
      {collapsed ? null : <ForkSidebarSections />}
    </>
  )
}
