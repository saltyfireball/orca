// @vitest-environment happy-dom
// BAD-2349: an automation's own page, its health line and its row in the list name the same last run.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AutomationDetail } from '@/components/automations/details/AutomationDetail'
import { getAutomationRowLastRunSnapshot } from '@/components/automations/listing/automation-list-last-run'
import { makeAutomation, makeRun } from '@/components/automations/automations-page-fixtures'
import type { AutomationRunStatus } from '#shared/automations/history/automation-run'
import { summarizeAutomationRunUsage } from '#shared/automations/history/automation-usage-summary'

const HOUR = 60 * 60_000
const START = Date.UTC(2026, 10, 9, 8)

/** What the row, the page's notice and the health line say after runs that ended this way, an hour apart. */
function saidAfter(...statuses: AutomationRunStatus[]) {
  const automation = makeAutomation()
  const runs = statuses.map((status, index) =>
    makeRun({
      id: `run-${index}`,
      automationId: automation.id,
      status,
      error: status === 'dispatch_failed' ? 'The chat ended with an error' : null,
      createdAt: START + index * HOUR,
      scheduledFor: START + index * HOUR
    })
  )
  const row = getAutomationRowLastRunSnapshot({
    automation,
    usageSummary: summarizeAutomationRunUsage(runs)
  })
  const page = document.createElement('div')
  page.innerHTML = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(AutomationDetail, {
        automation,
        runs,
        projectName: 'demo',
        workspaceName: 'main',
        projectDefaultBaseRef: null,
        runNowAvailability: null,
        now: START + 10 * HOUR,
        onOpenRun: () => {},
        back: { label: 'Automations', onBack: () => {} },
        onShowAllRuns: () => {}
      })
    )
  )
  const label = [...page.querySelectorAll('div')].find((div) => div.textContent === 'Last run')
  return {
    row: row.statusLabel,
    health: label?.nextElementSibling?.textContent,
    failureNotice: page.textContent.includes('Last run failed.')
  }
}

it('shows a failed run everywhere while only checks with nothing to do came after it', () => {
  expect(saidAfter('completed', 'dispatch_failed', 'skipped_precheck')).toEqual({
    row: 'Failed',
    health: 'Failed',
    failureNotice: true
  })
})

it('shows a good run as good everywhere', () => {
  const { row, health, failureNotice } = saidAfter('dispatch_failed', 'completed')
  expect(row).not.toBe('Failed')
  expect({ health, failureNotice }).toEqual({ health: row, failureNotice: false })
})
