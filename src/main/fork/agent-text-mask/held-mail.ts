// BAD-2257: whether a Gmail draft about to be sent holds a key, and its words without it.
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import type { GoogleApi } from '../../google/google-api-client'
import { header, type Message } from '../../google/google-gmail-message'
import { gmailBodyText } from '../../google/google-gmail-read'

type Part = NonNullable<Message['payload']>

/** The HTML as it is sent: a link's address is not in the text a reader sees. */
function htmlHoldsKey(part: Part | undefined): boolean {
  if (part?.mimeType === 'text/html' && part.body?.data) {
    const html = Buffer.from(part.body.data, 'base64url').toString('utf8')
    return redactPostText(html) !== html
  }
  return part?.parts?.some(htmlHoldsKey) ?? false
}

/** Null when nothing has to come out. */
export async function forkMaskedMail(
  api: GoogleApi,
  message: Message
): Promise<{ subject: string; body: string; where: string } | null> {
  const subject = header(message, 'Subject') ?? ''
  const body = await gmailBodyText(api, message, { preserveWhitespace: true })
  const masked = { subject: redactPostText(subject), body: redactPostText(body) }
  const where = [
    ...(masked.subject === subject ? [] : ['subject']),
    ...(masked.body === body && !htmlHoldsKey(message.payload) ? [] : ['body'])
  ]
  return where.length > 0 ? { ...masked, where: where.join(' and ') } : null
}
