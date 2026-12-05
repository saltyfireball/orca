// BAD-1470: an attachment's reference pasted with the caret inside a word or URL split it
// (`https://example.test/pa@"/tmp/shot.png" th`). It goes at the end of that word instead, with a
// space before it when the text there does not end in one.

/** Where a reference goes for a collapsed caret at `caret`: unchanged at a word boundary, else the
 *  end of the word or URL the caret is in. `space` is true when the text before it needs one,
 *  `spaceAfter` when the text after it does not start with one (or ends there). */
export function attachmentInsertionPoint(
  text: string,
  caret: number
): { offset: number; space: boolean; spaceAfter: boolean } {
  let offset = Math.max(0, Math.min(caret, text.length))
  if (offset > 0 && offset < text.length && !/\s/.test(text.charAt(offset - 1))) {
    const gap = /\s/.exec(text.slice(offset))
    offset = gap ? offset + gap.index : text.length
  }
  return {
    offset,
    space: offset > 0 && !/\s/.test(text.charAt(offset - 1)),
    spaceAfter: !/\s/.test(text.charAt(offset))
  }
}
