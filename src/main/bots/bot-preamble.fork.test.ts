// Fork tests of the bot preamble (BAD-715 "Nothing waits on the owner"). Kept apart from upstream's
// bot-preamble tests, which upstream cut from its suite.
import { describe, expect, it } from 'vitest'
import { BOT_WORK_CHOICE_DEFAULTS } from '../../shared/bots/settings/bot-work-choice-values'
import { botGuideNote } from '../../shared/bots/settings/bot-work-choice-texts'
import { buildBotPreamble } from './turns/bot-preamble'

const preambleOf = () =>
  buildBotPreamble({ name: 'Reviewer', agent: 'claude', soul: null, memory: null })

describe('buildBotPreamble (fork)', () => {
  it('merges a green pull request it owns, and says ready to merge only where it may not', () => {
    expect(preambleOf()).toContain('automations watch-pr <owner/repo#n> --bot <you>')
    // The recipe is printed with the automations guide (upstream v1.4.327), however the bot works.
    for (const choices of [null, BOT_WORK_CHOICE_DEFAULTS]) {
      const recipe = botGuideNote(choices, ['orca-cli/automations'])
      expect(recipe).toContain('merge it (`gh pr merge`) when you own the repository')
      expect(recipe).toContain('where you may not merge, say once that it is ready to merge')
    }
  })

  it('does not park work on the owner: decisions go to the delegating bot first, hard gates stay', () => {
    const preamble = preambleOf()
    expect(preamble).toContain('Nothing waits on your owner.')
    expect(preamble).toContain(
      'A decision goes first to the bot or coordinator that gave you the work'
    )
    expect(preamble).toContain('sending to other people (mail or messages), secrets and sign-ins')
    expect(preamble).toContain('You may merge your own pull requests in a repository you own')
    expect(preamble).toContain('a review for anyone else is a comment review')
  })

  it('names saved agent profiles and the --profile flag (BAD-741)', () => {
    expect(preambleOf()).toContain(
      "profiles list`; when one fits a worker's job, add `--profile <name>`"
    )
  })

  it('tells the bot to put owner steps in --steps-file and not to say below or above', () => {
    const preamble = preambleOf()
    expect(preamble).toContain('--steps-file')
    expect(preamble).toContain('never the words below or above about steps')
  })
})
