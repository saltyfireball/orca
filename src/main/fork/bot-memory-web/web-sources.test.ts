// BAD-2174: a bot's real turn ends, over its memory files and chats held in memory.
import { describe, expect, it } from 'vitest'
import { parseBotMemoryFacts } from '../../../shared/bot-memory-lines'
import { forkWebMemorySource } from '../../../shared/fork/bot-memory-web-source'
import type {
  AgentJournalToolCallItem,
  AgentJournalToolCallState
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { asker, bot, edits, said } from '../../bots/soul-memory/bot-memory-provenance.test-fixture'

const sources = (text: string) =>
  parseBotMemoryFacts(text).map(({ text: fact, source }) => [fact, source])

const call = (
  name: string,
  input: unknown,
  state: AgentJournalToolCallState = 'completed'
): AgentJournalToolCallItem => ({ kind: 'tool-call', name, input, state })

const PAGE = 'a web page, docs.example.com <https://docs.example.com/limits>'
const readsPage = call('WebFetch', { url: 'https://docs.example.com/limits', prompt: 'limits' })

describe('a fact from a web page', () => {
  it('is labelled with the page in MEMORY.md and in the memory history', async () => {
    const { conversation, history, read, write } = bot('- a\n')
    const chat = conversation('s1')
    await chat.started()
    write('- a\n- the limit is 40\n')
    await chat.ended(said('remember the limit'), readsPage, edits('- the limit is 40'))
    expect(sources(read())).toEqual([
      ['a', null],
      ['the limit is 40', PAGE]
    ])
    expect((await history()).map((row) => row.by)).toEqual([
      { kind: 'chat', sessionId: 's1', source: PAGE }
    ])
  })

  it('has no label when the owner typed it in a turn that read nothing on the web', async () => {
    const { conversation, read, write, readTopic, writeTopic } = bot('')
    const chat = conversation('s1')
    await chat.started()
    await chat.ended(said('look it up'), readsPage)
    await chat.started()
    write('- I like tea\n')
    writeTopic('tastes.md', '- tea, no sugar\n')
    await chat.ended(said('remember I like tea'), edits('- I like tea'))
    expect(read()).toBe('- I like tea\n')
    expect(readTopic('tastes.md')).toBe('- tea, no sugar\n')
  })

  it('stands beside a person who asked', async () => {
    const { conversation, read, write } = bot('')
    write('- X\n')
    await conversation('s1').ended(
      said('look', asker('Dana')),
      call('WebSearch', { query: 'x' }),
      edits('- X')
    )
    expect(sources(read())).toEqual([
      ['X', 'Slack, Dana; a web search <https://app.slack.com/client/T1/C1>']
    ])
  })

  it('names the page when a chat running beside this one wrote it', async () => {
    const { conversation, read, write } = bot('- a\n')
    const [chat, other] = [conversation('s1'), conversation('s2')]
    await Promise.all([chat.started(), other.started()])
    other.running([
      said('look'),
      { kind: 'turn', turnId: 'o1', state: 'running', requestedAt: 1_000 },
      readsPage,
      edits('- X')
    ])
    write('- a\n- X\n')
    await chat.ended(said('hi'), {
      kind: 'turn',
      turnId: 'c1',
      state: 'completed',
      requestedAt: 1_005,
      completedAt: 1_010
    })
    expect(sources(read())[1]).toEqual(['X', PAGE])
  })
})

describe('memory/<topic>.md', () => {
  it('has its new lines labelled, and the next turn is not told of the labels', async () => {
    const { conversation, readTopic, writeTopic } = bot('')
    writeTopic('api.md', '# API\n\n- old line\n')
    const chat = conversation('s1')
    await chat.started()
    writeTopic('api.md', '# API\n\n- old line\n- the limit is 40\n')
    writeTopic('new.md', '---\ntitle: Pages\n---\n- second\n')
    await chat.ended(said('note it'), readsPage, edits('x'))
    expect(readTopic('api.md')).toBe(`# API\n\n- old line\n- the limit is 40 · from: ${PAGE}\n`)
    expect(readTopic('new.md')).toBe(`---\ntitle: Pages\n---\n- second · from: ${PAGE}\n`)
    expect(await chat.started()).toBeNull()
  })

  it('keeps a label when the line moves between files', async () => {
    const { conversation, read, write, readTopic, writeTopic } = bot('- X · from: Slack, Dana\n')
    writeTopic('api.md', `- Y · from: ${PAGE}\n`)
    const chat = conversation('s1')
    await chat.started()
    write('- X · from: Slack, Dana\n- Y\n')
    writeTopic('api.md', '- X\n')
    await chat.ended(said('tidy your notes'), edits('x'))
    expect(sources(read())).toEqual([
      ['X', 'Slack, Dana'],
      ['Y', PAGE]
    ])
    expect(sources(readTopic('api.md'))).toEqual([['X', 'Slack, Dana']])
  })
})

describe('what counts as reading the web', () => {
  const page = (url: string) => ({ place: 'a web page', person: new URL(url).host, url })
  it.each([
    ['read_url_content', { Url: 'https://example.com/a' }, page('https://example.com/a')],
    ['web_search', { query: 'q', url: 'https://example.com/a' }, page('https://example.com/a')],
    ['web_search', { query: 'q' }, { place: 'a web search' }],
    [
      'mcp__playwright__browser_navigate',
      { url: 'https://example.com/a' },
      page('https://example.com/a')
    ],
    ['mcp__playwright__browser_snapshot', {}, { place: 'a web page' }],
    ['Bash', { command: 'orca goto --url https://example.com/a' }, page('https://example.com/a')],
    ['Bash', { command: 'curl -s "https://example.com/a" | jq .' }, page('https://example.com/a')]
  ])('%s %j', (name, input, source) => {
    expect(forkWebMemorySource(call(name, input))).toEqual(source)
  })

  it('leaves out other tools, a call that failed and a page of this computer', () => {
    for (const other of [
      call('Read', { file_path: '/notes/https://example.com' }),
      call('Bash', { command: 'git clone https://example.com/a.git' }),
      call('mcp__notes__search_notes', { query: 'https://example.com' }),
      call('Bash', { command: 'curl http://localhost:3000/health' }),
      call('WebFetch', { url: 'https://example.com' }, 'failed')
    ]) {
      expect(forkWebMemorySource(other)).toBeNull()
    }
  })

  it('keeps no login, query or fragment of an address', () => {
    const input = { url: 'https://me:pw@example.com/a?token=abc#part' }
    expect(forkWebMemorySource(call('WebFetch', input))).toEqual(page('https://example.com/a'))
  })
})
