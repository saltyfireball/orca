// @vitest-environment happy-dom
// BAD-1856: the desktop approval card draws hidden characters as marks with a warning, says how
// much a cut preview leaves out, and its choice sends only the option id.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeChatApprovalCard } from '../../components/native-chat/prompts/NativeChatApprovalCard'
import type { ChatApproval } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  container = document.createElement('div')
  container.setAttribute('data-native-chat-root', 'true')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  vi.restoreAllMocks()
  container.remove()
})

const options = [
  { label: 'Allow', send: 'accept' },
  { label: 'Deny', send: 'decline' }
]

function render(approval: ChatApproval, onChoose: (send: string) => void = () => {}): void {
  act(() => root.render(<NativeChatApprovalCard approval={approval} onChoose={onChoose} />))
}

it('marks an override and a zero-width character in a quiet command card and warns', () => {
  const detail = JSON.stringify({ command: 'cat notes\u202Etxt.sh\u200B' })
  const approval: ChatApproval = { title: 'Run a command?', toolName: 'Bash', detail, options }
  const chosen: string[] = []
  render(approval, (send) => chosen.push(send))
  const text = container.textContent ?? ''
  expect(text).toContain('cat notes[U+202E]txt.sh[U+200B]')
  expect(text).not.toMatch(/[\u202E\u200B]/)
  expect(container.querySelector('[data-fork-approval-hidden-characters="2"]')).not.toBeNull()
  act(() => {
    ;[...container.querySelectorAll('button')].find((b) => b.textContent === 'Allow')!.click()
  })
  expect(chosen).toEqual(['accept'])
  expect(approval.detail).toBe(detail)
})

it('shows an escape sequence in a full card as text', () => {
  render({
    title: 'Plan step',
    detail: 'echo \u001b[8mhidden\u001b[0m',
    options,
    subject: undefined
  })
  expect(container.textContent).toContain('echo [U+001B][8mhidden[U+001B][0m')
})

it('shows an escape sequence in a command card as text, though its JSON escapes it', () => {
  const detail = JSON.stringify({ command: 'echo \u001b[8mhidden\u001b[0m' })
  expect(detail).not.toContain('\u001b[8m')
  render({ title: 'Run a command?', toolName: 'Bash', detail, options })
  expect(container.textContent).toContain('echo [U+001B][8mhidden[U+001B][0m')
  expect(container.querySelector('[data-fork-approval-hidden-characters="2"]')).not.toBeNull()
})

it('leaves right-to-left text as written and shows no warning', () => {
  const detail = 'echo "\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD"'
  render({ title: 'Run a command?', detail, options })
  expect(container.textContent).toContain(detail)
  expect(container.querySelector('[data-fork-approval-hidden-characters]')).toBeNull()
})

it('says how much a cut detail leaves out', () => {
  // No layout here: the clamp shows three lines of the ten.
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60)
  const detail = Array.from({ length: 10 }, (_, line) => `line ${line}`).join('\n')
  render({ title: 'Run a command?', detail, options }, () => {})
  const note = container.querySelector('[data-fork-approval-cut],[data-fork-approval-size]')
  expect(note?.textContent).toMatch(/\d+ (more )?characters/)
  expect(note?.textContent).toContain('Details shows all of it.')
})

// BAD-2241: Details shows the end of a long command, and a request the card does not hold says so.
it('shows the end of a 6,000 character command behind Details', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60)
  const command = `echo ${'x'.repeat(5975)} && echo the-very-end`
  const detail = JSON.stringify({ command })
  render({ title: 'Run a command?', toolName: 'Bash', detail, options })
  act(() => {
    ;[...container.querySelectorAll('button')].find((b) => b.textContent === 'Details')!.click()
  })
  expect(container.textContent).toContain('the-very-end')
  expect(container.querySelector('[data-fork-approval-missing]')).toBeNull()
})

it('says how many characters the card does not hold, and never that Details shows all of it', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60)
  const detail = Array.from({ length: 10 }, (_, line) => `line ${line}`).join('\n')
  for (const toolName of ['Bash', undefined]) {
    render({ title: 'Run a command?', toolName, detail, forkCut: 4321, options })
    expect(container.querySelector('[data-fork-approval-missing]')?.textContent).toContain(
      '4321 characters'
    )
    expect(container.textContent).not.toContain('all of it')
  }
})
