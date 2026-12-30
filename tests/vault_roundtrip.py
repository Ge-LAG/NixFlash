#!/usr/bin/env python3
"""Exercise real restic and signed Nix objects only in an explicitly disposable CI store."""
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess as sp
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import cache
import images
import vault
import storage
from unittest.mock import patch


DAEMON = os.environ.get("NIXFLASH_DISPOSABLE_STORE") == "daemon"
if (not __debug__ or os.environ.get("GITHUB_ACTIONS") != "true" or not os.geteuid()
        or os.environ.get("NIXFLASH_DISPOSABLE_STORE") not in ("yes", "daemon")
        or Path("/nix/store").stat().st_uid != (0 if DAEMON else os.getuid())):
    raise SystemExit("Exclusively for the disposable CI store.")
if DAEMON and not Path("/nix/var/nix/daemon-socket/socket").is_socket():
    raise SystemExit("Missing disposable Nix daemon.")


def refused(fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except cache.Refused:
        return
    raise AssertionError("Operation was not refused")


with tempfile.TemporaryDirectory() as work:
    os.environ["HOME"] = work
    os.umask(0o077)
    home = Path(work)
    vault_path = home / "vault"
    repo = home / "fixture"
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
        base = make "nixflash-vault-base" "shared";
        tools = make "nixflash-vault-tools" "tools";
        drivers = make "nixflash-vault-drivers" "drivers";
      in {
        nixosConfigurations.demo.config.system.build.toplevel =
          make "nixflash-vault-example" (toString base + toString tools + toString drivers + (import ./message.nix));
      };
    }""".replace("@system@", system))

    def git(*args):
        return sp.check_output(["git", "-C", repo, "-c", "user.name=Example",
                                "-c", "user.email=demo@example.invalid", *args], text=True).strip()

    git("init", "-q")
    catalog = cache.Catalog(repo)
    entries, systems = [], []
    for version in ("one", "two", "three"):
        (repo / "message.nix").write_text(json.dumps(version))
        git("add", ".")
        git("commit", "-qm", "example")
        rev, lock = cache.revision(repo, "")
        path = cache.nix("build", "--no-link", "--print-out-paths",
                         "path:.#nixosConfigurations.demo.config.system.build.toplevel", cwd=repo).decode().strip()
        item = cache.record("demo", rev, lock, path)
        catalog.pin(item)
        entries.append(item["id"])
        systems.append(path)
    common = dict(repository=str(vault_path), project=str(repo), revision=rev, lock_sha256=lock)

    def call(action, **kwargs):
        return storage.vault_request(dict(common, action=action, **kwargs))

    created = call("init", local_authority=True)
    first = call("save", id=entries[0], include_sources=True)["saved"]
    second = call("save", id=entries[1])["saved"]
    if DAEMON:
        third = call("save", id=entries[2])["saved"]
    else:
        original_run = vault.Vault.run

        def interrupt(self, *args, **kwargs):
            if args[0] == "tag":
                raise InterruptedError()
            return original_run(self, *args, **kwargs)

        with patch.object(vault.Vault, "run", interrupt):
            try:
                call("save", id=entries[2])
            except InterruptedError:
                pass
            else:
                raise AssertionError("Expected interrupted publication")

        def recovery(action, **kwargs):
            return storage.handle(dict(repository=str(vault_path), action=action, **kwargs))

        status = recovery("list")
        assert len(status["preparing"]) == 1 and len(status["snapshots"]) == 2
        candidate = status["preparing"][0]
        refused(recovery, "plan", snapshot=first)
        refused(recovery, "finish_backup", snapshot=candidate, confirm=first)
        finished = recovery("finish_backup", snapshot=candidate, confirm=candidate)
        assert not finished["preparing"] and len(finished["snapshots"]) == 3
        third, = set(finished["snapshots"]) - {first, second}
        print("Recovered interrupted publication after full verification.", flush=True)
    stats = call("stats")["stats"]
    assert stats["unique_paths"] == 6 and stats["saved_bytes"] > 0
    print("Vault metrics (synthetic NAR only)", json.dumps(stats, sort_keys=True), flush=True)

    def store(action, **kwargs):
        return storage.handle(dict(repository=str(vault_path), action=action, **kwargs))

    if not DAEMON:
        replica = home / "external"
        replica.mkdir()
        target = store("add", folder=str(replica))["replicas"][0]["id"]
        mirror = store("copy", destination=target)["replicas"][0]
        assert mirror["state"] == "verified_local" and not mirror["verified_remote"]
        assert len(vault.Vault(Path(mirror["path"])).inventory()) == 3
        assert call("verify", snapshot=second)["verified"] == second
        plan = store("plan", snapshot=second)["plan"]
        assert len(plan["objects"]) == 1
        with patch.object(storage, "GRACE", 0):
            store("queue", snapshot=second, proof=plan["proof"], confirm=second)
        plan = store("plan", snapshot=second)["plan"]
        store("purge", snapshot=second, proof=plan["proof"], confirm=second)
        assert call("verify", snapshot=first)["verified"] == first
        assert call("stats")["stats"]["unique_paths"] == 5
        assert len(vault.Vault(Path(mirror["path"])).inventory()) == 3
        print("Verified independent replica and middle-snapshot removal.", flush=True)

    assert call("verify", snapshot=third)["verified"] == third
    copied = Path(call("sources", snapshot=first, destination=work)["created"])
    assert (copied / "message.nix").read_text() == '"one"' and not (copied / ".git").exists()
    archive = Path(call("export", snapshot=first, destination=work)["created"])
    proof = catalog.recover("verify", str(archive), "")["fingerprint"]
    refused(call, "import", file=str(archive), confirm="f" * 64)
    migrated = call("import", file=str(archive), confirm=proof)["saved"]
    assert migrated != first and archive.is_file()
    if not DAEMON:
        managed = catalog.archives / ("123-" + entries[0] + ".nfc")
        shutil.copyfile(archive, managed)
        base = cache.private(home / ".local/share/nixflash/images-v1")
        row = dict(catalog.read(entries[0]))
        req = dict(project=str(repo), file=str(managed), copy=str(archive), id=row["id"])
        plan = images.archive_action(base, dict(req, action="archive_preview"), catalog, row)["plan"]
        images.archive_action(base, dict(req, action="archive_retire", token=plan["token"],
                                          confirm=plan["confirm"]), catalog, row)
        assert not managed.exists() and archive.exists() and catalog.protected(row)
        print("Retired a managed archive only after authenticated external read-back.", flush=True)
    refused(call, "restore", snapshot=third, confirm=first)
    assert call("verify", snapshot=migrated)["verified"] == migrated
    print("Verified complete snapshots, optional sources and independent .nfc migration.", flush=True)

    # Reinstall with only an intact repository and a separately stored backup key.
    backup = home / "separate-key"
    shutil.copyfile(catalog.key, backup)
    backup.chmod(0o600)
    key_bytes = backup.read_bytes()
    for file in vault_path.rglob("*"):
        if file.is_file():
            assert key_bytes not in file.read_bytes() and b"AGE-SECRET-KEY-" not in file.read_bytes()
    next_home = home / "fresh"
    next_home.mkdir()
    os.environ["HOME"] = str(next_home)
    no_clone = dict(repository=str(vault_path))
    wrong = home / "wrong-key"
    wrong.write_bytes(b"# nixflash-auth-v1 " + b"0" * 64 + b"\n" + cache.run("age-keygen"))
    refused(vault.handle, dict(no_clone, action="recover_key", file=str(wrong)))
    recovered = vault.handle(dict(no_clone, action="recover_key", file=str(backup)))
    assert not recovered["key_restored"]
    assert recovered["repository_id"] == created["repository_id"]
    assert vault.handle(dict(no_clone, action="recover_key", file=str(backup),
                             confirm=recovered["repository_id"]))["key_restored"]
    index = vault.handle(dict(no_clone, action="reindex"))
    assert first in {row["id"] for row in index["snapshots"]}
    assert index["reindexed"] >= 3
    if not DAEMON:
        # Only this test's known, guarded synthetic outputs. No global collection.
        paths = {p for system_path in systems for p in cache.measure(system_path)}
        shared = paths - set(systems)
        assert len(paths) == 6 and len(shared) == 3
        assert all(Path(p).parent == Path("/nix/store") for p in paths)
        assert all(Path(p).name.endswith("-nixflash-vault-example") for p in systems)
        assert {Path(p).name[33:] for p in shared} == {
            "nixflash-vault-base", "nixflash-vault-tools", "nixflash-vault-drivers"}
        for identifier in entries:
            catalog.release(catalog.read(identifier), identifier[:8])
        for path in [*systems, *sorted(shared)]:
            cache.run("nix-store", "--delete", path)
        assert not any(Path(p).exists() for p in paths)
        print("All six fixture paths are absent in the disposable store.", flush=True)
        with patch.object(cache.Catalog, "pin", side_effect=InterruptedError):
            try:
                vault.handle(dict(no_clone, action="restore", snapshot=third, confirm=third))
            except InterruptedError:
                pass
            else:
                raise AssertionError("Expected interrupted registration after import")
        assert Path(systems[2]).exists()
        print("Interrupted restoration after import, before registering the new root.", flush=True)
    restored = vault.handle(dict(no_clone, action="restore", snapshot=third, confirm=third))
    assert restored["restored"] == third
    assert (Path(systems[2]) / "value").read_text().endswith("three")
    if not DAEMON:
        assert vault.handle(dict(no_clone, action="restore", snapshot=first, confirm=first))["restored"] == first
        mirror_repo = vault.Vault(Path(mirror["path"]))
        middle, = [k for k, item in mirror_repo.inventory().items() if item["entry"]["id"] == entries[1]]
        restored_middle = vault.handle(dict(repository=mirror["path"], action="restore",
                                            snapshot=middle, confirm=middle))
        assert restored_middle["restored"] == middle
        assert all(Path(p).exists() for p in paths)
        for version, path in zip(("one", "two", "three"), systems):
            assert (Path(path) / "value").read_text().endswith(version)
        print("Independent versions restored in reverse and mixed order including the replica.", flush=True)
    print("Reinstalled key and verified restoration independently of clone and previous catalogue.", flush=True)
    pack = next(file for file in (vault_path / "data").rglob("*") if file.is_file())
    assert not pack.is_symlink() and pack.resolve().is_relative_to(vault_path / "data")
    # Move one pack away briefly. No simulation of a missing file permits a prune.
    missing = home / "missing-pack"
    pack.rename(missing)
    try:
        refused(vault.handle, dict(no_clone, action="reindex"))
    finally:
        missing.rename(pack)
    print("Rejected missing pack.", flush=True)
    pack.chmod(0o600)
    with pack.open("r+b") as output:
        first_byte = output.read(1)
        output.seek(0)
        output.write(bytes([first_byte[0] ^ 1]))
    refused(vault.handle, dict(no_clone, action="reindex"))
    print("Rejected corrupted repository.", flush=True)
