// @vitest-environment happy-dom
// BAD-1470: a pasted attachment's reference never lands inside a word or URL. Through the real
// prompt editor and its composer input, as a paste or drop reaches them.
import { createRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { insertImageReferences } from './native-chat-composer-image-references'
import { imageReferenceToken } from '../../../../../../shared/native-chat/attachments/native-chat-image-reference'
import { attachmentInsertionPoint } from '../../../../../../shared/fork/attachment-insert-boundary'

afterEach(cleanup)

const LINK = 'https://example.test/h/paper-28d48d8'
const SHOT = '/tmp/attachments/Screenshot one.png'

function setup(initialValue: string): NativeChatComposerInput {
  const inputRef = createRef<NativeChatComposerInput>()
  render(
    <NativeChatPromptEditor
      inputRef={inputRef}
      scopeKey="bad-1470-scope"
      initialValue={initialValue}
      disabled={false}
      placeholder="Message"
      onChange={vi.fn()}
      onSelect={vi.fn()}
    />
  )
  return inputRef.current!
}

function caretAt(input: NativeChatComposerInput, offset: number): void {
  act(() => input.setSelectionRange(offset, offset))
}

describe('pasting an attachment with the caret inside a URL (BAD-1470)', () => {
  it('puts a file reference after the URL, not inside it', () => {
    const input = setup(`open ${LINK} review.json now`)
    caretAt(input, `open ${LINK.slice(0, 30)}`.length)
    act(() => input.insertFileReferences!([SHOT]))
    expect(input.value).toBe(`open ${LINK} @"${SHOT}" review.json now`)
  })

  it('separates a file reference from a word the caret ends', () => {
    const input = setup(LINK)
    caretAt(input, LINK.length)
    act(() => input.insertFileReferences!([SHOT, '/tmp/attachments/b.txt']))
    expect(input.value).toBe(`${LINK} @"${SHOT}" @/tmp/attachments/b.txt `)
  })

  it('leaves a caret between words where it is', () => {
    const input = setup('see this')
    caretAt(input, 'see '.length)
    act(() => input.insertFileReferences!([SHOT]))
    expect(input.value).toBe(`see @"${SHOT}" this`)
  })

  it('puts an image chip after the URL, not inside it', () => {
    const input = setup(`open ${LINK} now`)
    caretAt(input, `open ${LINK.slice(0, 12)}`.length)
    act(() => insertImageReferences('bad-1470-scope', input, ['img-1']))
    expect(input.value).toBe(`open ${LINK} ${imageReferenceToken('img-1')} now`)
  })
})

describe('attachmentInsertionPoint', () => {
  it('moves a caret inside a word to its end and asks for the spaces it needs', () => {
    expect(attachmentInsertionPoint('ab cd', 1)).toEqual({
      offset: 2,
      space: true,
      spaceAfter: false
    })
    expect(attachmentInsertionPoint('abcd', 2)).toEqual({
      offset: 4,
      space: true,
      spaceAfter: true
    })
    expect(attachmentInsertionPoint('ab cd', 3)).toEqual({
      offset: 3,
      space: false,
      spaceAfter: true
    })
    expect(attachmentInsertionPoint('', 0)).toEqual({ offset: 0, space: false, spaceAfter: true })
  })
})
