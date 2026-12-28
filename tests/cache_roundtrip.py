#!/usr/bin/env python3
"""Offline integration on a disposable runner with a private, empty test store."""
import json
import os
from pathlib import Path
import platform
import subprocess as sp
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
if (not __debug__ or os.environ.get("NIXFLASH_DISPOSABLE_STORE") != "yes"
        or not os.geteuid() or Path("/nix/store").stat().st_uid != os.getuid()):
    raise SystemExit("Exclusively for an isolated CI store with assertions enabled.")
with tempfile.TemporaryDirectory() as work:
    home = Path(work)
    os.environ["HOME"] = work
    repo = home / "demo with spaces"
    repo.mkdir()
    system = platform.machine() + "-linux"
    (repo / "flake.lock").write_text('{"nodes":{"root":{}},"root":"root","version":7}')
    (repo / "nixflash.toml").write_text('schema_version = 1\n[[profiles]]\nid = "demo"\n')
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
    assert cli("probe", "--revision", old)["probe"]["path"] == path
    saved = cli("archive", "--id", token)
    archive = Path(saved["created"])
    assert archive.stat().st_mode & 0o077 == 0
    assert Path(saved["key_path"]).stat().st_mode & 0o077 == 0
    assert len(saved["archives"]) == 1
    proof = cli("verify", "--file", archive)["fingerprint"]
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
    sp.run(["nix-store", "--delete", path], check=True)
    assert not Path(path).exists()
    restored = cli("restore", "--file", archive, "--confirm", proof)
    assert (Path(path) / "value").read_text().endswith("first")
    assert all(e["protected"] and e["present"] for e in restored["entries"])
    assert git("status", "--porcelain") == ""
    print("Round trip passed with a removed fixture, a shared dependency and a clean project.")
