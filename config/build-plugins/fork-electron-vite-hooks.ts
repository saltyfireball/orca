// electron.vite.config.ts sits at its line cap: one import there brings the fork's build defines and
// upstream's dev server config.
export { createDevServeConfig } from './dev-serve-config'
export { withForkBuildDefines } from './fork-build-defines'
