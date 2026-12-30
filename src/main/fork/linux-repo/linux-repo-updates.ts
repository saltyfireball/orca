// BAD-2255 (FORK.md "Linux packages never follow upstream's repository"): upstream leaves a .deb or .rpm
// install's updates to its own APT/RPM repository once one is configured. That repository carries
// upstream's builds under this package's name, so here it never counts as this build's updater.
export const FORK_LINUX_REPO_UPDATES_THIS_BUILD: boolean = false
