// BAD-1950: a Blackfish phone build names the product Blackfish in what it translates; an upstream
// build keeps upstream's words. Runs the real mobile translate wiring's brand step.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  isBlackfishMobileBuild,
  mobileForkBrandTranslation,
  mobileForkProductName
} from './mobile-fork-brand'
import { setForkBrandEnabled } from '../../../../src/shared/fork/brand/fork-brand'

describe('Blackfish phone branding (BAD-1950)', () => {
  beforeEach(() => setForkBrandEnabled(true))
  afterEach(() => setForkBrandEnabled(false))

  it('is a Blackfish build only with the Blackfish provider and a domain', () => {
    expect(isBlackfishMobileBuild('blackfish', 'example.test')).toBe(true)
    expect(isBlackfishMobileBuild('blackfish', ' ')).toBe(false)
    expect(isBlackfishMobileBuild('orca', 'example.test')).toBe(false)
    expect(isBlackfishMobileBuild(undefined, undefined)).toBe(false)
  })

  it('brands a Blackfish build and leaves an upstream build alone', () => {
    const line = 'Open Orca on your computer, then pair {{name}}.'
    const value = line.replace('{{name}}', 'Orca Box')
    expect(mobileForkBrandTranslation(value, 'k', { name: 'Orca Box' }, true)).toBe(
      'Open Blackfish on your computer, then pair Orca Box.'
    )
    expect(mobileForkBrandTranslation(value, 'k', { name: 'Orca Box' }, false)).toBe(value)
    expect(mobileForkProductName('Orca', true)).toBe('Blackfish')
    expect(mobileForkProductName('Orca', false)).toBe('Orca')
  })
})
