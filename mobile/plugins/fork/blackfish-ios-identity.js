// Blackfish (BAD-1892): the identity of the Blackfish iPhone app. A build made with the Blackfish
// provider (EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER=blackfish and EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN)
// is its own app: its own bundle id, name and Apple team, so it installs beside upstream's Orca app
// and push.<domain> reaches it. The bundle id is also the APNs topic, so it is the domain reversed,
// then `.blackfish`: the same value blackfish-push deploys as APNS_TOPIC ({domain-reversed}.blackfish).
// Any other build keeps upstream's identity untouched.
//
//   BLACKFISH_IOS_BUNDLE_ID  overrides the derived bundle id (then set the push Worker's topic to match)
//   BLACKFISH_IOS_APP_NAME   the name on the Home Screen, default Blackfish
//   BLACKFISH_APPLE_TEAM_ID  the Apple developer team that signs it
//   BLACKFISH_IOS_BUILD_NUMBER  the build number (CFBundleVersion), default app.json's

const DEFAULT_APP_NAME = 'Blackfish'
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/
const TEAM_ID = /^[A-Z0-9]{10}$/
const BUILD_NUMBER = /^\d{1,18}$/

/** The APNs topic push.<domain> sends to, which is the app's bundle id. */
function blackfishBundleIdForDomain(domain) {
  const labels = String(domain).trim().toLowerCase().split('.')
  if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL.test(label))) {
    throw new Error(`blackfish-ios-identity: "${domain}" is not a domain name.`)
  }
  return `${labels.toReversed().join('.')}.blackfish`
}

/** The Blackfish identity for this build's environment, or null for an upstream build. */
function blackfishIosIdentity(env = process.env) {
  const domain = env.EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN?.trim()
  if (env.EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER !== 'blackfish' || !domain) {
    return null
  }
  const bundleId = env.BLACKFISH_IOS_BUNDLE_ID?.trim() || blackfishBundleIdForDomain(domain)
  if (!BUNDLE_ID.test(bundleId)) {
    throw new Error(`blackfish-ios-identity: "${bundleId}" is not a bundle id.`)
  }
  const teamId = env.BLACKFISH_APPLE_TEAM_ID?.trim() || null
  if (teamId && !TEAM_ID.test(teamId)) {
    throw new Error(
      'blackfish-ios-identity: BLACKFISH_APPLE_TEAM_ID is not a 10-character team id.'
    )
  }
  const buildNumber = env.BLACKFISH_IOS_BUILD_NUMBER?.trim() || null
  if (buildNumber && !BUILD_NUMBER.test(buildNumber)) {
    throw new Error('blackfish-ios-identity: BLACKFISH_IOS_BUILD_NUMBER must be digits only.')
  }
  return {
    bundleId,
    name: env.BLACKFISH_IOS_APP_NAME?.trim() || DEFAULT_APP_NAME,
    teamId,
    buildNumber
  }
}

/** The Expo config with the Blackfish identity applied (iOS only), or as given. */
function withBlackfishIosIdentity(config, env = process.env) {
  const identity = blackfishIosIdentity(env)
  if (!identity) {
    return config
  }
  return {
    ...config,
    name: identity.name,
    ios: {
      ...config.ios,
      bundleIdentifier: identity.bundleId,
      ...(identity.teamId ? { appleTeamId: identity.teamId } : {}),
      ...(identity.buildNumber ? { buildNumber: identity.buildNumber } : {}),
      infoPlist: { ...config.ios?.infoPlist, CFBundleDisplayName: identity.name }
    }
  }
}

module.exports = { blackfishBundleIdForDomain, blackfishIosIdentity, withBlackfishIosIdentity }
