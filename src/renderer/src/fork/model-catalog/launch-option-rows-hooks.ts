// Fork hooks for agent-launch-setup-option-rows.ts. That upstream file sits at max-lines, so each
// is one call there (BAD-1640):
// - BAD-1189: a host whose model listing failed or never came shows the built-in list; say so;
// - BAD-964: a search no listed model matches offers its text as a model id; the agent checks it.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { typedModelId } from '../../../../shared/native-chat/input/session-options/native-chat-typed-model-id'

// Upstream's own, re-exported so the rows file keeps one import line for the fork.
export { savedModelLabel } from '../../../../shared/agent-session/options/model-catalog/model-id-label'
export { withLaunchEffortDefault } from '../../components/agent/agent-launch-setup-default-effort'

/** The catalog note for a list that is only the built-in one, or null. */
export function forkUnreadCatalogMessage(
  entry: AgentPickerEntry,
  hasModels: boolean,
  t: Translate
): string | null {
  const seedOnly =
    hasModels &&
    entry.catalog.origin === 'unknown' &&
    !entry.catalog.listingInProgress &&
    (entry.catalogRead === 'failed' || entry.catalogRead === 'settled')
  return seedOnly
    ? t(
        'fork.modelCatalog.unread',
        "Could not read this host's {{agent}} models; these are the usual ones. Type a model id to use another.",
        { agent: entry.label }
      )
    : null
}

/** Adds a "Use model <id>" row to `rows` when the search names no listed model. */
export function forkPushTypedModelRow(
  rows: { id: string; label: string }[],
  query: string,
  legacyRows: readonly { id: string; label: string }[]
): void {
  const typed = typedModelId(
    query,
    [...rows, ...legacyRows].map((row) => [row.id, row.label])
  )
  if (typed) {
    rows.push({
      id: typed,
      label: translate('fork.typedModel.use', 'Use model {{id}}', { id: typed })
    })
  }
}
