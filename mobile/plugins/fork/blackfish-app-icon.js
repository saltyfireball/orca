// Blackfish (BAD-1936): the app icon. Every icon path the Expo config uses derives from
// BLACKFISH_ICON_OPTION, so switching the design is a change to that one line.
//   'b'  a pilot-whale fin and melon over a waterline
//   'c'  a pilot whale inside a ring
// Each option has, in mobile/assets/icons/: blackfish-<o>.png (iOS light and the default icon, no
// alpha), -dark.png and -tinted.png (iOS 18 appearances), -adaptive.png (Android foreground, mark in
// the safe zone) and -notification.png (Android status bar, white on transparent). All are made from
// the option's three 1024x1024 sources; the splash shows the -dark.png mark on the background colour.
// Expo re-encodes the iOS icons and flattens the tinted one onto white, which the system then reads
// as a fully tinted square, so after Expo writes AppIcon.appiconset the three files go in as they are.
const fs = require('node:fs')
const path = require('node:path')
const { withDangerousMod } = require('expo/config-plugins')

const BLACKFISH_ICON_OPTION = 'b'

const BLACKFISH_ICON_OPTIONS = ['b', 'c']
const ICON_BACKGROUND = '#131517'

function blackfishIconFiles(option = BLACKFISH_ICON_OPTION) {
  if (!BLACKFISH_ICON_OPTIONS.includes(option)) {
    throw new Error(`blackfish-app-icon: "${option}" is not one of ${BLACKFISH_ICON_OPTIONS}.`)
  }
  const base = `./assets/icons/blackfish-${option}`
  return {
    light: `${base}.png`,
    dark: `${base}-dark.png`,
    tinted: `${base}-tinted.png`,
    adaptive: `${base}-adaptive.png`,
    notification: `${base}-notification.png`,
    background: ICON_BACKGROUND
  }
}

/** Puts the light, dark and tinted files in Expo's AppIcon set byte for byte. */
function placeIosIcons(appIconSet, projectRoot, files) {
  const contents = JSON.parse(fs.readFileSync(path.join(appIconSet, 'Contents.json'), 'utf8'))
  const placed = new Set()
  for (const image of contents.images) {
    const appearance =
      image.appearances?.find((a) => a.appearance === 'luminosity')?.value ?? 'light'
    const source = files[appearance]
    if (!source || !image.filename) {
      throw new Error(`blackfish-app-icon: no ${appearance} icon for ${image.filename}.`)
    }
    fs.copyFileSync(path.join(projectRoot, source), path.join(appIconSet, image.filename))
    placed.add(appearance)
  }
  for (const appearance of ['light', 'dark', 'tinted']) {
    if (!placed.has(appearance)) {
      throw new Error(`blackfish-app-icon: the AppIcon set has no ${appearance} icon.`)
    }
  }
}

/** The Expo config with the Blackfish icon on iOS (light, dark, tinted), Android and the splash. */
function withBlackfishAppIcon(config, option = BLACKFISH_ICON_OPTION) {
  const files = blackfishIconFiles(option)
  const splash = { image: files.dark, backgroundColor: files.background }
  const next = {
    ...config,
    icon: files.light,
    splash: { ...config.splash, ...splash },
    ios: {
      ...config.ios,
      icon: { light: files.light, dark: files.dark, tinted: files.tinted }
    },
    android: {
      ...config.android,
      adaptiveIcon: {
        ...config.android?.adaptiveIcon,
        foregroundImage: files.adaptive,
        backgroundColor: files.background
      }
    },
    plugins: (config.plugins ?? []).map((plugin) => {
      const [name, options] = Array.isArray(plugin) ? plugin : [plugin, undefined]
      if (name === 'expo-splash-screen') {
        return [name, { ...options, ...splash }]
      }
      if (name === 'expo-notifications' && options) {
        return [name, { ...options, icon: files.notification }]
      }
      return plugin
    })
  }
  return withDangerousMod(next, [
    'ios',
    (modConfig) => {
      const { platformProjectRoot, projectName, projectRoot } = modConfig.modRequest
      const appIconSet = path.join(
        platformProjectRoot,
        projectName,
        'Images.xcassets',
        'AppIcon.appiconset'
      )
      placeIosIcons(appIconSet, projectRoot, files)
      return modConfig
    }
  ])
}

module.exports = {
  BLACKFISH_ICON_OPTION,
  BLACKFISH_ICON_OPTIONS,
  blackfishIconFiles,
  placeIosIcons,
  withBlackfishAppIcon
}
