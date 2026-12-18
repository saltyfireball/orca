// Bare expo-notifications defaults to sandbox entitlements while non-dev push-token.ts reports production, silently losing TestFlight/App Store pushes.
// Derive APNs mode from release workflow env; Expo still supplies app.json, including Fastlane version/buildNumber rewrites, for everything else.
const APS_ENVIRONMENT =
  process.env.ORCA_IOS_APS_ENVIRONMENT === 'production' ? 'production' : 'development'

const orcaConfig = ({ config }) => ({
  ...config,
  // `expo run` installs a dev-client build cached for the current native fingerprint instead of
  // rebuilding; scripts/native-client.mjs populates the cache.
  buildCacheProvider: { plugin: './scripts/native-build-cache.cjs' },
  ios: {
    ...config.ios,
    entitlements: { ...config.ios?.entitlements, 'aps-environment': APS_ENVIRONMENT }
  },
  plugins: (config.plugins ?? []).map((plugin) =>
    plugin === 'expo-notifications'
      ? [
          'expo-notifications',
          {
            enableBackgroundRemoteNotifications: true,
            mode: APS_ENVIRONMENT,
            icon: './assets/notification-icon.png'
          }
        ]
      : plugin
  )
})

// Fork (BAD-1892): a Blackfish provider build is the Blackfish app (own bundle id, name and team).
// Fork (BAD-1936): the Blackfish app icon (plugins/fork/blackfish-app-icon.js picks the design).
const { withBlackfishIosIdentity } = require('./plugins/fork/blackfish-ios-identity')
const { withBlackfishAppIcon } = require('./plugins/fork/blackfish-app-icon')
module.exports = ({ config }) =>
  withBlackfishAppIcon(orcaConfig({ config: withBlackfishIosIdentity(config) }))
