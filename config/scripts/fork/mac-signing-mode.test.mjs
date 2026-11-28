import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { devMacSigningEnv } from './dev-build.mjs'
import {
  findIdentityLine,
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
    expect(planForkMacSigning({})).toEqual({ mode: 'self-signed', missing: [] })
    expect(planForkMacSigning({ FORK_MAC_DEVID_P12_B64: '  ', ...NOTARY }).mode).toBe('self-signed')
  })

  it('takes Developer ID once the p12 is set and names every secret still missing', () => {
    expect(planForkMacSigning({ FORK_MAC_DEVID_P12_B64: 'abc' })).toEqual({
      mode: 'developer-id',
      missing: [
        'FORK_MAC_DEVID_P12_PASSWORD',
        'FORK_APPLE_API_KEY_P8_B64',
        'FORK_APPLE_API_KEY_ID',
        'FORK_APPLE_API_ISSUER'
      ]
    })
    const full = { FORK_MAC_DEVID_P12_B64: 'abc', FORK_MAC_DEVID_P12_PASSWORD: 'pw', ...NOTARY }
    expect(planForkMacSigning(full)).toEqual({ mode: 'developer-id', missing: [] })
  })

  it('the mode command prints self-signed and succeeds with the secrets absent', () => {
    const out = spawnSync('node', [SCRIPT, 'mode'], {
      env: { PATH: process.env.PATH },
      encoding: 'utf8'
    })
    expect(out.status).toBe(0)
    expect(out.stdout.trim()).toBe('mode=self-signed')
  })

  it('the mode command fails a half-set Developer ID configuration', () => {
    const out = spawnSync('node', [SCRIPT, 'mode'], {
      env: { PATH: process.env.PATH, FORK_MAC_DEVID_P12_B64: 'abc' },
      encoding: 'utf8'
    })
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('FORK_MAC_DEVID_P12_PASSWORD')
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
      CSC_NAME: '0123456789abcdef0123456789abcdef01234567',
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
