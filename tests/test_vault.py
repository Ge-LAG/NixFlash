"""Pure invariants and synthetic I/O, independent from the disposable Nix/Restic test."""
import json
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile
import unittest
from unittest.mock import patch

if sys.platform != "linux" or sys.version_info < (3, 11):
    raise unittest.SkipTest("The optional cache worker needs Linux and Python 3.11+")

from scripts import cache

with patch.dict(sys.modules, {"cache": cache}):
    from scripts import vault


class VaultTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        env = patch.dict(os.environ, {"HOME": str(self.home)})
        env.start()
        self.addCleanup(env.stop)
        self.folder = self.home / "vault"
        self.folder.mkdir(mode=0o700)
        self.key = self.home / "fixture"
        cache.publish(self.key, b"# nixflash-auth-v1 " + b"a" * 64 + b"\nAGE-SECRET-KEY-TEST\n")

    def test_six_unique_nars_and_independent_snapshot_intersections(self):
        samples = [dict(objects={obj: dict(hash=obj, bytes=10) for obj in version})
                   for version in ("ABCD", "ABCE", "ABEF")]
        stats, counts = vault.tally(samples)
        self.assertEqual(stats["logical_bytes"], 120)
        self.assertEqual(stats["unique_paths"], 6)
        self.assertEqual(stats["unique_objects"], 6)
        self.assertEqual(stats["unique_bytes"], 60)
        self.assertEqual(stats["shared_paths"], 4)
        self.assertEqual(stats["shared_bytes"], 40)
        self.assertEqual(counts["A"], 3)
        self.assertEqual(counts["D"], 1)
        self.assertEqual(vault.tally([samples[0], samples[2]])[0]["shared_bytes"], 20)
        self.assertEqual(vault.tally(samples[2:])[0]["unique_paths"], 4)
        self.assertEqual(vault.tally([])[0]["unique_bytes"], 0)
        samples[-1]["objects"]["A"]["bytes"] = 20
        with self.assertRaises(vault.VaultError):
            vault.tally(samples)

    def test_path_and_nar_identity_are_distinct(self):
        sample = dict(objects={"A": dict(hash="same", bytes=11), "B": dict(hash="same", bytes=11)})
        stats, _ = vault.tally([sample])
        self.assertEqual((stats["unique_bytes"], stats["unique_object_bytes"]), (22, 11))

    def test_size_estimates_require_comparable_observations(self):
        def sample(path, file, compressed):
            return {"objects": {path: dict(hash="h", bytes=11, file_hash=file, compressed=compressed)}}
        pair = [sample("a", "x", 5), sample("b", "x", 5)]
        self.assertEqual(vault.tally(pair)[0]["compression_delta_bytes"], 6)
        self.assertEqual(vault.tally([sample("a", "x", 20)])[0]["compression_delta_bytes"], -9)
        self.assertIsNone(vault.tally(pair + [sample("a", "y", 4)])[0]["compression_delta_bytes"])
        rows = [dict(project="p", profile="pi", added_bytes=n) for n in (35, 10, 999, None)]
        rows += [dict(project="other", profile="pi", added_bytes=1),
                 dict(project="p", profile="iso", added_bytes=3)]
        vault.estimate_growth(rows)
        self.assertEqual([row["next_growth_bytes"] for row in rows], [35] * 4 + [None, None])

    def test_interrupted_publication_never_appears_ready(self):
        instance = object.__new__(vault.Vault)
        instance.added = {}
        instance.id = "d" * 64
        pending, ready, nonce = "a" * 64, "b" * 64, "c" * 64
        rows = [dict(id=pending, tags=[vault.PENDING, nonce]), dict(id=ready, tags=[vault.READY, nonce])]
        with patch.object(instance, "snapshots", return_value=rows), \
                patch.object(instance, "manifest", return_value=dict(nonce=nonce)) as manifest:
            self.assertEqual(list(instance.inventory()), [ready])
            self.assertEqual(instance.pending, 1)
            manifest.assert_called_once_with(ready)
            rows[1]["tags"] = ["foreign"]
            with self.assertRaises(vault.VaultError):
                instance.inventory()

    def test_credential_is_never_an_argument_or_environment_value(self):
        expected = vault.password(self.key)

        def fake(command, **opts):
            self.assertNotIn(expected.strip().decode(), repr((command, opts)))
            self.assertNotIn(str(self.key), repr((command, opts)))
            self.assertEqual(opts["env"], cache.environment())
            self.assertEqual(len(opts["pass_fds"]), 1)
            descriptor = command[command.index("--password-file") + 1]
            self.assertEqual(Path(descriptor).read_bytes(), expected)
            return sp.CompletedProcess(command, 0, stdout=b"ok")

        with patch.object(cache, "tool", return_value="/system/restic"), patch.object(sp, "run", side_effect=fake):
            self.assertEqual(vault.restic(self.folder, self.key, ["snapshots"]), b"ok")
        self.key.chmod(0o644)
        with self.assertRaises(vault.VaultError):
            vault.password(self.key)

    def test_bad_paths_private_namespaces_and_linked_data_are_rejected(self):
        for path in (".", self.home, self.home / ".config/nixflash",
                     self.home / ".local/share/nixflash/storage-v1",
                     self.home / ".local/share/nixflash/cache-v1",
                     self.home / ".local/share/nixflash/jobs-v1"):
            with self.assertRaises(vault.VaultError):
                vault.repository_path(path, create=True)
        (self.folder / "link").symlink_to(self.key)
        with self.assertRaises(vault.VaultError):
            vault.repository_bytes(self.folder)
        with self.assertRaises(vault.VaultError):
            vault.repository_path(self.folder, create=True)
        for name in ("../escape", "/absolute", "a/.git/config", "cache.agekey", "ssh/id_ed25519"):
            self.assertFalse(vault.safe_source(name))

    def test_source_backup_refuses_embedded_private_key_material(self):
        (self.folder / "module.nix").write_text("-----BEGIN TEST PRIVATE KEY-----")
        with self.assertRaises(vault.VaultError):
            vault.sources(self.folder)

    def test_independent_project_ids_survive_move_and_reject_shallow_ambiguity(self):
        repo = self.home / "original"
        repo.mkdir()

        def git(*args):
            return sp.check_output(["git", "-C", repo, "-c", "user.name=Demo",
                                    "-c", "user.email=demo@example.invalid", *args], text=True).strip()

        git("init", "-q")
        (repo / "data").write_text("A")
        git("add", ".")
        git("commit", "-qm", "root")
        before = vault.project_identity(repo, git("rev-parse", "HEAD"))
        self.assertEqual(before[0], "git-roots-v1")
        repo = repo.rename(self.home / "moved")
        (repo / "data").write_text("B")
        git("commit", "-qam", "next")
        rev = git("rev-parse", "HEAD")
        self.assertEqual(vault.project_identity(repo, rev), before)
        shallow = self.home / "shallow"
        sp.check_call(["git", "clone", "-q", "--depth=1", repo.as_uri(), shallow])
        with self.assertRaises(vault.VaultError):
            vault.project_identity(shallow, rev)
        (repo / ".nixflash-project-id").write_text("b" * 64 + "\n")
        git("add", ".")
        git("commit", "-qm", "declare identity")
        declared = vault.project_identity(repo, git("rev-parse", "HEAD"))
        self.assertEqual(declared[0], "declared-v1")
        self.assertNotEqual(declared[1], before[1])
        (repo / ".nixflash-project-id").write_text("../../bad")
        git("commit", "-qam", "bad marker")
        with self.assertRaises(vault.VaultError):
            vault.project_identity(repo, git("rev-parse", "HEAD"))

    def test_manifest_reference_integrity_and_cross_version_rejection(self):
        path = "/nix/store/" + "a" * 32 + "-demo"
        member = "nar/abcd.nar.zst"
        entry = cache.record("demo", "a" * 40, "b" * 64, path)
        meta = dict(format=1, nonce="c" * 64, entry=entry, project="d" * 64, created=1,
                    signing_key="nixflash-" + "0" * 24 + ":" + "A" * 43 + "=",
                    files={"nix-cache-info": [1, "e" * 64], member: [2, "f" * 64]},
                    objects={path: dict(hash="sha256:" + "0" * 52, bytes=3, compressed=2, file=member,
                                        file_hash="f" * 64, references=[])}, sources=None)
        self.assertEqual(vault.validate(json.loads(cache.encode(meta))), meta)
        with self.assertRaises(vault.VaultError):
            vault.validate(dict(meta, format=2))
        meta["objects"][path]["references"].append("/nix/store/unavailable")
        with self.assertRaises(vault.VaultError):
            vault.validate(meta)

    def test_preflight_validates_names_sizes_and_types_before_extraction(self):
        meta = dict(files={"nar/example.nar": [10, "a" * 64]}, sources=None)
        rows = [dict(struct_type="snapshot"), dict(struct_type="node", path="/cache", type="dir"),
                dict(message_type="node", path="/manifest.json", type="file", size=len(cache.encode(meta))),
                dict(message_type="node", path="/cache/nar/example.nar", type="file", size=10)]

        def raw(values):
            return b"\n".join(cache.encode(row) for row in values)

        vault.preflight(raw(rows), meta)
        for override in (dict(path="/unexpected"), dict(path="/cache/../../target"),
                         dict(size=11), dict(type="symlink"), dict(links=2)):
            with self.assertRaises(vault.VaultError):
                vault.preflight(raw(rows[:-1] + [dict(rows[-1], **override)]), meta)
        with self.assertRaises(vault.VaultError):
            vault.preflight(raw(rows[:-1]), meta)

    def test_manifest_stdout_is_bounded_even_when_the_child_lies(self):
        cmd = [sys.executable, "-IB", "-c", "print('x' * 10000)"]
        with self.assertRaises(vault.VaultError):
            vault.bounded(cmd, self.home, [], 4096, 10)
        self.assertEqual(len(vault.bounded(cmd, self.home, [], 10001, 10)), 10001)

    def test_six_paths_with_three_shared_roots_and_three_different_toplevels(self):
        rows = [dict(objects={p: dict(hash=p, bytes=100, compressed=60, file_hash="z" + p)
                              for p in "ABC" + top}) for top in "DEF"]
        data, _ = vault.tally(rows)
        self.assertEqual((data["unique_paths"], data["shared_paths"]), (6, 3))
        self.assertEqual(data["logical_bytes"], 1200)
        self.assertEqual(data["unique_compressed_bytes"], 360)
        self.assertEqual(data["compressed_saved_bytes"], 360)

    def test_refuse_suspicious_or_oversized_source_names_before_staging(self):
        for size, name in ((32 * cache.BLOCK + 1, "large.nix"), (1, ".kube/config"), (1, "service-account.json")):
            row = f"100644 blob {'a' * 40} {size}\t{name}\0".encode()
            with patch.object(cache, "git", return_value=row), self.assertRaises(vault.VaultError):
                vault.check_source_tree(self.home, "f" * 40)
