// Where the composer's attached file references go (BAD-1470, FORK.md): never inside a word or URL;
// at its end, after a space. NativeChatPromptEditor.tsx, at the 400-line limit, spreads this into
// its `insertContentAt` call (BAD-1640).
import type { JSONContent } from '@tiptap/core'
import type { EditorState } from '@tiptap/pm/state'
import { attachmentInsertionPoint } from '../../../../shared/fork/attachment-insert-boundary'
import {
  fileReferenceContent,
  promptText,
  promptTextOffset,
  promptTextPosition
} from '../../components/native-chat/composer/editor/native-chat-prompt-document'

/** `insertContentAt`'s position and content for `paths`, each reference followed by a space. */
export function forkFileReferencesAt(
  state: EditorState,
  paths: readonly string[],
  staged = false
): [number, JSONContent[]] {
  const { doc, selection } = state
  const caret = promptTextOffset(doc, selection.from)
  const at = attachmentInsertionPoint(promptText(doc), caret)
  return [
    at.offset === caret ? selection.from : promptTextPosition(doc, at.offset, 'after'),
    [
      ...(at.space ? [{ type: 'text', text: ' ' }] : []),
      ...paths.flatMap((path, index) => [
        fileReferenceContent(path, staged),
        ...(index < paths.length - 1 || at.spaceAfter ? [{ type: 'text', text: ' ' }] : [])
      ])
    ]
  ]
}
