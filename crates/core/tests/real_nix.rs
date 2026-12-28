//! Offline smoke test of the actual Git → Nix → NixOS-style output → export path.
//! Run only on a disposable Linux runner with an isolated, writable Nix store.
//! The local derivation needs /bin/sh and /bin/mkdir outside the Nix sandbox.
#![cfg(target_os = "linux")]

use nixflash_core::{
    export_image, inspect_project, verify_export, BuildRequest, BuilderKind, Consent, ImageBuilder,
    NixBuilder,
};
use std::fs;
use std::process::Command;
use std::sync::atomic::AtomicBool;

#[test]
#[ignore = "requires a disposable Linux runner with Nix and a sandbox-disabled local store"]
fn offline_module_to_sd_image() {
    let system = match std::env::consts::ARCH {
        "x86_64" => "x86_64-linux",
        "aarch64" => "aarch64-linux",
        other => panic!("unsupported test architecture: {other}"),
    };
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("offline project");
    let workspace = temp.path().join("workspace");
    let destination = temp.path().join("export");
    fs::create_dir_all(root.join("modules")).unwrap();
    fs::create_dir(&workspace).unwrap();
    fs::create_dir(&destination).unwrap();
    fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
    fs::write(root.join("ignored.txt"), "not part of the flake").unwrap();
    fs::write(
        root.join("modules/payload.nix"),
        r#""NixFlash offline fixture - not bootable""#,
    )
    .unwrap();
    fs::write(
        root.join("flake.lock"),
        r#"{"nodes":{"root":{}},"root":"root","version":7}"#,
    )
    .unwrap();
    // No registry, channel, nixpkgs input, remote cache or network dependency.
    fs::write(
        root.join("flake.nix"),
        r#"{
  outputs = { self }: {
    nixosConfigurations.offline.config.system.build.toplevel = builtins.derivation {
      name = "nixflash-offline-base";
      system = "@SYSTEM@";
      builder = "/bin/sh";
      preferLocalBuild = true;
      allowSubstitutes = false;
      args = [ "-eu" "-c" ''/bin/mkdir -p "$out"'' ];
    };
    packages.@SYSTEM@.sd =
      assert !(builtins.pathExists (./. + "/ignored.txt"));
      assert !(builtins.pathExists (./. + "/.git"));
      builtins.derivation {
        name = "nixflash-offline-test";
        system = "@SYSTEM@";
        builder = "/bin/sh";
        preferLocalBuild = true;
        allowSubstitutes = false;
        base = self.nixosConfigurations.offline.config.system.build.toplevel;
        payload = import ./modules/payload.nix;
        args = [ "-eu" "-c" ''
          /bin/mkdir -p "$out/sd-image" "$out/nix-support"
          printf '%s' "$payload" > "$out/sd-image/offline.img"
        '' ];
      };
  };
}
"#
        .replace("@SYSTEM@", system),
    )
    .unwrap();
    fs::write(
        root.join("nixflash.toml"),
        format!(
            r#"schema_version = 1
[[profiles]]
id = "offline"
name = "Offline"
description = "Non-bootable test data"
architecture = "{}"
kind = "sd_card"
encoding = "raw"
target_attribute = "packages.{system}.sd"
"#,
            std::env::consts::ARCH
        ),
    )
    .unwrap();
    let git = |args: &[&str]| {
        assert!(Command::new("git")
            .current_dir(&root)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap())
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args([
                "-c",
                "user.name=Tests",
                "-c",
                "user.email=tests@example.invalid"
            ])
            .args(args)
            .status()
            .unwrap()
            .success());
    };
    git(&["init", "-q"]);
    git(&["add", "."]);
    git(&["commit", "-q", "-m", "offline fixture"]);

    let from_head = |workspace| {
        let snapshot = inspect_project(&root).unwrap();
        BuildRequest {
            profile: snapshot.profiles[0].clone(),
            consent: Consent {
                source_revision: snapshot.revision.clone(),
                lock_sha256: snapshot.lock_sha256.clone(),
                accepted: true,
            },
            snapshot,
            workspace,
        }
    };
    let request = from_head(workspace);
    let cancel = AtomicBool::new(false);
    let planned = tempfile::tempdir().unwrap();
    let preview = BuildRequest {
        workspace: planned.path().to_owned(),
        ..request.clone()
    };
    let builder = NixBuilder::default();
    builder.plan(&preview, &cancel).unwrap();
    assert_eq!(fs::read_dir(&destination).unwrap().count(), 0);
    let built = builder
        .with_system_root(destination.clone())
        .build(&request, &cancel)
        .unwrap();
    let pinned = destination.join("gc-offline/system");
    assert!(pinned.is_symlink() && pinned.is_dir());
    assert_eq!(built.builder, BuilderKind::Nix);
    assert!(built.path.ends_with("sd-image/offline.img"));
    let exported = export_image(&built, &destination, &cancel).unwrap();
    let manifest = verify_export(&exported.image_path, &exported.manifest_path).unwrap();
    assert_eq!(manifest.source_revision, request.snapshot.revision);
    assert_eq!(manifest.lock_sha256, request.snapshot.lock_sha256);
    assert_eq!(manifest.target_attribute, request.profile.target_attribute);
    assert_eq!(manifest.builder, BuilderKind::Nix);
    assert_eq!(
        fs::read(&exported.image_path).unwrap(),
        b"NixFlash offline fixture - not bootable"
    );
    assert!(!inspect_project(&root).unwrap().dirty);
    // The tracked path must accept a cache hit, even with no progress events.
    let tracked = tempfile::tempdir().unwrap();
    let out = tempfile::tempdir().unwrap();
    let monitor = nixflash_core::monitor::BuildMonitor::new(false);
    let repeated = monitor
        .run(
            NixBuilder::default(),
            &BuildRequest {
                workspace: tracked.path().to_owned(),
                ..request
            },
            out.path(),
            &cancel,
        )
        .unwrap();
    assert_eq!(repeated.manifest, manifest);
    let after = tempfile::tempdir().unwrap();
    let plan = NixBuilder::default()
        .plan(
            &BuildRequest {
                workspace: after.path().to_owned(),
                ..preview
            },
            &cancel,
        )
        .unwrap();
    if let Some(count) = plan.local_outputs_of_two {
        assert_eq!(count, 2);
    }

    // A changed module produces different image bytes with a new manifest.
    // The pinned dependency stays at the same store path and the first
    // export is still independently verifiable.
    fs::write(root.join("modules/payload.nix"), r#""revision two""#).unwrap();
    git(&["commit", "-qam", "change the payload only"]);
    let next_workspace = tempfile::tempdir().unwrap();
    let next = tempfile::tempdir().unwrap();
    let updated = nixflash_core::monitor::BuildMonitor::new(false)
        .run(
            NixBuilder::default().with_system_root(next.path().to_owned()),
            &from_head(next_workspace.path().to_owned()),
            next.path(),
            &cancel,
        )
        .unwrap();
    assert_eq!(
        fs::read_link(pinned).unwrap(),
        fs::read_link(next.path().join("gc-offline/system")).unwrap()
    );
    assert_eq!(fs::read(updated.image_path).unwrap(), b"revision two");
    assert_eq!(updated.manifest.lock_sha256, manifest.lock_sha256);
    assert_ne!(updated.manifest.source_revision, manifest.source_revision);
    assert_ne!(updated.manifest.sha256, manifest.sha256);
    assert_eq!(
        verify_export(&exported.image_path, &exported.manifest_path).unwrap(),
        manifest
    );
}
