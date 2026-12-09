// Bot rename, pause and purpose from the CLI (BAD-1096, FORK.md "Bot profile from the CLI"): a bot's
// purpose is its SOUL.md description (the first paragraph that isn't a heading, as soulDescription
// reads it); a purpose edit rewrites that paragraph only and keeps the rest of the file byte for byte.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FORK_BOT_PURPOSE_SET_METHOD = 'fork.bots.purpose.set'
export const FORK_BOT_UNREAD_REQUESTS_METHOD = 'fork.bots.unreadRequests'

export const BOT_PURPOSE_MAX_LENGTH = 1000

/** One line: whitespace runs, newlines included, become one space. */
export function normalizeBotPurpose(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

const Purpose = lazyZodSchema(() =>
  z
    .string()
    .max(BOT_PURPOSE_MAX_LENGTH * 4)
    .transform(normalizeBotPurpose)
    .refine((text) => text.length > 0, 'The purpose is empty.')
    .refine(
      (text) => text.length <= BOT_PURPOSE_MAX_LENGTH,
      `Keep the purpose under ${BOT_PURPOSE_MAX_LENGTH} characters.`
    )
    // A heading would not be read as the description, and the next edit would add another paragraph.
    .refine((text) => !text.startsWith('#'), 'A purpose cannot start with #.')
)

export const ForkBotPurposeSetParams = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1).max(128),
    purpose: Purpose
  })
)

export const ForkBotUnreadRequestsParams = lazyZodSchema(() =>
  z.object({ botId: z.string().min(1).max(128) })
)

export type ForkBotPurposeSetResult = { purpose: string; changed: boolean }
export type ForkBotUnreadRequestsResult = { count: number }

/** `soul` with its description paragraph replaced by `purpose`. With none before the first
 *  subheading (`## How I work`, say), `purpose` goes after the title, or first when there is none, so
 *  a section's own text is never taken for it. The starter line counts as the description. */
export function withSoulPurpose(soul: string, purpose: string): string {
  // Paragraphs at even indexes, the blank-line runs between them at odd ones.
  const parts = soul.split(/(\n\s*\n)/)
  const index = parts.findIndex((part, at) => {
    const text = part.trim()
    return at % 2 === 0 && text.length > 0 && !text.startsWith('#')
  })
  const subheading = parts.findIndex((part, at) => at % 2 === 0 && part.trim().startsWith('##'))
  if (index !== -1 && (subheading === -1 || index < subheading)) {
    const part = parts[index]!
    const lead = /^\s*/.exec(part)![0]
    const trail = /\s*$/.exec(part)![0]
    parts[index] = `${lead}${purpose}${trail}`
    return parts.join('')
  }
  const eol = soul.includes('\r\n') ? '\r\n' : '\n'
  const body = soul.trimStart()
  if (body.length === 0) {
    return `${purpose}${eol}`
  }
  const first = parts.find((part) => part.trim().length > 0)!.trim()
  if (!/^#(?!#)/.test(first)) {
    return `${purpose}${eol}${eol}${body}`
  }
  const rest = body.slice(body.indexOf(first) + first.length)
  return rest.trim().length > 0
    ? `${first}${eol}${eol}${purpose}${rest}`
    : `${first}${eol}${eol}${purpose}${eol}`
}
