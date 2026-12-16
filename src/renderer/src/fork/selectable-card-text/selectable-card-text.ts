// Fork BAD-1900: text in an item's cards (a comment, the ask, its options, the owner steps) and in the
// chat's item rows can be selected and copied. Chromium starts no selection inside a <button>, and a
// drag that starts and ends on one still clicks it: a step title, an option label or a whole row
// that opens its item read as unselectable, and dragging over an option picked it. A card surface
// makes its buttons' text selectable and drops a mouse click that ends a selection over its target;
// a plain click, a keyboard press and a click with a selection elsewhere go through as before.
import type React from 'react'

/** On the card's root: its text, buttons' labels included, takes a mouse selection. */
export const FORK_SELECTABLE_CARD_CLASS =
  'select-text [&_button]:select-text [&_[role=button]]:select-text'

/** True while the document holds a selection that covers the node (a drag or a double-click on it). */
function selectionCovers(node: Node): boolean {
  const selection = node.ownerDocument?.getSelection()
  if (!selection || selection.isCollapsed) {
    return false
  }
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index)
    if (!range.collapsed && range.intersectsNode(node)) {
      return true
    }
  }
  return false
}

/** The card root's onClickCapture: a mouse click that ends selecting text reaches no handler. */
export function forkKeepCardSelection(event: React.MouseEvent<Element>): void {
  // A keyboard press (detail 0) is never a selection.
  if (event.detail === 0 || !(event.target instanceof Node) || !selectionCovers(event.target)) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
}

/** Both, for a root that takes no other class or click capture. */
export const FORK_SELECTABLE_CARD_PROPS = {
  className: FORK_SELECTABLE_CARD_CLASS,
  onClickCapture: forkKeepCardSelection
} as const
