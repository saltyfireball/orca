import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { devMacSigningEnv } from './dev-build.mjs'
import {
  findIdentityLine,
  designatedRequirement,
  isDeveloperIdRequirement,
  isSignedByTeam,
  planDevMacSigning,
  planForkMacSigning,
  teamIdFromCertSubject
} from './mac-signing-mode.mjs'

const SCRIPT = resolve(import.meta.dirname, 'mac-signing-mode.mjs')
const DEVID_LINE =
  '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Developer ID Application: Example Co (ABCDE12345)"'
const SELF_LINE = '  2) C5E8485CB550EDEA627FDA93EAD7CF1975ED3710 "Orca Fork Code Signing"'
const IDENTITIES = `${DEVID_LINE}\n${SELF_LINE}\n     2 valid identities found\n`
const NOTARY = {
  FORK_APPLE_API_KEY_P8_B64: 'x',
  FORK_APPLE_API_KEY_ID: 'KEYID12345',
  FORK_APPLE_API_ISSUER: 'issuer'
}

describe('planForkMacSigning', () => {
  it('stays self-signed with no secrets, whatever else is set', () => {
    expect(planForkMacSigning({})).toEqual({
      mode: 'self-signed',
      notarize: false,
      missing: [],
      partialNotary: []
    })
    expect(planForkMacSigning({ FORK_MAC_DEVID_P12_B64: '  ', ...NOTARY }).mode).toBe('self-signed')
  })

  it('takes Developer ID without notarization from the p12 and its password alone', () => {
    const plan = planForkMacSigning({
      FORK_MAC_DEVID_P12_B64: 'abc',
      FORK_MAC_DEVID_P12_PASSWORD: 'pw'
    })
    expect(plan).toEqual({ mode: 'developer-id', notarize: false, missing: [], partialNotary: [] })
  })

  it('names the password when only the p12 is set', () => {
    expect(planForkMacSigning({ FORK_MAC_DEVID_P12_B64: 'abc' }).missing).toEqual([
      'FORK_MAC_DEVID_P12_PASSWORD'
    ])
  })

  it('notarizes only with the whole API key, and flags a part of it', () => {
    const base = { FORK_MAC_DEVID_P12_B64: 'abc', FORK_MAC_DEVID_P12_PASSWORD: 'pw' }
    expect(planForkMacSigning({ ...base, ...NOTARY })).toEqual({
      mode: 'developer-id',
      notarize: true,
      missing: [],
      partialNotary: []
    })
    expect(planForkMacSigning({ ...base, FORK_APPLE_API_KEY_ID: 'K' }).partialNotary).toEqual([
      'FORK_APPLE_API_KEY_P8_B64',
      'FORK_APPLE_API_ISSUER'
    ])
  })

  it('the mode command prints self-signed and succeeds with the secrets absent', () => {
    const out = spawnSync('node', [SCRIPT, 'mode'], {
      env: { PATH: process.env.PATH },
      encoding: 'utf8'
    })
    expect(out.status).toBe(0)
    expect(out.stdout.trim()).toBe('mode=self-signed\nnotarize=false')
  })

  it('the mode command prints developer-id without notarization for the p12 and password', () => {
    const out = spawnSync('node', [SCRIPT, 'mode'], {
      env: {
        PATH: process.env.PATH,
        FORK_MAC_DEVID_P12_B64: 'abc',
        FORK_MAC_DEVID_P12_PASSWORD: 'pw'
      },
      encoding: 'utf8'
    })
    expect(out.status).toBe(0)
    expect(out.stdout.trim()).toBe('mode=developer-id\nnotarize=false')
  })

  it('the mode command fails a p12 without its password and a part of the API key', () => {
    const run = (extra) =>
      spawnSync('node', [SCRIPT, 'mode'], {
        env: { PATH: process.env.PATH, FORK_MAC_DEVID_P12_B64: 'abc', ...extra },
        encoding: 'utf8'
      })
    const noPassword = run({})
    expect(noPassword.status).toBe(1)
    expect(noPassword.stderr).toContain('FORK_MAC_DEVID_P12_PASSWORD')
    const partial = run({ FORK_MAC_DEVID_P12_PASSWORD: 'pw', FORK_APPLE_API_KEY_ID: 'K' })
    expect(partial.status).toBe(1)
    expect(partial.stderr).toContain('FORK_APPLE_API_KEY_P8_B64')
  })
})

describe('teamIdFromCertSubject', () => {
  it('reads the OU of an RFC2253 subject, not the common name', () => {
    expect(
      teamIdFromCertSubject(
        'UID=ABCDE12345,CN=Developer ID Application: Example Co (ABCDE12345),OU=ABCDE12345,O=Example Co,C=US'
      )
    ).toBe('ABCDE12345')
    expect(teamIdFromCertSubject('CN=Orca Fork Code Signing')).toBeNull()
    expect(teamIdFromCertSubject('CN=x,OU=short')).toBeNull()
  })

  it('the team-id command reads stdin', () => {
    const out = execFileSync('node', [SCRIPT, 'team-id'], {
      input: 'CN=x,OU=ABCDE12345,O=y',
      encoding: 'utf8'
    })
    expect(out.trim()).toBe('ABCDE12345')
  })
})

describe('isDeveloperIdRequirement', () => {
  const requirement = (ou) =>
    `identifier "com.saltyfireball.orca" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ${ou}`

  it('accepts the team id unquoted, as codesign prints it, and quoted', () => {
    expect(isDeveloperIdRequirement(requirement('ABCDE12345'), 'ABCDE12345')).toBe(true)
    expect(isDeveloperIdRequirement(`${requirement('"ABCDE12345"')}\n`, 'ABCDE12345')).toBe(true)
  })

  it('refuses another, longer or prefixed team id, another app and a hash requirement', () => {
    expect(isDeveloperIdRequirement(requirement('ZYXWV98765'), 'ABCDE12345')).toBe(false)
    expect(isDeveloperIdRequirement(requirement('ABCDE12345X'), 'ABCDE12345')).toBe(false)
    expect(isDeveloperIdRequirement(requirement('"ABCDE12345X"'), 'ABCDE12345')).toBe(false)
    expect(isDeveloperIdRequirement(requirement('XABCDE12345'), 'ABCDE12345')).toBe(false)
    expect(
      isDeveloperIdRequirement(`${requirement('ABCDE12345')} or anchor apple`, 'ABCDE12345')
    ).toBe(false)
    expect(
      isDeveloperIdRequirement(requirement('ABCDE12345').replace('orca"', 'other"'), 'ABCDE12345')
    ).toBe(false)
    expect(
      isDeveloperIdRequirement(
        'identifier "com.saltyfireball.orca" and certificate leaf = H"c5e8485cb550edea627fda93ead7cf1975ed3710"',
        'ABCDE12345'
      )
    ).toBe(false)
    expect(isDeveloperIdRequirement(requirement('ABCDE12345'), '')).toBe(false)
  })

  it('the developer-id-requirement command exits by the match', () => {
    const run = (input, team) =>
      spawnSync('node', [SCRIPT, 'developer-id-requirement'], {
        env: { PATH: process.env.PATH, ORCA_MAC_TEAM_ID: team },
        input,
        encoding: 'utf8'
      }).status
    expect(run(requirement('ABCDE12345'), 'ABCDE12345')).toBe(0)
    expect(run(requirement('ABCDE12345'), 'ZYXWV98765')).toBe(1)
  })
})

describe('designatedRequirement', () => {
  it('reads the requirement from stdout joined with the stderr path line, as codesign splits them', () => {
    const stderr = 'Executable=/x/Blackfish.app/Contents/MacOS/Blackfish\n'
    const stdout =
      'designated => identifier "com.saltyfireball.orca" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ABCDE12345\n'
    expect(isDeveloperIdRequirement(designatedRequirement(stderr), 'ABCDE12345')).toBe(false)
    expect(
      isDeveloperIdRequirement(designatedRequirement(`${stdout}${stderr}`), 'ABCDE12345')
    ).toBe(true)
  })
})

describe('isSignedByTeam', () => {
  const shown = (flags, team) =>
    `Executable=/x/Blackfish.app/Contents/MacOS/Blackfish\nCodeDirectory v=20500 size=1 flags=${flags} hashes=1\nTeamIdentifier=${team}\n`
  it('wants the team and the hardened runtime, and refuses ad-hoc output', () => {
    expect(isSignedByTeam(shown('0x10000(runtime)', 'ABCDE12345'), 'ABCDE12345')).toBe(true)
    expect(isSignedByTeam(shown('0x10000(runtime)', 'ZYXWV98765'), 'ABCDE12345')).toBe(false)
    expect(isSignedByTeam(shown('0x0(none)', 'ABCDE12345'), 'ABCDE12345')).toBe(false)
    expect(isSignedByTeam(shown('0x20002(adhoc,linker-signed)', 'not set'), 'ABCDE12345')).toBe(
      false
    )
  })
})

describe('dev lane identity', () => {
  it('stays self-signed unless FORK_MAC_DEVID_IDENTITY is set', () => {
    expect(planDevMacSigning({}, IDENTITIES).mode).toBe('self-signed')
    expect(devMacSigningEnv({}, '')).toEqual({
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
      CSC_NAME: 'Orca Fork Code Signing'
    })
    expect(devMacSigningEnv({ CSC_NAME: 'Other' }, '').CSC_NAME).toBe('Other')
  })

  it('picks a Developer ID identity by name or SHA-1 and reads its team', () => {
    const expected = {
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
      CSC_NAME: '0123456789ABCDEF0123456789ABCDEF01234567',
      ORCA_MAC_RELEASE: '1',
      ORCA_MAC_TEAM_ID: 'ABCDE12345'
    }
    for (const named of [
      'Developer ID Application: Example Co',
      '0123456789ABCDEF0123456789ABCDEF01234567'
    ]) {
      const plan = planDevMacSigning({ FORK_MAC_DEVID_IDENTITY: named }, IDENTITIES)
      expect(plan).toEqual({ mode: 'developer-id', notarized: false, buildEnv: expected })
    }
  })

  it('names the identity the way the keychain prints it, which is how electron-builder matches it', () => {
    const line = IDENTITIES.split('\n').find((entry) => entry.includes('Developer ID Application'))
    const { buildEnv } = planDevMacSigning({ FORK_MAC_DEVID_IDENTITY: 'Example Co' }, IDENTITIES)
    expect(line).toContain(buildEnv.CSC_NAME)
  })

  it('notarizes only with the whole API key env, and refuses part of it', () => {
    const base = { FORK_MAC_DEVID_IDENTITY: 'Developer ID Application' }
    const api = { APPLE_API_KEY: '/k.p8', APPLE_API_KEY_ID: 'K', APPLE_API_ISSUER: 'I' }
    expect(planDevMacSigning({ ...base, ...api }, IDENTITIES).notarized).toBe(true)
    expect(() => planDevMacSigning({ ...base, APPLE_API_KEY: '/k.p8' }, IDENTITIES)).toThrow('none')
  })

  it('refuses an unknown, ambiguous or non-Developer-ID identity', () => {
    expect(() => planDevMacSigning({ FORK_MAC_DEVID_IDENTITY: 'nobody' }, IDENTITIES)).toThrow(
      'matches no'
    )
    expect(() => planDevMacSigning({ FORK_MAC_DEVID_IDENTITY: 'Orca Fork' }, IDENTITIES)).toThrow(
      'not a Developer ID'
    )
    expect(findIdentityLine(`${DEVID_LINE}\n${DEVID_LINE}`, 'Example')).toBeNull()
  })
})

describe('fork-sync workflow', () => {
  const workflow = readFileSync(
    resolve(import.meta.dirname, '../../../.github/workflows/fork-sync.yml'),
    'utf8'
  )
  const buildMac = workflow.slice(workflow.indexOf('  build-mac:'))

  it('keeps the self-signed import behind the mode it was chosen for, with its pin unchanged', () => {
    const step = buildMac.slice(buildMac.indexOf('- name: Import the fork signing identity'))
    expect(step.split('\n').slice(0, 3).join('\n')).toContain(
      "steps.signing.outputs.mode == 'self-signed'"
    )
    expect(step).toContain('CSC_NAME: Orca Fork Code Signing')
    expect(step).toContain('FORK_MAC_CERT_SHA1: c5e8485cb550edea627fda93ead7cf1975ed3710')
    expect(step).toContain('sudo security add-trusted-cert')
  })

  it('gates the Developer ID import on its mode and never trusts a certificate for it', () => {
    const start = buildMac.indexOf('- name: Import the Developer ID identity')
    const step = buildMac.slice(start, buildMac.indexOf('- name: Import the fork signing identity'))
    expect(step).toContain("steps.signing.outputs.mode == 'developer-id'")
    expect(step).not.toContain('add-trusted-cert')
    expect(
      readFileSync(resolve(import.meta.dirname, 'import-mac-developer-id.sh'), 'utf8')
    ).not.toContain('add-trusted-cert')
  })

  it('names no team, person or certificate hash for the Developer ID path', () => {
    const script = readFileSync(resolve(import.meta.dirname, 'import-mac-developer-id.sh'), 'utf8')
    expect(script).not.toMatch(/\b[A-Z0-9]{10}\b(?<![A-Z]{10})/)
    expect(script).not.toMatch(/[0-9a-f]{40}/)
  })
})
