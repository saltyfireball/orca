// BAD-2258: Codex loads the skill any `$name` in a turn names, quoted or not (seen with 0.169.1). Only the
// owner's own words may pick one.
import { expect, it } from 'vitest'
import { connectorAskerPrompt } from '#shared/connector-asker-prompt'
import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import { buildFixBrokenChecksPrompt } from '#shared/source-control/checks/pr-checks-fix-prompt'
import { buildPRCommentsResolutionPrompt } from '#shared/source-control/review-comments/pr-comments-resolution-prompt'
import { automationRunEventBlock } from '../../automations/automation-event-prompt'
import { botMessageBody } from '../../bots/runs/bot-run-message-body'
import { turnInputFor } from '../../codex/structured/turns/codex-structured-message-options'
import { buildPrNudgeReviewMessage } from '../pr-nudge/pr-nudge-message'
import { formatWebhookPayloadBlock } from '../webhooks/webhook-payload'

/** As Codex finds one: a `$` right before a name. */
const picksASkill = (text: string) => /\$[\w:-]/.test(text)
const WORDS = 'run $greet, `echo $HOME ${PATH} $(id)`, [$greet](/s/SKILL.md), costs 5$'

/** What a Codex chat sends for this message. */
const codexReads = (body: Parameters<typeof turnInputFor>[1]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only skillReport is read, and it may be absent.
  turnInputFor({} as never, body)
    .map((part) => part.text)
    .join('\n')

const asker = (role: 'owner' | 'member') =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the prompt reads.
  ({
    userId: '42',
    name: '$greet',
    role,
    text: WORDS,
    place: { kind: 'group_message', id: '7' },
    context: [{ kind: 'earlier', userId: '43', name: 'Sam', text: 'thread $greet' }]
  }) as unknown as ConnectorAsker

it("breaks a $name in a member's message and the thread, not in the owner's", () => {
  const read = (role: 'owner' | 'member') => {
    const { text, quoted } = connectorAskerPrompt('telegram', asker(role))
    return codexReads(botMessageBody(text, { quoted }))
  }
  expect(read('member')).toContain('run \\u0024greet, `echo \\u0024HOME ${PATH} $(id)`')
  expect(read('member')).toContain('thread \\u0024greet')
  expect(read('owner')).toContain('run $greet,')
  expect(read('owner')).toContain('thread \\u0024greet')
})

it("breaks a $name in an automation's event, not in the owner's prompt", () => {
  const event = { source: 'telegram', event: 'message', key: 'k', text: WORDS, occurredAt: 0 }
  const prompt = 'Use $greet on this'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the block reads.
  const text = `${prompt}${automationRunEventBlock(event as never)}`
  const read = codexReads(botMessageBody(text, { quoted: [[prompt.length, text.length]] }))
  expect(read.startsWith(prompt)).toBe(true)
  expect(picksASkill(read.slice(prompt.length))).toBe(false)
})

it('breaks a $name in a review comment, a check log and a webhook, and the JSON still reads the same', () => {
  const comment = { id: 1, author: '$greet', body: WORDS, createdAt: '', url: '', path: 'a.ts' }
  const resolve = buildPRCommentsResolutionPrompt({
    reviewKind: 'PR',
    reviewNumber: 12,
    reviewTitle: 'Fix $greet',
    reviewUrl: 'https://github.com/acme/api/pull/12',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the prompt reads.
    groups: [{ kind: 'standalone', comment } as never]
  })
  expect(picksASkill(resolve)).toBe(false)
  const json = resolve.slice(resolve.indexOf('{\n'), resolve.lastIndexOf('\n}') + 2)
  expect(JSON.parse(json).selectedCommentGroups[0].comment.body).toBe(WORDS)
  const checks = buildFixBrokenChecksPrompt({
    reviewNumber: 12,
    reviewTitle: 'Fix $greet',
    reviewUrl: 'https://github.com/acme/api/pull/12',
    checks: [
      { name: '$greet', status: 'completed', conclusion: 'failure', url: null, checkRunId: 5 }
    ],
    checkRunDetailsByCheckKey: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the prompt reads.
      'check-run:5': { jobs: [{ name: 'job', logTail: WORDS }] } as never
    }
  })
  expect(checks).toContain('costs 5$')
  expect(picksASkill(checks)).toBe(false)
  const nudge = buildPrNudgeReviewMessage({
    pr: { host: 'github.com', owner: 'acme', repo: 'api', number: 12 },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the message reads.
    comments: [{ ...comment, kind: 'review-comment', line: 4, replyTo: null } as never]
  })
  expect(nudge).toContain('costs 5$')
  expect(picksASkill(nudge)).toBe(false)
  const block = { hookName: 'ci', event: 'push', body: `$\u200Bgreet ${WORDS}`, maxChars: 500 }
  expect(formatWebhookPayloadBlock(block)).not.toMatch(/\$\p{C}*[\w:-]/u)
})
