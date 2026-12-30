#!/usr/bin/env python3
"""Offline integration on a disposable runner with a private, empty test store."""
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess as sp
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DAEMON = os.environ.get("NIXFLASH_DISPOSABLE_STORE") == "daemon"
if DAEMON and (os.environ.get("GITHUB_ACTIONS") != "true" or not Path("/nix/var/nix/daemon-socket/socket").is_socket()):
    raise SystemExit("Daemon testing is restricted to the disposable GitHub runner.")
if (not __debug__ or os.environ.get("NIXFLASH_DISPOSABLE_STORE") not in ("yes", "daemon")
        or not os.geteuid() or Path("/nix/store").stat().st_uid != (0 if DAEMON else os.getuid())):
    raise SystemExit("Exclusively for an isolated CI store with assertions enabled.")
with tempfile.TemporaryDirectory() as work:
    home = Path(work)
    os.environ["HOME"] = work
    repo = home / "demo with spaces"
    repo.mkdir()
    system = platform.machine() + "-linux"
    (repo / "flake.lock").write_text('{"nodes":{"root":{}},"root":"root","version":7}')
    (repo / "nixflash.toml").write_text(
        f'schema_version = 1\n[[profiles]]\nid = "demo"\narchitecture = "{platform.machine()}"\n'
        f'kind = "sd_card"\nencoding = "zstd"\ntarget_attribute = "packages.{system}.sd"\n'
    )
    (repo / "flake.nix").write_text("""{
      outputs = { self }: let
        make = name: text: builtins.derivation {
          inherit name text;
          system = "@system@";
          builder = "/bin/sh";
          allowSubstitutes = false;
          args = [ "-eu" "-c" ''/bin/mkdir -p "$out"; printf '%s' "$text" > "$out/value"'' ];
        };
        base = make "nixflash-cache-offline-base" "shared";
      in {
        nixosConfigurations.demo.config.system.build.toplevel =
          make "nixflash-cache-offline-example" (toString base + (import ./message.nix));
      };
    }""".replace("@system@", system))

    def git(*args):
        return sp.check_output(["git", "-C", repo, "-c", "user.name=Example",
                                "-c", "user.email=demo@example.invalid", *args], text=True).strip()

    def cli(action, *args, fail=False):
        result = sp.run([sys.executable, "-IB", ROOT / "scripts/cache.py", action, "--project", repo,
                         "--profile", "demo", *args], text=True, stdout=sp.PIPE)
        output = json.loads(result.stdout)
        assert bool(result.returncode) == fail, (action, output.get("error"))
        print(action, "refused as expected" if fail else "ok", flush=True)
        return output

    def build():
        return sp.check_output(["nix", "--extra-experimental-features", "nix-command flakes",
                                "--offline", "build", "--no-link", "--print-out-paths",
                                "path:.#nixosConfigurations.demo.config.system.build.toplevel"],
                               cwd=repo, text=True).strip()

    git("init", "-q")
    (repo / "message.nix").write_text('"first"')
    git("add", ".")
    git("commit", "-qm", "example")
    old = git("rev-parse", "HEAD")
    assert not cli("probe")["probe"]["present"]
    # Reproduce the desktop's embedded Python invocation with pinned consent.
    lock = hashlib.sha256((repo / "flake.lock").read_bytes()).hexdigest()
    desktop = [sys.executable, "-IB", "-c", (ROOT / "scripts/cache.py").read_text(),
               "--desktop", "list", "--project", repo, "--revision", old, "--lock"]
    data = sp.check_output([*desktop, lock], cwd="/")
    assert json.loads(data)["entries"] == []
    refused = sp.run([*desktop, "0" * 64], stdout=sp.PIPE, cwd="/")
    assert refused.returncode and "error" in json.loads(refused.stdout)
    cli("protect", fail=True)
    path = build()
    assert cli("probe")["probe"]["present"]
    first = cli("protect")["entries"][0]
    assert first["paths"] == 2 and first["path"] == path and first["protected"]
    token = first["id"]
    (repo / "message.nix").write_text('"second"')
    git("commit", "-qam", "another version")
    assert build() != path
    state = cli("protect")
    assert len(state["entries"]) == 2
    assert state["total_bytes"] < sum(e["bytes"] for e in state["entries"])
    assert all(e["shared_bytes"] for e in state["entries"])
    target = next(e["id"] for e in state["entries"] if e["id"] != token)
    pair = cli("compare", "--id", token, "--target", target)["comparison"]
    assert pair["shared"]["count"] == 1 and pair["added"]["count"] == pair["removed"]["count"] == 1
    assert state["shared_bytes"] + sum(e["exclusive_bytes"] for e in state["entries"]) == state["total_bytes"]
    assert cli("probe", "--revision", old)["probe"]["path"] == path
    # The clone advanced. Discover V1 from its manifest without changing branches.
    history = home / "old.json"
    old_meta = dict(format_version=1, builder="nix", sha256="d" * 64, profile_id="demo",
                    source_revision=old, size_bytes=12345, target_attribute=f"packages.{system}.sd",
                    profile_kind="sd_card", architecture=platform.machine(), encoding="zstd",
                    lock_sha256=hashlib.sha256((repo / "flake.lock").read_bytes()).hexdigest())
    history.write_text(json.dumps(old_meta))
    origin = cli("inspect_manifest", "--file", history)["origin"]
    assert origin["revision"] == old
    pinned = ["--manifest", history, "--confirm", origin["fingerprint"]]
    assert cli("probe", *pinned)["probe"]["path"] == path
    assert cli("protect", *pinned)["probe"]["id"] == token
    history.write_text(json.dumps(dict(old_meta, size_bytes=99)))
    cli("protect", *pinned, fail=True)
    history.write_text(json.dumps(dict(old_meta, lock_sha256="b" * 64)))
    cli("inspect_manifest", "--file", history, fail=True)
    saved = cli("archive", "--id", token)
    archive = Path(saved["created"])
    assert archive.stat().st_mode & 0o077 == 0
    assert Path(saved["key_path"]).stat().st_mode & 0o077 == 0
    assert len(saved["archives"]) == 1
    proof = cli("verify", "--file", archive)["fingerprint"]
    # Moving an encrypted archive does not move or expose the recovery key.
    external = home / "external.nfc"
    external.write_bytes(archive.read_bytes())
    unpacked = cli("unpack", "--file", external, "--confirm", proof)
    assert unpacked["path"] == path and unpacked["signing_key"].startswith("nixflash-")
    key = Path(saved["key_path"])
    key.rename(home / "key-backup")
    cli("verify", "--file", archive, fail=True)
    cli("archive", "--id", token, fail=True)
    check = cli("check_key", "--file", home / "key-backup")
    cli("restore_key", "--file", home / "key-backup", "--confirm", "0" * 64, fail=True)
    cli("restore_key", "--file", home / "key-backup", "--confirm", check["key_proof"])
    assert key.read_bytes() == (home / "key-backup").read_bytes()
    cli("restore_key", "--file", home / "key-backup", "--confirm", check["key_proof"], fail=True)
    bad = home / "broken.nfc"
    bad.write_bytes(archive.read_bytes()[:-1])
    cli("verify", "--file", bad, fail=True)
    cli("restore", "--file", archive, "--confirm", "0" * 64, fail=True)
    cli("release", "--id", token, "--confirm", "wrong", fail=True)
    cli("release", "--id", token, "--confirm", token[:8])
    assert Path(path).exists()
    # Recreate an ordinary symlink after Nix has discarded the dangling registration.
    sp.run(["nix-store", "--gc", "--print-roots"], stdout=sp.DEVNULL, check=True)
    root = Path(saved["archive_dir"]).parent / "roots" / token
    root.symlink_to(path)
    orphan = next(e for e in cli("list")["entries"] if e["id"] == token)
    assert not orphan["protected"]
    cli("pin", "--id", token)
    cli("release", "--id", token, "--confirm", token[:8])
    # Exactly one synthetic path on this disposable CI runner. No global collection.
    if not Path(path).name.endswith("-nixflash-cache-offline-example") or Path(path).parent != Path("/nix/store"):
        raise SystemExit("Unexpected fixture path")
    if DAEMON:
        # Passing the path to sudo directly puts it in SUDO_COMMAND, a live
        # environment reference while Nix scans /proc. Send it over stdin.
        sp.run(["sudo", "-n", "xargs", "-0", "-n1", "nix-store", "--delete"],
               input=os.fsencode(path) + b"\0", check=True)
    else:
        sp.run(["nix-store", "--delete", path], check=True)
    assert not Path(path).exists()
    if DAEMON:
        # The daemon does not trust a temporary signing key from an ordinary user.
        # Test the documented, one-command import with only this synthetic key.
        assert unpacked["cache_uri"].startswith(home.as_uri() + "/")
        sp.run(["sudo", "-n", "nix", "--extra-experimental-features", "nix-command flakes",
                "--offline", "--extra-trusted-public-keys", unpacked["signing_key"], "copy",
                "--from", unpacked["cache_uri"], path], check=True)
    restored = cli("restore", "--file", external, "--confirm", proof)
    assert (Path(path) / "value").read_text().endswith("first")
    assert all(e["protected"] and e["present"] for e in restored["entries"])
    assert git("status", "--porcelain") == ""
    print("Round trip passed with a removed fixture, a shared dependency and a clean project.")
