// Where the composer's attached file references go (BAD-1470, FORK.md): never inside a word or URL;
// at its end. Upstream's `insertPromptPills` adds the spaces around them.
import type { EditorState } from '@tiptap/pm/state'
import { attachmentInsertionPoint } from '../../../../shared/fork/attachment-insert-boundary'
import {
  promptText,
  promptTextOffset,
  promptTextPosition
} from '../../components/native-chat/composer/editor/native-chat-prompt-document'

export function forkFileReferencePosition({ doc, selection }: EditorState): number {
  const caret = promptTextOffset(doc, selection.from)
  const at = attachmentInsertionPoint(promptText(doc), caret)
  return at.offset === caret ? selection.from : promptTextPosition(doc, at.offset, 'after')
}
