// BAD-2383: a person's line as the window's key handler writes it: held until what runs in the pane is read.
import { forkHoldRendererLine, forkReadForLine } from './pane-line-hold'
import { forkNoteRendererPaneInput } from './terminal-agent-typed'

export async function personTypes(ptyId: string, data: string): Promise<void> {
  const held = new Map<string, Promise<void>>()
  const input = { id: ptyId, inputKind: 'driving', data }
  forkHoldRendererLine(held, input)
  await held.get(ptyId)
  forkNoteRendererPaneInput(ptyId, input.inputKind, data, forkReadForLine(input))
}
