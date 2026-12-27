import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotLaunch } from '../../shared/bots/chats/bot-launch'
import { formatBotSetResult, readBotLaunchChange, selectBotsToSet } from './bot-set-handlers'
import {
  forkBotDefaultLaunch,
  forkBotLaunchAfter,
  withForkBotDefaultLaunch
} from '../../shared/fork/launch-defaults/launch-defaults-bot'
import { botShowRow, formatBotShow, readBotTidyUpFlag } from './bot-set-tidy-up'

const bot = (name: string, agent = 'claude', launch?: Bot['launch']): Bot =>
  ({ id: `id-${name}`, name, agent, ...(launch ? { launch } : {}) }) as Bot

const flags = (entries: Record<string, string | boolean>) => new Map(Object.entries(entries))

describe('orca bot set', () => {
  it('reads the change, and refuses nothing to set or --clear with a model', () => {
    expect(readBotLaunchChange(flags({ model: 'opus', effort: 'medium' }))).toEqual({
      model: 'opus',
      effort: 'medium'
    })
    expect(readBotLaunchChange(flags({ clear: true }))).toEqual({
      clear: true
    })
    expect(() => readBotLaunchChange(flags({}))).toThrow('Say what to set')
    expect(() => readBotLaunchChange(flags({ clear: true, model: 'opus' }))).toThrow('--clear')
    for (const blank of ['', ' ']) {
      expect(() => readBotLaunchChange(flags({ model: blank, effort: 'low' }))).toThrow(
        '--model needs a value'
      )
      expect(() => readBotLaunchChange(flags({ model: 'opus', effort: blank }))).toThrow(
        '--effort needs a value'
      )
    }
  })

  it('picks one bot by name or id, or all of an agent', () => {
    const bots = [bot('Dispatcher'), bot('Ada'), bot('Coder', 'codex')]
    expect(selectBotsToSet(bots, { bot: 'dispatcher', all: false }, {}).map((b) => b.name)).toEqual(
      ['Dispatcher']
    )
    expect(selectBotsToSet(bots, { bot: 'id-Ada', all: false }, {})[0]?.name).toBe('Ada')
    expect(
      selectBotsToSet(bots, { all: true, agent: 'claude' }, { model: 'opus' }).map((b) => b.name)
    ).toEqual(['Dispatcher', 'Ada'])
    expect(selectBotsToSet(bots, { all: true }, { clear: true })).toHaveLength(3)
  })

  it('refuses no selection, both, an unknown bot and a model across agents', () => {
    const bots = [bot('Ada'), bot('Coder', 'codex')]
    expect(() => selectBotsToSet(bots, { all: false }, {})).toThrow('--bot <name>')
    expect(() => selectBotsToSet(bots, { bot: 'Ada', all: true }, {})).toThrow('--bot <name>')
    expect(() => selectBotsToSet(bots, { bot: 'Nope', all: false }, {})).toThrow('No bot named')
    expect(() => selectBotsToSet(bots, { all: true }, { model: 'opus' })).toThrow('--agent')
  })

  it('prints each bot changed', () => {
    expect(
      formatBotSetResult({
        bots: [
          {
            id: '1',
            name: 'Ada',
            agent: 'claude',
            launch: { model: 'claude-opus-5-5', options: { effort: 'medium' } }
          },
          { id: '2', name: 'Dispatcher', agent: 'claude', launch: null }
        ]
      })
    ).toBe(
      'Ada (claude): model claude-opus-5-5, effort medium\nDispatcher (claude): native chat defaults'
    )
  })
})

describe('bot launch changes', () => {
  it('sets the model and effort, a new model keeping the other choices (BAD-1897)', () => {
    const current = {
      model: 'fable',
      options: { effort: 'high', fastMode: 'true' }
    }
    expect(forkBotLaunchAfter(current, { model: 'opus', effort: 'medium' }, 'claude')).toEqual({
      model: 'opus',
      options: { effort: 'medium', fastMode: 'true' }
    })
    expect(forkBotLaunchAfter(current, { model: 'haiku' }, 'claude')).toEqual({
      model: 'haiku',
      options: { effort: 'high', fastMode: 'true' }
    })
    expect(forkBotLaunchAfter(current, { effort: 'low' }, 'claude')).toEqual({
      model: 'fable',
      options: { effort: 'low', fastMode: 'true' }
    })
    expect(forkBotLaunchAfter(current, { clear: true }, 'claude')).toBeNull()
  })

  it('refuses a new Pi model that is not a provider/id', () => {
    const current = { model: 'example/old', options: { effort: 'low' } }
    expect(() => forkBotLaunchAfter(current, { model: 'bare-model' }, 'pi')).toThrow('provider/id')
    expect(forkBotLaunchAfter(current, { model: 'example/new' }, 'pi')).toEqual({
      model: 'example/new',
      options: { effort: 'low' }
    })
  })
})

describe('the bot launch default', () => {
  const settings = {
    forkLaunchDefaults: {
      bot: { claude: { model: 'claude-opus-5-5', effort: 'medium' } }
    }
  }

  it('is the "bot" kind for the bot agent, and unset is none', () => {
    expect(forkBotDefaultLaunch(settings, 'claude')).toEqual({
      model: 'claude-opus-5-5',
      options: { effort: 'medium' }
    })
    expect(forkBotDefaultLaunch(settings, 'codex')).toBeUndefined()
    expect(forkBotDefaultLaunch({}, 'claude')).toBeUndefined()
    expect(forkBotDefaultLaunch(undefined, 'claude')).toBeUndefined()
  })

  type Create = { name: string; agent?: string; launch?: BotLaunch }

  it('fills only a create without a launch, on claude when no agent is named', () => {
    const plain: Create = { name: 'Milo' }
    expect(withForkBotDefaultLaunch(plain, settings)).toEqual({
      name: 'Milo',
      launch: { model: 'claude-opus-5-5', options: { effort: 'medium' } }
    })
    const router: Create = { name: 'Dispatcher', launch: { model: 'haiku' } }
    expect(withForkBotDefaultLaunch(router, settings)).toBe(router)
    expect(withForkBotDefaultLaunch(plain, {})).toBe(plain)
  })
})

describe('orca bot set --tidy-up', () => {
  it('reads off, on, night and week, and refuses anything else', () => {
    expect(readBotTidyUpFlag(flags({}))).toBeUndefined()
    expect(readBotTidyUpFlag(flags({ 'tidy-up': 'off' }))).toEqual({ on: false })
    expect(readBotTidyUpFlag(flags({ 'tidy-up': 'ON' }))).toEqual({ on: true })
    expect(readBotTidyUpFlag(flags({ 'tidy-up': 'week' }))).toEqual({ on: true, every: 'week' })
    expect(readBotTidyUpFlag(flags({ 'tidy-up': 'night' }))).toEqual({ on: true, every: 'night' })
    expect(() => readBotTidyUpFlag(flags({ 'tidy-up': 'daily' }))).toThrow('--tidy-up takes')
  })

  it('prints the change and shows the setting with its defaults', () => {
    expect(
      formatBotSetResult({
        bots: [
          {
            id: '1',
            name: 'Ada',
            agent: 'claude',
            launch: null,
            tidyUp: { on: false, every: 'night', at: '03:00' }
          }
        ]
      })
    ).toBe('Ada (claude): native chat defaults\n  tidy-up: off')
    const row = botShowRow(bot('Ada'))
    expect(row.tidyUp).toEqual({ on: true, every: 'night', at: '03:00' })
    expect(formatBotShow({ bot: row })).toBe(
      'Ada (claude)  id: id-Ada\n  launch: native chat defaults\n  tidy-up: on, each night\n  approves tool requests: the owner only'
    )
  })
})
