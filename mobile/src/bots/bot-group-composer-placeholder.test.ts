import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BOT_GROUP_COMPOSER_PLACEHOLDER,
  BOT_GROUP_COMPOSER_PLACEHOLDER_MAX_CHARS
} from './bot-group-composer-placeholder'

const LOCALES = join(import.meta.dirname, '../i18n/locales')

function placeholderOf(file: string): string | undefined {
  const json = JSON.parse(readFileSync(join(LOCALES, file), 'utf8')) as {
    bots?: { groups?: { composerPlaceholder?: string } }
  }
  return json.bots?.groups?.composerPlaceholder
}

describe('group composer placeholder', () => {
  it('is the English catalog text, on one short line', () => {
    expect(placeholderOf('en.json')).toBe(BOT_GROUP_COMPOSER_PLACEHOLDER)
    expect(BOT_GROUP_COMPOSER_PLACEHOLDER).not.toContain('\n')
  })

  it('stays short enough for the pill at 390 pt in every language', () => {
    const lengths = readdirSync(LOCALES)
      .filter((file) => file.endsWith('.json'))
      .map((file) => [file, placeholderOf(file)] as const)
      .filter((entry): entry is readonly [string, string] => typeof entry[1] === 'string')
    expect(lengths.length).toBeGreaterThan(0)
    for (const [file, text] of lengths) {
      expect(text.length, `${file}: "${text}"`).toBeLessThanOrEqual(
        BOT_GROUP_COMPOSER_PLACEHOLDER_MAX_CHARS
      )
    }
  })
})
