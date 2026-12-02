import Testing
@testable import OrcaComputerUseMacOSCore

@Suite("ForkOrcaOwnApplication")
struct ForkOrcaOwnApplicationTests {
    @Test("stable, dev, dev wrapper and fork bundle ids are Orca")
    func namesOrcaIds() {
        for bundleId in [
            "com.stablyai.orca",
            "com.stablyai.orca.dev",
            "com.stablyai.orca.dev.some-worktree",
            "com.saltyfireball.orca"
        ] {
            #expect(ForkOrcaOwnApplication.isOrca(bundleId: bundleId), "\(bundleId)")
            #expect(ForkOrcaOwnApplication.blocksInput(bundleId: bundleId, allowed: false), "\(bundleId)")
        }
    }

    @Test("the setting lifts the block")
    func allowed() {
        #expect(!ForkOrcaOwnApplication.blocksInput(bundleId: "com.stablyai.orca", allowed: true))
    }

    @Test("other apps and look-alikes are not Orca")
    func otherApps() {
        for bundleId in [
            "com.apple.Safari",
            "com.stablyai.orcax",
            "com.stablyai.orca-helper",
            "com.saltyfireball.orcax",
            "com.1password.1password",
            ""
        ] {
            #expect(!ForkOrcaOwnApplication.isOrca(bundleId: bundleId), "\(bundleId)")
        }
        #expect(!ForkOrcaOwnApplication.isOrca(bundleId: nil))
    }
}
