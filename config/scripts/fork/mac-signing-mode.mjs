#!/usr/bin/env node
// Which identity signs a fork Mac build (BAD-971, FORK.md "Signing"): an Apple Developer ID
// Application identity with hardened runtime (and notarization when the API key exists) when its secrets exist, else the
// fork's self-signed certificate. Nothing about the identity is written here: the workflow reads the
// identity's SHA-1 and team id from the imported certificate.
//
//   node config/scripts/fork/mac-signing-mode.mjs mode       prints mode=developer-id|self-signed and notarize=true|false
//                                                            (to $GITHUB_OUTPUT when set), reads the env
//   node config/scripts/fork/mac-signing-mode.mjs team-id    reads `openssl x509 -subject` text on stdin
//   node config/scripts/fork/mac-signing-mode.mjs developer-id-requirement
//                                                            checks the `codesign -d -r-` requirement on stdin
//                                                            against ORCA_MAC_TEAM_ID
import { appendFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const DEVID_IDENTITY_ENV = ['FORK_MAC_DEVID_P12_B64', 'FORK_MAC_DEVID_P12_PASSWORD']
export const DEVID_NOTARY_ENV = [
  'FORK_APPLE_API_KEY_P8_B64',
  'FORK_APPLE_API_KEY_ID',
  'FORK_APPLE_API_ISSUER'
]

const isSet = (env, key) => typeof env[key] === 'string' && env[key].trim().length > 0

/**
 * The Developer ID path is chosen by its p12 alone and needs its password. Notarization is optional:
 * it runs only with the whole App Store Connect key (all three FORK_APPLE_API_KEY* secrets); a part
 * of the key fails the build instead of silently shipping unnotarized.
 */
export function planForkMacSigning(env) {
  if (!isSet(env, DEVID_IDENTITY_ENV[0])) {
    return { mode: 'self-signed', notarize: false, missing: [], partialNotary: [] }
  }
  const missing = DEVID_IDENTITY_ENV.slice(1).filter((key) => !isSet(env, key))
  const absent = DEVID_NOTARY_ENV.filter((key) => !isSet(env, key))
  const partial = absent.length === DEVID_NOTARY_ENV.length ? [] : absent
  return {
    mode: 'developer-id',
    notarize: absent.length === 0,
    missing,
    partialNotary: partial
  }
}

/** The ten-character Apple team id in an `openssl x509 -noout -subject` line (OU of a Developer ID). */
export function teamIdFromCertSubject(subject) {
  const match = /(?:^|[,/\s])OU\s*=\s*([A-Z0-9]{10})(?=$|[,/\s])/m.exec(subject)
  return match ? match[1] : null
}

export const FORK_MAC_BUNDLE_ID = 'com.saltyfireball.orca'

/**
 * Whether `codesign -d -r-` printed a Developer ID requirement for this app and team. codesign
 * quotes the team id only when it needs quoting, so both forms pass; the id is pinned at the end.
 */
export function isDeveloperIdRequirement(requirement, teamId) {
  if (!/^[A-Z0-9]{10}$/.test(teamId ?? '')) {
    return false
  }
  const text = requirement.trim()
  return (
    text.startsWith(`identifier "${FORK_MAC_BUNDLE_ID}" and anchor apple generic and `) &&
    text.includes('certificate 1[field.1.2.840.113635.100.6.2.6]') &&
    text.includes('certificate leaf[field.1.2.840.113635.100.6.1.13]') &&
    new RegExp(` and certificate leaf\\[subject\\.OU\\] = (?:"${teamId}"|${teamId})$`).test(text)
  )
}

/** The requirement text of `codesign -d -r-`, which prints it on stdout and the path on stderr: pass both. */
export function designatedRequirement(codesignOutput) {
  return /^designated => (.*)$/m.exec(codesignOutput)?.[1] ?? ''
}

/** Whether `codesign -dvv` output shows a signature of this team with the hardened runtime. */
export function isSignedByTeam(codesignOutput, teamId) {
  return (
    /^[A-Z0-9]{10}$/.test(teamId ?? '') &&
    new RegExp(`^TeamIdentifier=${teamId}$`, 'm').test(codesignOutput) &&
    /^CodeDirectory .*flags=\S*runtime/m.test(codesignOutput)
  )
}

/** The identity line of `security find-identity -v -p codesigning` that a name or SHA-1 qualifier picks. */
export function findIdentityLine(identitiesOutput, qualifier) {
  const wanted = qualifier.trim().toLowerCase()
  const lines = identitiesOutput
    .split('\n')
    .filter((line) => /^\s*\d+\)\s+[0-9A-Fa-f]{40}\s+"/.test(line))
    .filter((line) => line.toLowerCase().includes(wanted))
  return lines.length === 1 ? lines[0] : null
}

/**
 * The Mac dev lane (dev-build.mjs): a Developer ID identity from the login keychain named by
 * FORK_MAC_DEVID_IDENTITY (its name or SHA-1) when it is set; else the self-signed one. Notarizes
 * when the same App Store Connect key env the release uses is present (APPLE_API_KEY, APPLE_API_KEY_ID,
 * APPLE_API_ISSUER), which keeps the app's TCC identity across dev builds.
 */
export function planDevMacSigning(env, identitiesOutput) {
  const named = env.FORK_MAC_DEVID_IDENTITY?.trim()
  if (!named) {
    return { mode: 'self-signed', buildEnv: {}, notarized: false }
  }
  const line = findIdentityLine(identitiesOutput, named)
  if (!line) {
    throw new Error(
      `FORK_MAC_DEVID_IDENTITY "${named}" matches no single valid code-signing identity in the keychain`
    )
  }
  if (!line.includes('Developer ID Application')) {
    throw new Error(`FORK_MAC_DEVID_IDENTITY "${named}" is not a Developer ID Application identity`)
  }
  // As `security find-identity` prints it: electron-builder finds the identity by a case-sensitive
  // substring of that line and, with a custom sign function, skips signing silently when it finds none.
  const sha1 = /[0-9A-Fa-f]{40}/.exec(line)[0]
  const team = /\(([A-Z0-9]{10})\)"\s*$/.exec(line)?.[1]
  if (!team) {
    throw new Error(`Cannot read the team id from the identity "${named}"`)
  }
  const apiKeys = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']
  const present = apiKeys.filter((key) => env[key]?.trim())
  if (present.length !== 0 && present.length !== apiKeys.length) {
    throw new Error(`Set all of ${apiKeys.join(', ')} to notarize, or none`)
  }
  return {
    mode: 'developer-id',
    notarized: present.length === apiKeys.length,
    buildEnv: {
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
      CSC_NAME: sha1,
      ORCA_MAC_RELEASE: '1',
      ORCA_MAC_TEAM_ID: team
    }
  }
}

function main(argv) {
  const [command] = argv
  if (command === 'mode') {
    const plan = planForkMacSigning(process.env)
    if (plan.missing.length > 0) {
      console.error(
        `::error::FORK_MAC_DEVID_P12_B64 is set, so these secrets must be set too: ${plan.missing.join(', ')}`
      )
      process.exitCode = 1
      return
    }
    if (plan.partialNotary.length > 0) {
      console.error(
        `::error::Notarization needs all three FORK_APPLE_API_KEY* secrets or none; missing: ${plan.partialNotary.join(', ')}`
      )
      process.exitCode = 1
      return
    }
    const lines = [`mode=${plan.mode}`, `notarize=${plan.notarize}`]
    console.log(lines.join('\n'))
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
    }
    return
  }
  if (command === 'team-id') {
    const team = teamIdFromCertSubject(readFileSync(0, 'utf8'))
    if (!team) {
      console.error('The certificate subject has no 10-character OU (Apple team id)')
      process.exitCode = 1
      return
    }
    console.log(team)
    return
  }
  if (command === 'developer-id-requirement') {
    if (!isDeveloperIdRequirement(readFileSync(0, 'utf8'), process.env.ORCA_MAC_TEAM_ID)) {
      console.error(
        `::error::Expected a Developer ID designated requirement for ${FORK_MAC_BUNDLE_ID} and the signing team`
      )
      process.exitCode = 1
    }
    return
  }
  console.error('Usage: mac-signing-mode.mjs mode|team-id|developer-id-requirement')
  process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main(process.argv.slice(2))
}
