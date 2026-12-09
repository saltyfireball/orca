// The composer's batch start box (SLRM-2395, FORK.md), drawn while the batch switch is on.
import type React from 'react'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { ForkBatchStartBox } from './ForkBatchStartBox'
import { forkBatchStartBoxProps } from './ForkBatchStartModeSwitch'

export function ForkBatchStartIn({
  on,
  card,
  agent,
  close
}: {
  on: boolean
  card: Parameters<typeof forkBatchStartBoxProps>[0]
  agent: TuiAgent | null
  close: () => void
}): React.JSX.Element | null {
  return on ? <ForkBatchStartBox {...forkBatchStartBoxProps(card, agent, close)} /> : null
}
