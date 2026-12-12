// Fork: a remote runtime's terminal side effects note finished commands for the host terminal
// command listeners, then go to upstream's queue. runtime-client-ipc-bridge.ts sits at max-lines,
// so it imports its enqueue from here.
import { enqueueTerminalSideEffectBatch as enqueue } from '@/components/terminal-pane/pty-transport/output/terminal-side-effect-facts-handler'
import { noteHostTerminalSideEffects } from './host-terminal-command-finish'

export function enqueueTerminalSideEffectBatch(batch: Parameters<typeof enqueue>[0]): void {
  noteHostTerminalSideEffects(batch)
  enqueue(batch)
}
