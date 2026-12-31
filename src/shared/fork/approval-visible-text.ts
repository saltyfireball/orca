// BAD-1856: an approval card draws characters that hide or reorder text as visible marks, so the
// person reads what will run. Display only: the approval's own text is never changed.

export type ApprovalHiddenKind = 'control' | 'direction' | 'zero-width' | 'tag'

export type ApprovalVisibleText = {
  /** The text with each hidden character drawn as `[U+XXXX]`; the input when nothing is hidden. */
  text: string
  /** How many characters were drawn as marks. */
  marked: number
  kinds: ApprovalHiddenKind[]
}

// C0 and C1 controls and DEL, except tab and line feed, which show as what they are. ESC is one,
// so an escape sequence shows as text after its mark.
// oxlint-disable-next-line no-control-regex -- control characters are what this marks
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/u
const DIRECTION = /[\u202A-\u202E\u2066-\u2069]/u
const DIRECTION_MARK = /[\u061C\u200E\u200F]/u
const JOINER = /[\u200C\u200D]/u
// Lone invisible characters are what this marks.
const ZERO_WIDTH =
  // oxlint-disable-next-line no-misleading-character-class -- combining ones included
  /[\u00AD\u034F\u115F\u1160\u180E\u200B\u2060-\u2065\u206A-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB]/u
const VARIATION_SELECTOR = /[\u180B-\u180D\u180F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u
const TAG = /[\u{E0000}-\u{E007F}]/u
const RTL_SCRIPT = /[\p{sc=Hebrew}\p{sc=Arabic}\p{sc=Syriac}\p{sc=Thaana}\p{sc=Nko}\p{sc=Adlam}]/u
const CANDIDATE_ONE = new RegExp(
  [CONTROL, DIRECTION, DIRECTION_MARK, JOINER, ZERO_WIDTH, VARIATION_SELECTOR, TAG]
    .map((pattern) => pattern.source)
    .join('|'),
  'u'
)
// A joiner or selector belongs to a visible letter, mark or symbol beside it, never to space or ASCII.
// oxlint-disable-next-line no-misleading-character-class -- joiners sit between these
const JOINS = /[\p{L}\p{M}\p{So}\p{Emoji_Presentation}\u{1F3FB}-\u{1F3FF}\uFE0F]/u

function kindOf(
  previous: string | undefined,
  character: string,
  next: string | undefined,
  rightToLeft: () => boolean
): ApprovalHiddenKind | null {
  if (CONTROL.test(character)) {
    return 'control'
  }
  if (DIRECTION.test(character)) {
    return 'direction'
  }
  if (DIRECTION_MARK.test(character)) {
    // A mark is how right-to-left text keeps its punctuation in place; elsewhere it only hides.
    return rightToLeft() && previous !== undefined && !CANDIDATE_ONE.test(previous)
      ? null
      : 'direction'
  }
  if (JOINER.test(character)) {
    return previous !== undefined &&
      next !== undefined &&
      JOINS.test(previous) &&
      JOINS.test(next) &&
      previous.codePointAt(0)! > 0x7f
      ? null
      : 'zero-width'
  }
  if (VARIATION_SELECTOR.test(character)) {
    // One selector after a visible non-ASCII character picks its form; a run carries hidden bytes.
    return previous !== undefined && JOINS.test(previous) && previous.codePointAt(0)! > 0x7f
      ? null
      : 'zero-width'
  }
  if (TAG.test(character)) {
    return 'tag'
  }
  return 'zero-width'
}

const mark = (character: string): string =>
  `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`

/** `text` with every character that hides or reorders text drawn as a `[U+XXXX]` mark. */
export function approvalVisibleText(text: string): ApprovalVisibleText {
  if (!CANDIDATE_ONE.test(text)) {
    return { text, marked: 0, kinds: [] }
  }
  let rtl: boolean | undefined
  const rightToLeft = (): boolean => (rtl ??= RTL_SCRIPT.test(text))
  const kinds = new Set<ApprovalHiddenKind>()
  let marked = 0
  const characters = Array.from(text)
  const out = characters.map((character, index) => {
    if (!CANDIDATE_ONE.test(character)) {
      return character
    }
    const kind = kindOf(characters[index - 1], character, characters[index + 1], rightToLeft)
    if (kind === null) {
      return character
    }
    marked++
    kinds.add(kind)
    return mark(character)
  })
  return { text: out.join(''), marked, kinds: [...kinds] }
}

/** The plain English warning for a connector prompt; null when nothing was marked. */
export function approvalHiddenWarning(marked: number): string | null {
  if (marked === 0) {
    return null
  }
  return marked === 1
    ? 'Warning: this request holds 1 hidden or direction-changing character, shown as [U+...].'
    : `Warning: this request holds ${marked} hidden or direction-changing characters, shown as [U+...].`
}

/** How much a cut preview leaves out, or null when nothing was cut. */
export function approvalCutAmount(
  full: string,
  shown: string
): { characters: number; lines: number } | null {
  const kept = shown.endsWith('\u2026') ? shown.slice(0, -1) : shown
  if (kept.length >= full.length || full.startsWith(shown)) {
    return null
  }
  const rest = full.slice(kept.length)
  return {
    characters: Array.from(rest).length,
    lines: rest.split('\n').length - 1
  }
}

type ApprovalTextFields = {
  title?: string
  description?: string
  decisionReason?: string
  blockedPath?: string
  detail?: string | null
  forkSessionAllows?: string[]
}

/** Every string in a JSON value marked, with the count; JSON escapes would hide them from a text scan. */
function markJson(
  value: unknown,
  found: { marked: number; kinds: Set<ApprovalHiddenKind> }
): unknown {
  if (typeof value === 'string') {
    const visible = approvalVisibleText(value)
    found.marked += visible.marked
    visible.kinds.forEach((kind) => found.kinds.add(kind))
    return visible.text
  }
  if (Array.isArray(value)) {
    return value.map((entry) => markJson(entry, found))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [markJson(key, found), markJson(entry, found)])
    )
  }
  return value
}

/** The detail as drawn: a tool call's JSON input re-written with its decoded strings marked. */
function markDetail(detail: string): ApprovalVisibleText {
  let parsed: unknown
  try {
    parsed = JSON.parse(detail)
  } catch {
    return approvalVisibleText(detail)
  }
  if (parsed === null || typeof parsed !== 'object') {
    return approvalVisibleText(detail)
  }
  const found = { marked: 0, kinds: new Set<ApprovalHiddenKind>() }
  const marked = markJson(parsed, found)
  return found.marked === 0
    ? { text: detail, marked: 0, kinds: [] }
    : { text: JSON.stringify(marked), marked: found.marked, kinds: [...found.kinds] }
}

/** A copy of the approval for display, its text fields marked; the approval itself is untouched. */
export function approvalShownFields<T extends ApprovalTextFields>(
  approval: T
): { approval: T; marked: number; kinds: ApprovalHiddenKind[] } {
  const kinds = new Set<ApprovalHiddenKind>()
  let marked = 0
  const shown: Record<string, unknown> = { ...approval }
  for (const key of ['title', 'description', 'decisionReason', 'blockedPath', 'detail'] as const) {
    const value = approval[key]
    if (typeof value !== 'string') {
      continue
    }
    const visible = key === 'detail' ? markDetail(value) : approvalVisibleText(value)
    if (visible.marked > 0) {
      marked += visible.marked
      visible.kinds.forEach((kind) => kinds.add(kind))
      shown[key] = visible.text
    }
  }
  const rules = approval.forkSessionAllows?.map(approvalVisibleText)
  if (rules?.some((rule) => rule.marked > 0)) {
    for (const rule of rules) {
      marked += rule.marked
      rule.kinds.forEach((kind) => kinds.add(kind))
    }
    shown.forkSessionAllows = rules.map(({ text }) => text)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only string fields were replaced by strings.
  return { approval: marked === 0 ? approval : (shown as T), marked, kinds: [...kinds] }
}
