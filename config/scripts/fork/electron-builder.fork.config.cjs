// Fork identity over the upstream builder config: own bundle id, name and userData so the fork
// installs beside stock Orca, and its update metadata points at the fork's releases (FORK.md).
// Keep FORK_RELEASE_OWNER in sync with src/shared/fork/fork-release-repo.ts.
const { resolve } = require('node:path')
const upstream = require('../../electron-builder.config.cjs')
const { isWindowsArm64Build } = require('../../windows-package-architecture.cjs')
const {
  isWindowsElectronBuilderTarget
} = require('../desktop-distribution/windows/windows-pe-short-version.cjs')
const {
  FORK_WINDOWS_PACKAGE_NAME,
  forkWindowsInstallerArtifactName,
  forkWindowsOptions,
  recordForkWindowsSigning,
  resealForkWindowsSignedTemplate,
  signForkWindowsSingleFileExes
} = require('./windows-fork-build.cjs')
const { pinWindowsInstallerVersion } = require('./windows-fork-version.cjs')

const FORK_RELEASE_OWNER = 'saltyfireball'
// Keep in sync with src/main/fork/app-name.ts. The app's data folder and Keychain item stay
// "Orca Fork" (pinned at startup), so the rename from Orca Fork kept all data.
const FORK_PRODUCT_NAME = 'Blackfish'
// The fork ships Apple Silicon only: an x64 slice must boot its terminal host under Rosetta,
// which the fork's runners and Macs do not need.
const FORK_MAC_ARCH = ['arm64']
// Settings > Blackfish > About opens it from the resources folder (BAD-897). Keep the name in sync
// with src/shared/fork/third-party-notices.ts.
const NOTICES_RESOURCE = { from: 'THIRD_PARTY_NOTICES.txt', to: 'THIRD_PARTY_NOTICES.txt' }
// BAD-1943: a Windows build installs to its own folder and is unsigned until the Azure secrets exist
// (windows-fork-build.cjs). Only a --win build reads the signing env, so a Mac build never fails on it.
const isWindowsBuild = isWindowsElectronBuilderTarget()
const windowsExtraResources = [...upstream.win.extraResources, NOTICES_RESOURCE]
// BAD-1950: Blackfish's app icon on every platform (FORK.md "Blackfish art"); upstream's
// resources/build icons stay for merges. The icns is for the builder only, so app.asar skips it.
const FORK_ICONS = {
  mac: 'resources/fork/brand/build/icon.icns',
  win: 'resources/fork/brand/build/icon.ico'
}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  ...upstream,
  files: [...upstream.files, '!resources/fork/brand/build/icon.icns'],
  win: {
    ...(isWindowsBuild
      ? forkWindowsOptions(upstream.win, windowsExtraResources)
      : { ...upstream.win, extraResources: windowsExtraResources }),
    icon: FORK_ICONS.win
  },
  // BAD-1943: the installer's numeric version is M.m.p.N of the fork version (windows-fork-version.cjs).
  beforePack: (context) => {
    if (context.electronPlatformName === 'win32') {
      pinWindowsInstallerVersion(context.packager.appInfo)
      // BAD-1974: the copy that follows signs the orcad template's .exe files; afterPack reseals them.
      recordForkWindowsSigning(context.packager)
    }
    return upstream.beforePack(context)
  },
  // BAD-1973: single-file extraResources skip electron-builder's signing (windows-fork-build.cjs).
  // BAD-1974: both before upstream's afterPack, which verifies the orcad template and hashes
  // agent-browser for it: the template's signed files are resealed, and the drivers it references
  // are already signed when hashed.
  afterPack: async (context) => {
    if (context.electronPlatformName === 'win32') {
      await signForkWindowsSingleFileExes(context, windowsExtraResources)
      resealForkWindowsSignedTemplate(context)
    }
    await upstream.afterPack(context)
  },
  nsis: {
    ...upstream.nsis,
    artifactName: forkWindowsInstallerArtifactName(isWindowsArm64Build()),
    // BAD-2112: installs to Programs\blackfish and leaves stock Orca alone, then upstream's include.
    include: resolve(__dirname, 'windows-fork-installer.nsh')
  },
  linux: {
    ...upstream.linux,
    icon: FORK_ICONS.mac,
    extraResources: [...upstream.linux.extraResources, NOTICES_RESOURCE]
  },
  appId: 'com.saltyfireball.orca',
  productName: FORK_PRODUCT_NAME,
  extraMetadata: {
    ...upstream.extraMetadata,
    productName: FORK_PRODUCT_NAME,
    ...(isWindowsBuild ? { name: FORK_WINDOWS_PACKAGE_NAME } : {})
  },
  // The chat-survive broker runs as plain Node, which cannot read app.asar (SLRM-1394).
  asarUnpack: [...upstream.asarUnpack, 'out/main/chat-survive-broker-entry.js'],
  mac: {
    ...upstream.mac,
    icon: FORK_ICONS.mac,
    // Upstream's release signer: one codesign call per group of files instead of one per file,
    // which took most of the fork's build time. Upstream sets it only for its own release builds.
    sign: resolve(__dirname, '../desktop-distribution/macos/sign-mac-app.mjs'),
    extraResources: [...upstream.mac.extraResources, NOTICES_RESOURCE],
    target: upstream.mac.target.map((entry) =>
      typeof entry === 'string'
        ? { target: entry, arch: FORK_MAC_ARCH }
        : { ...entry, arch: FORK_MAC_ARCH }
    )
  },
  publish: { ...upstream.publish, owner: FORK_RELEASE_OWNER }
}
