import Foundation

/// BAD-1376 (FORK.md): the apps whose windows hold Orca's own approval cards, guard switches and stop
/// switch. An agent may read them (snapshot) but not act in them, so a click, key press or paste
/// aimed at one is refused with app_blocked unless the host setting forkComputerUseAllowOrcaWindows
/// is on (the app passes it per request as `orcaWindowsAllowed`; a request without it is blocked).
public enum ForkOrcaOwnApplication {
    /// Request field the app sets from the host setting. Its value is never taken from the agent.
    public static let allowParamKey = "orcaWindowsAllowed"

    static let stableBundleId = "com.stablyai.orca"
    static let devBundleId = "com.stablyai.orca.dev"
    static let devWrapperPrefix = "com.stablyai.orca.dev."

    /// Stable, dev (and the per-worktree dev wrappers) and the fork app, by exact id or dev prefix.
    public static func isOrca(bundleId: String?) -> Bool {
        guard let bundleId else { return false }
        return bundleId == stableBundleId
            || bundleId == devBundleId
            || bundleId.hasPrefix(devWrapperPrefix)
            || bundleId == ForkTrustedOrcaApplication.forkAppBundleId
    }

    /// Whether an input action aimed at this app must be refused.
    public static func blocksInput(bundleId: String?, allowed: Bool) -> Bool {
        !allowed && isOrca(bundleId: bundleId)
    }
}
