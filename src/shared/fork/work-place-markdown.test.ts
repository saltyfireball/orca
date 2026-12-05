// BAD-1471: the workers and chats a chat's Markdown names become links, for the desktop and the phone.
import { describe, expect, it } from 'vitest'
import { linkForkWorkMentions, type ForkWorkMarkdownNode } from './work-place-markdown'
import { forkItemWorkComputer, forkWorkCardKey, forkWorkerStateWord } from './work-place'

const text = (value: string): ForkWorkMarkdownNode => ({ type: 'text', value })

describe('linkForkWorkMentions', () => {
  it("links bare ids and code-only ids, and marks the agent's own links", () => {
    const tree: ForkWorkMarkdownNode = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            text('See ctx_0a1b2c3d and '),
            { type: 'inlineCode', value: 'orca_session_id:chat-4242' },
            text(' and '),
            { type: 'link', url: 'chat:chat-7', children: [text('the review')] },
            text('.')
          ]
        }
      ]
    }
    const marked: string[] = []
    linkForkWorkMentions(tree, (link) => marked.push(link.url ?? ''))
    expect(tree.children![0]!.children).toEqual([
      text('See '),
      { type: 'link', url: 'dispatch:ctx_0a1b2c3d', children: [text('ctx_0a1b2c3d')] },
      text(' and '),
      {
        type: 'link',
        url: 'orca_session_id:chat-4242',
        children: [{ type: 'inlineCode', value: 'orca_session_id:chat-4242' }]
      },
      text(' and '),
      { type: 'link', url: 'chat:chat-7', children: [text('the review')] },
      text('.')
    ])
    expect(marked).toEqual(['dispatch:ctx_0a1b2c3d', 'orca_session_id:chat-4242', 'chat:chat-7'])
  })

  it('leaves words inside other links, code blocks, HTML and longer code spans alone', () => {
    const inLink: ForkWorkMarkdownNode = {
      type: 'link',
      url: 'https://example.com',
      children: [text('ctx_0a1b2c3d')]
    }
    const tree: ForkWorkMarkdownNode = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [inLink, { type: 'inlineCode', value: 'run ctx_0a1b2c3d' }]
        },
        { type: 'code', value: 'ctx_0a1b2c3d' },
        { type: 'html', value: '<b>ctx_0a1b2c3d</b>' }
      ]
    }
    const before = structuredClone(tree)
    linkForkWorkMentions(tree)
    expect(tree).toEqual(before)
  })
})

describe('work line words', () => {
  it('says a worker state in lower case through the platform translator', () => {
    const say = (_key: string, fallback: string) => fallback
    expect(
      (['running', 'needs-you', 'done', 'failed', 'unreachable'] as const).map((state) =>
        forkWorkerStateWord(state, say)
      )
    ).toEqual(['working', 'needs you', 'finished', 'failed', 'out of contact'])
  })

  it("names the worker's own computer, else its bot's", () => {
    expect(forkItemWorkComputer({ host: 'Build box' }, 'Studio')).toBe('Build box')
    expect(forkItemWorkComputer({ host: null }, 'Studio')).toBe('Studio')
    expect(forkItemWorkComputer({ host: '  ' }, 'Studio')).toBe('Studio')
  })

  it('finds the card a running agent is about: its branch first, then its names', () => {
    expect(forkWorkCardKey({ branch: 'owner/abc-31-export', workspaceName: 'XYZ-9 notes' })).toBe(
      'ABC-31'
    )
    expect(
      forkWorkCardKey({ branch: 'main', workspaceName: 'export', task: 'Fix XYZ-9 now' })
    ).toBe('XYZ-9')
    expect(forkWorkCardKey({ branch: 'main', workspaceName: 'export' })).toBeNull()
  })
})
