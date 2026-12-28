"""Small cache invariants. No Nix installation, network or real user files needed."""
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

if sys.platform != "linux" or sys.version_info < (3, 11):
    raise unittest.SkipTest("The optional cache worker needs Linux and Python 3.11+")

from scripts import cache


class CacheTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        home = Path(work.name).resolve()
        env = patch.dict(os.environ, {"HOME": str(home)})
        env.start()
        self.addCleanup(env.stop)
        self.home = home
        self.system = "/nix/store/" + "a" * 32 + "-example"
        self.item = cache.record("demo", "b" * 40, "c" * 64, self.system)

    def test_project_catalogues_and_concurrent_operations(self):
        a = cache.Catalog(self.home / "a")
        b = cache.Catalog(self.home / "b")
        self.assertNotEqual(a.directory, b.directory)
        self.assertEqual(a.key, b.key)
        path = a.directory / (self.item["id"] + ".json")
        cache.publish(path, cache.encode(self.item))
        self.assertEqual(a.read(self.item["id"]), self.item)
        with self.assertRaises(cache.Refused):
            b.read(self.item["id"])
        with self.assertRaises(FileExistsError):
            cache.publish(path, b"")
        with a.locked(), self.assertRaises(cache.Refused), b.locked():
            self.fail("overlapping operations")

    def test_no_traversal_or_unexpected_store_paths(self):
        catalog = cache.Catalog(self.home / "repo")
        for token in ("../../secrets", "a" * 63, ""):
            with self.assertRaises(cache.Refused):
                catalog.read(token)
        for name in ("/etc/passwd", "../nix-cache-info", "nar/../x.nar", "nar/a.nar.zst/etc"):
            self.assertFalse(cache.cache_name(name))
        self.assertTrue(cache.cache_name("nar/abcd1234.nar.zst"))
        with self.assertRaises(cache.Refused):
            cache.validate(dict(self.item, path=self.system + "/file"))
        with self.assertRaises(cache.Refused):
            cache.validate(dict(self.item, profile="other"))
        with self.assertRaises(cache.Refused):
            cache.validate(dict(self.item, executable="anything"))

    def test_root_replaced_by_someone_else_is_never_removed(self):
        catalog = cache.Catalog(self.home / "repo")
        root = catalog.roots / self.item["id"]
        root.symlink_to(self.home / "other")
        with self.assertRaises(cache.Refused):
            catalog.release(self.item, self.item["id"][:8])
        self.assertTrue(root.is_symlink())

    def test_shared_missing_and_identical_systems(self):
        rows = [dict(id=key) for key in "abcd"]
        usage = {"a": {"shared": 5, "old": 3}, "b": {"shared": 5, "new": 9}, "c": {}}
        usage["d"] = usage["a"]
        self.assertEqual(cache.summarize(rows, usage), 17)
        self.assertEqual([r["shared_bytes"] for r in rows], [8, 5, 0, 8])
        self.assertFalse(rows[2]["present"])

    def test_stream_authentication_and_key_permissions(self):
        sink = io.BytesIO()
        data = b"x" * (cache.BLOCK + 25)
        original = cache.authenticate(io.BytesIO(data), b"one", sink)
        self.assertEqual(sink.getvalue(), data)
        self.assertNotEqual(original, cache.authenticate(io.BytesIO(data), b"two"))
        self.assertNotEqual(original, cache.authenticate(io.BytesIO(data[:-1]), b"one"))
        catalog = cache.Catalog(self.home / "repo")
        catalog.key.parent.mkdir(parents=True, mode=0o700)
        catalog.key.write_bytes(b"# nixflash-auth-v1 " + b"a" * 64 + b"\n")
        catalog.key.chmod(0o644)
        with self.assertRaises(cache.Refused):
            catalog.keys()

    def test_insufficient_space_and_missing_store(self):
        with self.assertRaises(cache.Refused):
            cache.capacity(self.home, 2 ** 80)
        with patch.object(Path, "exists", return_value=False), patch.object(cache, "nix") as nix:
            self.assertEqual(cache.measure(self.system), {})
            nix.assert_not_called()
