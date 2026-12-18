//! Embeds the Windows PE version block, application manifest, and icon.
//!
//! Why this matters beyond cosmetics: an anonymous binary with no publisher,
//! no version, and no declared execution level scores worse under antivirus
//! heuristics than an identified one, and several vendor submission portals
//! reject a sample that carries no version metadata at all.

use std::env;

fn main() {
    println!("cargo:rerun-if-changed=app.manifest");
    println!("cargo:rerun-if-env-changed=ORCA_LAUNCHER_VERSION");
    println!("cargo:rerun-if-env-changed=ORCA_WINDOWS_FILE_VERSION");
    println!("cargo:rerun-if-env-changed=ORCA_LAUNCHER_ICON");
    println!("cargo:rerun-if-env-changed=ORCA_LAUNCHER_FILENAME");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    // Set by config/scripts/build-windows-cli-launcher.mjs from package.json, so
    // the launcher always reports the release it shipped in.
    let version = env::var("ORCA_LAUNCHER_VERSION")
        .expect("ORCA_LAUNCHER_VERSION must be set; build through build-windows-cli-launcher.mjs");
    let (major, minor, patch, revision) = file_version_parts(&version);

    let mut resource = winresource::WindowsResource::new();
    resource.set("ProductName", "Orca");
    resource.set("FileDescription", "Orca CLI Launcher");
    resource.set("CompanyName", "Stably AI");
    resource.set(
        "LegalCopyright",
        "Copyright (C) Stably AI. All rights reserved.",
    );
    let filename = env::var("ORCA_LAUNCHER_FILENAME").unwrap_or_else(|_| "orca.exe".into());
    resource.set("InternalName", &filename);
    resource.set("OriginalFilename", &filename);
    resource.set("FileVersion", &format!("{major}.{minor}.{patch}.{revision}"));
    resource.set("ProductVersion", &version);
    resource.set_version_info(
        winresource::VersionInfo::FILEVERSION,
        (major << 48) | (minor << 32) | (patch << 16) | revision,
    );
    resource.set_version_info(
        winresource::VersionInfo::PRODUCTVERSION,
        (major << 48) | (minor << 32) | (patch << 16) | revision,
    );
    resource.set_manifest_file("app.manifest");
    if let Ok(icon) = env::var("ORCA_LAUNCHER_ICON") {
        resource.set_icon(&icon);
    }
    resource
        .compile()
        .expect("failed to compile Windows resources");
}

/// Fork (BAD-1947): the build script passes the numeric PE version in ORCA_WINDOWS_FILE_VERSION
/// (a fork release maps 1.4.313001 to 1.4.313.1, each part fitting 16 bits); without it, the
/// package version's first three parts and a zero.
fn file_version_parts(version: &str) -> (u64, u64, u64, u64) {
    if let Ok(file_version) = env::var("ORCA_WINDOWS_FILE_VERSION") {
        let parts: Vec<u64> = file_version
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(u64::MAX))
            .collect();
        assert!(
            parts.len() == 4 && parts.iter().all(|part| *part <= 0xFFFF),
            "ORCA_WINDOWS_FILE_VERSION must be four 16-bit numbers, got {file_version}"
        );
        return (parts[0], parts[1], parts[2], parts[3]);
    }
    let (major, minor, patch) = numeric_version_parts(version);
    (major, minor, patch, 0)
}

/// Strips any prerelease or build suffix; the PE numeric version accepts digits only.
fn numeric_version_parts(version: &str) -> (u64, u64, u64) {
    let base = version.split(['-', '+']).next().unwrap_or_default();
    let mut parts = base.split('.').map(|part| part.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}
