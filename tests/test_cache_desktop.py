"""Synthetic catalogue, recovery and desktop integration invariants."""
from pathlib import Path
import json
import os
import subprocess as sp
import sys
import tempfile
import unittest
from unittest.mock import patch

if sys.platform != "linux" or sys.version_info < (3, 11):
    raise unittest.SkipTest("The optional cache worker needs Linux and Python 3.11+")

from scripts import cache


class DesktopCacheTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        env = patch.dict(os.environ, {"HOME": str(self.home)})
        env.start()
        self.addCleanup(env.stop)
        self.catalog = cache.Catalog(self.home / "repo")
        self.rows = [dict(id=token, profile="demo", lock_sha256=token * 64) for token in "abcd"]

    def test_project_and_pairwise_measures_are_independent(self):
        gib = 2 ** 30
        usage = {k: {"shared": 4 * gib, k: n * gib} for n, k in enumerate("abc", 1)}
        usage["d"] = {}
        self.assertEqual(cache.summarize(self.rows, usage), 10 * gib)
        self.assertEqual([r["exclusive_bytes"] // gib for r in self.rows], [1, 2, 3, 0])
        usage["c"]["a"] = gib
        self.assertEqual(cache.summarize(self.rows, usage), 10 * gib)
        pair = cache.compare(self.rows, usage, "a", "b")
        self.assertEqual(pair["shared"]["paths"], ["shared"])
        self.assertEqual(pair["delta_bytes"], gib)
        self.assertEqual(pair["removed"], dict(count=1, paths=["a"], bytes=gib))
        self.assertEqual(pair["added"]["bytes"], 2 * gib)
        self.assertAlmostEqual(pair["reuse_fraction"], 4 / 6)
        self.assertEqual(pair["shared_path_fraction"], .5)
        self.assertTrue(pair["lock_changed"])
        for target in ("a", "d", "unknown"):
            with self.assertRaises(cache.Refused):
                cache.compare(self.rows, usage, "a", target)
        self.rows[1]["profile"] = "different"
        with self.assertRaises(cache.Refused):
            cache.compare(self.rows, usage, "a", "b")

    def test_empty_single_zero_and_contradictory_inventory(self):
        self.assertEqual(cache.summarize([], {}), 0)
        self.assertEqual(cache.summarize(self.rows[:1], {"a": {"only": 10}}), 10)
        self.assertEqual(self.rows[0]["exclusive_bytes"], 10)
        pair = cache.compare(self.rows, {"a": {"x": 1}, "b": {"y": 0}}, "a", "b")
        self.assertIsNone(pair["reuse_fraction"])
        with self.assertRaises(cache.Refused):
            cache.summarize(self.rows[:2], {"a": {"x": 1}, "b": {"x": 2}})

    def test_build_history_is_optional_and_bound_to_project_revision_and_lock(self):
        jobs = cache.private(self.catalog.base.parent / "jobs-v1")
        repo = self.catalog.repo
        key = ("demo", "a" * 40, "c" * 64)
        image = self.home / "board.img"
        image.write_bytes(b"demo")
        manifest = dict(profile_id=key[0], source_revision=key[1], lock_sha256=key[2], size_bytes=4)
        job = dict(id="1" * 32, path=str(repo), profile=key[0], revision=key[1], lock_sha256=key[2],
                   state="succeeded", status={"elapsed_secs": 60}, manifest=manifest,
                   location={"image_path": str(image)}, started=1234)
        cache.publish(jobs / ("1" * 32 + ".json"), cache.encode(job))
        cache.publish(jobs / ("2" * 32 + ".json"), cache.encode(dict(job, id="2" * 32, started=4567, state="failed")))
        cache.publish(jobs / ("3" * 32 + ".json"), b"broken")
        cache.publish(jobs / ("4" * 32 + ".json"), cache.encode(dict(job, id="4" * 32, lock_sha256="b" * 64)))
        result = cache.job_results(repo)
        self.assertEqual(set(result), {key})
        self.assertEqual(result[key]["started"], 1234)
        self.assertEqual(result[key]["elapsed_secs"], 60)
        self.assertEqual(result[key]["image_bytes"], 4)
        self.assertIn("image_free_bytes", result[key])
        self.assertFalse(cache.job_results(self.home / "another"))

    def test_progress_has_no_paths_and_uses_independent_operation_ids(self):
        status = cache.Progress(self.catalog.directory, "a" * 64)
        other = cache.Progress(self.catalog.directory, "b" * 64)
        status("encrypt", 5, 10)
        self.assertEqual(status.read(), dict(phase="encrypt", complete=5, total=10))
        self.assertEqual(other.read(), {})
        self.assertFalse(status.file.stat().st_mode & 0o077)
        status.close()
        self.assertFalse(status.read())
        with self.assertRaises(cache.Refused):
            cache.Progress(self.catalog.directory, "../escape")
        with cache.operations_lock(), self.assertRaises(cache.Refused), cache.operations_lock():
            self.fail("build and cache cannot modify the same store concurrently")

    def test_post_build_requires_the_worker_lease(self):
        lock = cache.private(self.catalog.base.parent / "jobs-v1") / "active.lock"
        with lock.open("xb") as handle:
            lock.chmod(0o600)
            cache.inherited_lease(handle.fileno())
            with self.assertRaises(cache.Refused), cache.operations_lock():
                self.fail("overlap")
            with tempfile.TemporaryFile() as other, self.assertRaises(cache.Refused):
                cache.inherited_lease(other.fileno())

    def test_no_new_key_when_marker_and_key_are_missing_but_backups_exist(self):
        cache.publish(self.catalog.archives / "sample.nfc", cache.MAGIC)
        self.assertEqual(self.catalog.key_state(), "recover")
        with self.assertRaises(cache.Refused), patch.object(cache, "run") as run:
            self.catalog.keys(create=True)
        run.assert_not_called()

    def test_refuse_symlink_before_creating_a_child(self):
        parent = self.home / "unsafe"
        parent.symlink_to(self.catalog.directory)
        with self.assertRaises(cache.Refused):
            cache.private(parent / "unwanted")
        self.assertFalse((self.catalog.directory / "unwanted").exists())

    def test_external_copy_is_encrypted_file_only_and_never_replaces(self):
        source = self.catalog.archives / "sample.nfc"
        cache.publish(source, cache.MAGIC + b"encrypted fixture")
        folder = self.home / "copie chiffrée"
        folder.mkdir()
        target = Path(cache.external_copy(source, folder, self.catalog.repo, self.catalog.progress))
        self.assertEqual(target.read_bytes(), source.read_bytes())
        self.assertEqual(list(folder.iterdir()), [target])
        with self.assertRaises(FileExistsError):
            cache.external_copy(source, folder, self.catalog.repo, self.catalog.progress)
        link = self.home / "link"
        link.symlink_to(folder)
        with self.assertRaises(cache.Refused):
            cache.external_copy(source, link, self.catalog.repo, self.catalog.progress)

    def test_key_import_is_bound_to_original_marker_and_never_overwrites(self):
        backup = self.home / "private key"
        # Deliberately invalid fixture. The external age parser is stubbed.
        data = b"# nixflash-auth-v1 " + b"a" * 64 + b"\nAGE-SECRET-KEY-TEST\n"
        cache.publish(backup, data)
        cat = self.catalog
        with patch.object(cache, "run", return_value=b"age1fixture\n"):
            with self.assertRaises(cache.Refused):
                cat.recover_key(str(backup), "", "", False)
            cache.publish(cat.base / "key-id", cache.digest(data).encode())
            self.assertEqual(cat.key_state(), "missing")
            proof = cat.recover_key(str(backup), "", "", False)
            self.assertEqual(proof["key_evidence"], "marker")
            self.assertNotIn(cache.digest(data), json.dumps(proof))
            self.assertFalse(cat.key.exists())
            with self.assertRaises(cache.Refused):
                cat.recover_key(str(backup), "", "b" * 64, True)
            backup.write_bytes(data + b"# altered\n")
            with self.assertRaises(cache.Refused):
                cat.recover_key(str(backup), "", proof["key_proof"], True)
            backup.write_bytes(data)
            cat.recover_key(str(backup), "", proof["key_proof"], True)
            self.assertEqual(cat.key_state(), "ready")
            self.assertEqual(cat.key.read_bytes(), data)
            self.assertFalse(cat.key.stat().st_mode & 0o077)
            with self.assertRaises(cache.Refused):
                cat.recover_key(str(backup), "", proof["key_proof"], True)

    def test_key_link_and_open_permissions_are_refused(self):
        file = self.home / "candidate"
        cache.publish(file, b"example")
        link = self.home / "link"
        link.symlink_to(file)
        with self.assertRaises(cache.Refused):
            cache.private_bytes(link)
        file.chmod(0o644)
        with self.assertRaises(cache.Refused):
            cache.private_bytes(file)

    def test_admin_command_is_scoped_and_never_invoked_for_arbitrary_inputs(self):
        folder = cache.private(self.catalog.directory / "cache")
        path = "/nix/store/" + "a" * 32 + "-demo"
        signer = "nixflash-" + "0" * 24 + ":" + "A" * 43 + "="
        with patch.object(cache, "system_executable", side_effect=["/system/pkexec", "/system/nix"]), \
                patch.object(sp, "run", return_value=sp.CompletedProcess([], 0)) as run:
            for args in ((folder, "--other", path), (folder, signer, "/dev/null"), (self.home, signer, path)):
                with self.assertRaises(cache.Refused):
                    cache.authorized_import(*args)
            run.assert_not_called()
            cache.authorized_import(folder, signer, path)
            command = run.call_args.args[0]
            self.assertEqual(command[:3], ["/system/pkexec", "--disable-internal-agent", "/system/nix"])
            self.assertIn("--offline", command)
            self.assertEqual(command[command.index("require-sigs") + 1], "true")
            self.assertEqual(command[command.index("trusted-public-keys") + 1], signer)
            self.assertEqual(command[-4:], ["copy", "--from", folder.as_uri(), path])
