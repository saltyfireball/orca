// Model and Effort as fields under upstream's BotAgentLaunchPicker, so a pick is visible without
// opening it. That file sits at max-lines, so the fields' own wiring is here (v1.4.320 merge).
import { applyAgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { AgentLaunchModelEffortFields } from './AgentLaunchModelEffortFields'

export function ForkModelEffort({
  value,
  entries,
  draftForEntry,
  disabled,
  onPick
}: {
  value: { agent: string }
  entries: readonly AgentPickerEntry[]
  draftForEntry: (entry: AgentPickerEntry) => AgentPickerDraft
  disabled?: boolean
  onPick: (agent: AgentPickerEntry['agent'], draft: AgentPickerDraft) => void
}): React.JSX.Element | null {
  const entry = entries.find((each) => each.agent === value.agent)
  if (!entry) {
    return null
  }
  const draft = draftForEntry(entry)
  return (
    <AgentLaunchModelEffortFields
      entry={entry}
      draft={draft}
      disabled={disabled}
      onEdit={(change) => onPick(entry.agent, applyAgentPickerEdit(entry, draft, change))}
    />
  )
}
