// BAD-1969: the runs screen share mode hides: key shapes, an Orca pairing link's code and a link's
// secret-named parameter values; plain text and ordinary links stay.
import { describe, expect, it } from 'vitest'
import { findScreenShareSecrets } from './screen-share-secrets'

const shown = (text: string): string[] =>
  findScreenShareSecrets(text).map(({ start, end }) => text.slice(start, end))

const GITHUB = `ghp_${'a1B2'.repeat(9)}`

describe('findScreenShareSecrets', () => {
  it('finds a key of a known shape', () => {
    expect(shown(`export GITHUB_TOKEN=${GITHUB} and more`)).toEqual([GITHUB])
  })

  it("finds an Orca pairing link's code and a share link's secret parameters", () => {
    expect(shown('Paste orca://pair?code=eyJ2IjoxLCJrIjoiYWJjIn0 in the app')).toEqual([
      'eyJ2IjoxLCJrIjoiYWJjIn0'
    ])
    expect(
      shown(
        'Open https://host.example:8080/#pair=Zm9vYmFyYmF6 or https://x.example/s?id=7&token=Qw3rTy9z'
      )
    ).toEqual(['Zm9vYmFyYmF6', 'Qw3rTy9z'])
  })

  it('merges overlapping runs and leaves plain text and ordinary links alone', () => {
    expect(shown(`https://x.example/cb?token=${GITHUB}`)).toEqual([GITHUB])
    expect(shown('See https://example.com/docs?page=2&lang=en for the token docs.')).toEqual([])
    expect(shown('The code=short value stays.')).toEqual([])
  })
})
