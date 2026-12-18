// BAD-1965: a Needs you ask bound for Slack (sanitizeSlackItemAskPayload) carries hidden and
// direction characters as [U+XXXX] marks in its title, questions, reply labels and details, and in
// a prose ask; plain text, right-to-left words included, is unchanged.
import { describe, expect, it } from 'vitest'
import { sanitizeSlackItemAskPayload } from '../../connector-cloud/connector-slack-text'

const HIDDEN = /[​‮]/

describe('Slack item-ask text marks hidden characters (BAD-1965)', () => {
  it('marks a structured ask, and the head line length follows the marked question', () => {
    const result = sanitizeSlackItemAskPayload({
      title: 'Release​ notes',
      questionData: {
        text: 'Ship it?',
        ask: {
          questions: [
            {
              prompt: 'Run notes‮txt.sh now?\nIt touches the build.',
              recommended: 0,
              options: [{ label: 'Ship​ it', detail: 'Deploys‮ now' }, { label: 'Wait' }]
            }
          ]
        }
      }
    })
    if (!result.ok || result.content.mode !== 'structured') {
      throw new Error(`expected a structured ask, got ${JSON.stringify(result)}`)
    }
    const question = result.content.questions[0]!
    expect(result.title).toBe('Release[U+200B] notes')
    expect(question.prompt).toBe('Run notes[U+202E]txt.sh now?\nIt touches the build.')
    expect(question.prompt.slice(0, question.headLength)).toBe('Run notes[U+202E]txt.sh now?')
    expect(question.options.map((option) => option.label)).toEqual(['Ship[U+200B] it', 'Wait'])
    expect(question.options[0]!.detail).toBe('Deploys[U+202E] now')
    expect(question.options[0]!.rawLabelLength).toBe('Ship​ it'.length)
    expect(JSON.stringify(result)).not.toMatch(HIDDEN)
  })

  it('marks a prose ask and leaves plain and right-to-left text as written', () => {
    const prose = sanitizeSlackItemAskPayload({
      title: 'Plan',
      questionData: { text: 'Merge​ the ‮branch?' }
    })
    expect(prose).toEqual({
      ok: true,
      title: 'Plan',
      content: { mode: 'prose', text: 'Merge[U+200B] the [U+202E]branch?' }
    })
    const hebrew = 'שלום עולם?'
    expect(sanitizeSlackItemAskPayload({ title: hebrew, questionData: { text: hebrew } })).toEqual({
      ok: true,
      title: hebrew,
      content: { mode: 'prose', text: hebrew }
    })
  })
})
