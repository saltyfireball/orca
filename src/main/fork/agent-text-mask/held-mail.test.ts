// BAD-2257: `orca gmail send` of a draft with a key in it, against a stand-in for Gmail's API.
import { expect, it } from 'vitest'
import type { GoogleApi } from '../../google/google-api-client'
import { sendGmailDraft } from '../../google/google-gmail-write'

// Made up, and put together at runtime so no secret scanner takes it for a real one.
const KEY = ['ghp', 'FAKE1'.repeat(8).slice(0, 36)].join('_')

const encoded = (text: string) => Buffer.from(text, 'utf8').toString('base64url')

function gmail(subject: string, parts: { mimeType: string; text: string }[]) {
  const writes: { method?: string; url: string; mail: string }[] = []
  const message = {
    id: 'm1',
    threadId: 't1',
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'To', value: 'ada@example.net' },
        { name: 'Subject', value: subject },
        { name: 'In-Reply-To', value: '<first@example.net>' }
      ],
      parts: parts.map(({ mimeType, text }) => ({ mimeType, body: { data: encoded(text) } }))
    }
  }
  const answer = <T>(value: T | null): T => {
    if (value === null) {
      throw new Error('unreadable fake response')
    }
    return value
  }
  const api: GoogleApi = {
    email: 'reader@example.com',
    get: async () => {
      throw new Error('not read')
    },
    find: async (_service, _url, read) => answer(read({ id: 'r-1', message })),
    send: async (_service, write, read) => {
      writes.push({ method: write.method, url: write.url, mail: String(write.raw?.body ?? '') })
      return answer(
        read(
          write.url.endsWith('/drafts/send')
            ? { id: 'm9', threadId: 't1' }
            : { id: 'r-2', message: { id: 'm2', threadId: 't1' } }
        )
      )
    },
    bytes: async () => new Uint8Array()
  }
  return { api, writes }
}

const plain = (text: string) => [{ mimeType: 'text/plain', text }]

/** The saved mail with its encoded body and subject readable. */
function readable(mail: string): string {
  const decoded = mail.replace(/(?:[A-Za-z0-9+/]{4,}={0,2}\r?\n?){2,}/g, (run) =>
    Buffer.from(run, 'base64').toString('utf8')
  )
  return `${mail}\n${decoded}`
}

it.each([
  ['the body', 'Report', plain(`The log says ${KEY}.`), 'the body'],
  ['the subject', `Rotate ${KEY}`, plain('See the log.'), 'the subject'],
  [
    "a link's address in the HTML",
    'Report',
    [
      ...plain('See the log.'),
      { mimeType: 'text/html', text: `<a href="https://example.test/?t=${KEY}">See the log.</a>` }
    ],
    'the body'
  ]
])(
  'does not send a key in %s, and saves a copy without it',
  async (_name, subject, parts, where) => {
    const { api, writes } = gmail(subject, parts)
    const refused = await sendGmailDraft(api, 'gmail:draft:r-1').catch(
      (error: Error) => error.message
    )
    expect(refused).toContain(`Not sent: ${where}`)
    expect(refused).toContain('orca gmail send gmail:draft:r-2')
    expect(refused).not.toContain(KEY)
    // One write: a new draft in the same thread. The draft a person may have written stays.
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ method: 'POST' })
    expect(writes[0]?.url).toMatch(/\/drafts\?uploadType=multipart$/)
    const mail = readable(writes[0]?.mail ?? '')
    expect(mail).toContain('"threadId":"t1"')
    expect(mail).toContain('ada@example.net')
    expect(mail).not.toContain(KEY)
  }
)

it('sends an ordinary mail as it is, with shas, ids and links in it', async () => {
  const text =
    'Fixed in 3a57ac5fcbf6a8858881f9ff0852bb8c20bc6289, see https://example.test/r/1b4e28ba-2fa1-4d3b-9a3f-1c5d2e7f8a90?x=Zm9vYmFy'
  const { api, writes } = gmail('Report', plain(text))
  expect(await sendGmailDraft(api, 'gmail:draft:r-1')).toMatchObject({ messageRef: 'gmail:msg:m9' })
  expect(writes.map(({ url }) => url)).toEqual([expect.stringMatching(/\/drafts\/send$/)])
})
