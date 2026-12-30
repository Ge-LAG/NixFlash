"""Image lifecycle tests. Local fixtures only, no real Nix store or system roots."""
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

if sys.platform != "linux" or sys.version_info < (3, 11):
    raise unittest.SkipTest("The optional image worker requires Linux and Python 3.11+")

from scripts import cache

with patch.dict(sys.modules, {"cache": cache}):
    from scripts import images


class Images(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.addCleanup(os.umask, os.umask(0o077))
        env = patch.dict(os.environ, {"HOME": str(self.root)})
        env.start()
        self.addCleanup(env.stop)
        self.repo = self.root / "clone témoin"
        self.repo.mkdir()
        self.export = self.root / "nixflash-T3st01"
        self.export.mkdir()
        self.image = self.export / "témoin.img"
        self.data = b"SYNTHETIC non-bootable secret sample\n" * 2048
        self.image.write_bytes(self.data)
        self.sidecar = self.image.with_suffix(".json")
        self.raw = (json.dumps(dict(format_version=1, builder="nix", profile_id="demo",
                                    profile_name="Example", profile_kind="sd_card", architecture="aarch64",
                                    encoding="raw", target_attribute="packages.aarch64-linux.sd",
                                    source_revision="a" * 40, lock_sha256="b" * 64, nix_version="fake",
                                    sha256=cache.digest(self.data), size_bytes=len(self.data)),
                               indent=2) + "\n").encode()
        self.sidecar.write_bytes(self.raw)
        self.cat = cache.Catalog(self.repo)
        self.id = self.action("register", file=str(self.image))["images"][0]["id"]

    def action(self, action, **args):
        return images.handle({"area": "images", "action": action, "project": str(self.repo), **args})

    def plan(self, operation):
        return self.action("preview", operation=operation, id=self.id)["plan"]

    def apply(self, plan, **extra):
        args = {k: plan[k] for k in ("operation", "id", "token", "confirm")}
        return self.action("apply", **(args | extra))

    def test_archive_retirement_rechecks_both_files_and_keeps_other_assets(self):
        item = dict(profile="demo", revision="a" * 40, lock_sha256="b" * 64, id="c" * 64)
        local = self.cat.archives / ("123-" + item["id"] + ".nfc")
        local.write_bytes(cache.MAGIC + b"test" * 42)
        copy = self.root / "archive.nfc"
        copy.write_bytes(local.read_bytes())
        opts = dict(file=str(local), copy=str(copy), id=self.id)
        proof = dict(verified={"id": item["id"]}, fingerprint=cache.hashfile(local))
        original = self.action("list")["images"][0]
        with patch.object(cache.Catalog, "read", return_value=item), \
                patch.object(cache.Catalog, "recover", return_value=proof):
            plan = self.action("archive_preview", **opts)["plan"]
            with self.assertRaises(cache.Refused):
                self.action("archive_retire", **opts, confirm="wrong", token=plan["token"])
            copy.write_bytes(b"X" * plan["bytes"])
            with self.assertRaises(cache.Refused):
                self.action("archive_retire", **opts, confirm=plan["confirm"], token=plan["token"])
            copy.write_bytes(local.read_bytes())
            os.utime(copy, (123456, 123456))
            with self.assertRaises(cache.Refused):
                self.action("archive_retire", **opts, confirm=plan["confirm"], token=plan["token"])
            plan = self.action("archive_preview", **opts)["plan"]
            result = self.action("archive_retire", **opts, confirm=plan["confirm"], token=plan["token"])
        self.assertFalse(local.exists())
        self.assertTrue(copy.exists())
        self.assertEqual(self.image.read_bytes(), self.data)
        self.assertEqual(self.sidecar.read_bytes(), self.raw)
        self.assertEqual(result["images"][0]["protection"], original["protection"])

    def test_strict_preview_token_and_independent_image_removal(self):
        witness = self.cat.directory / "fixture"
        witness.write_bytes(b"untouched")
        preview = self.plan("remove_raw")
        self.assertEqual(preview["bytes"], len(self.data))
        self.assertEqual(self.image.read_bytes(), self.data)
        for override in ({"confirm": "yes"}, {"token": "0.bogus"}, {"operation": "remove_folder"}):
            with self.assertRaises(cache.Refused):
                self.apply(preview, **override)
        self.action("update", id=self.id, label="Version été", favorite=True, hardware=True, fallback=False)
        with self.assertRaises(cache.Refused):
            self.apply(preview)
        state = self.apply(self.plan("remove_raw"))
        self.assertFalse(self.image.exists())
        self.assertEqual(self.sidecar.read_bytes(), self.raw)
        self.assertEqual(witness.read_bytes(), b"untouched")
        self.assertEqual(state["images"][0]["recovery"], ["locate"])
        self.assertEqual(state["images"][0]["label"], "Version été")
        self.assertEqual(state["metrics"]["missing"], 1)
        survivor = self.export / "unrelated"
        survivor.write_bytes(b"stay")
        with self.assertRaises(cache.Refused):
            self.plan("remove_folder")
        self.assertEqual(survivor.read_bytes(), b"stay")
        survivor.rename(self.root / "survivor")
        state = self.apply(self.plan("remove_folder"))
        self.assertFalse(self.export.exists())
        self.assertEqual(state["images"][0]["sha256"], cache.digest(self.data))

    def test_unavailable_changed_links_expiry_and_capacity(self):
        preview = self.plan("remove_raw")
        with patch.object(images.time, "time", return_value=int(preview["token"].split(".")[0]) + 901):
            with self.assertRaises(cache.Refused):
                self.apply(preview)
        with patch.object(images.shutil, "disk_usage", return_value=SimpleNamespace(free=1)):
            with self.assertRaisesRegex(cache.Refused, "image_space"):
                self.action("copy", id=self.id, destination=str(self.root))
        original = self.root / "original"
        self.image.rename(original)
        self.image.symlink_to(original)
        with self.assertRaises((OSError, cache.Refused)):
            self.apply(preview)
        self.assertEqual(original.read_bytes(), self.data)
        self.image.unlink()
        self.image.write_bytes(b"different")
        self.assertEqual(self.action("verify", id=self.id)["images"][0]["verification"], "invalid")
        with self.assertRaises(cache.Refused):
            self.apply(preview)
        self.assertTrue(self.image.is_file())

    def test_copy_and_detached_iso_do_not_require_the_clone(self):
        copy = Path(self.action("copy", id=self.id, destination=str(self.root))["result"])
        self.assertEqual(copy.read_bytes(), self.data)
        self.assertEqual(copy.with_suffix(".json").read_bytes(), self.raw)
        iso = self.root / "sample.iso"
        iso.write_bytes(self.data)
        iso.with_suffix(".json").write_bytes(self.raw)
        row = self.action("register", project="", file=str(iso.with_suffix(".json")))["images"][0]
        self.assertEqual(row["image"], str(iso))
        self.assertFalse(row["source"])
        self.assertIsNone(row["snapshot"])
        self.assertEqual(self.action("projects")["projects"], [str(self.repo)])

    def test_global_and_per_project_rules_only_recommend(self):
        first = self.action("list")["images"][0]
        rows = [dict(first, date=n, id=str(n)) for n in range(1, 7)]
        rows[0]["favorite"] = rows[1]["hardware"] = rows[2]["fallback"] = True
        rows[3]["present"] = False
        for mode in ("latest", "weekly", "monthly", "yearly"):
            policy = images.DEFAULT | {"raw": dict(mode=mode, count=1)}
            self.assertEqual([r["id"] for r in images.advise(rows, policy)], ["5"])
        policy = images.DEFAULT | {"cache": dict(mode="days", count=30), "alert_bytes": 2 ** 53 - 1}
        self.assertTrue(self.action("policy", scope="global", policy=policy)["metrics"]["alert"])
        self.assertEqual(self.action("policy", scope="project", policy=images.DEFAULT)["policy"], images.DEFAULT)
        self.assertEqual(self.action("policy_reset")["policy"], policy)
        with self.assertRaises(cache.Refused):
            self.action("policy", scope="global", policy=policy | {"raw": {"mode": "delete", "count": 0}})
        self.assertEqual(self.image.read_bytes(), self.data)

    def test_central_protection_precedes_separate_export_release_and_preserves_external_root(self):
        # The target is deliberately absent. All queries and pinning are stubbed.
        store = "/nix/store/" + "a" * 32 + "-imaginary"
        link = self.export / "gc-demo/system"
        link.parent.mkdir()
        link.symlink_to(store)
        external = self.root / "external"
        external.symlink_to(store)
        item = cache.record("demo", "a" * 40, "b" * 64, store)
        central = self.cat.roots / item["id"]

        def roots(*args):
            self.assertEqual(args, ("nix-store", "--query", "--roots", store))
            return b"\n".join(os.fsencode(p) for p in (link, central, external) if p.is_symlink())

        def pin(record):
            self.assertEqual(record, item)
            self.assertTrue(link.is_symlink())
            cache.publish(self.cat.directory / (item["id"] + ".json"), cache.encode(item))
            central.symlink_to(store)

        with (patch.object(cache, "run", side_effect=roots),
              patch.object(cache, "inspect_manifest", return_value={"fingerprint": cache.digest(self.raw)}),
              patch.object(cache, "resolve", return_value=store),
              patch.object(cache, "measure", return_value={store: 42}),
              patch.object(cache.Catalog, "pin", side_effect=pin),
              patch.object(cache.Catalog, "protected", side_effect=lambda _: central.is_symlink())):
            with self.assertRaises(cache.Refused):
                self.plan("release_export")
            transfer = self.plan("transfer")
            with self.assertRaises(cache.Refused):
                self.apply(transfer)
            state = self.apply(transfer, accepted=True, revision=item["revision"], lock_sha256=item["lock_sha256"])
            self.assertEqual(state["metrics"]["duplicates"], 1)
            self.assertEqual(state["images"][0]["protection"]["external"], 1)
            self.assertTrue(link.is_symlink())
            plan = self.plan("release_export")
            external.rename(self.root / "moved")
            with self.assertRaises(cache.Refused):
                self.apply(plan)
            self.assertTrue(link.is_symlink())
            (self.root / "moved").rename(external)
            self.apply(self.plan("release_export"))
            self.assertFalse(link.is_symlink())
            self.assertTrue(central.is_symlink() and external.is_symlink())

    @unittest.skipUnless(shutil.which("zstd"), "Requires zstd")
    def test_compressed_and_raw_files_are_independent(self):
        compressed = Path(self.action("compress", id=self.id)["result"])
        with self.assertRaises(cache.Refused):
            self.action("compress", id=self.id)
        self.apply(self.plan("remove_raw"))
        self.assertTrue(compressed.is_file())
        self.action("decompress", id=self.id)
        self.assertEqual(self.image.read_bytes(), self.data)
        self.apply(self.plan("remove_compressed"))
        self.assertFalse(compressed.exists())
        self.assertEqual(self.image.read_bytes(), self.data)

    @unittest.skipUnless(all(shutil.which(cmd) for cmd in ("zstd", "age", "age-keygen")), "Requires age and zstd")
    def test_nfi_roundtrip_recovery_and_corruption_without_source_or_prior_marker(self):
        with self.assertRaisesRegex(cache.Refused, "image_key"):
            self.action("backup", id=self.id, destination=str(self.root))
        self.cat.keys(create=True)
        backup = Path(self.action("backup", id=self.id, destination=str(self.root))["result"])
        encrypted = backup.read_bytes()
        self.assertTrue(encrypted.startswith(images.MAGIC))
        for value in (os.fsencode(self.root), b"secret sample", self.cat.key.read_bytes(), b"source_revision"):
            self.assertNotIn(value, encrypted)
        corrupt = self.root / "corrupt.nfi"
        corrupt.write_bytes(encrypted[:-1])
        with self.assertRaises(cache.Refused):
            self.action("restore", file=str(corrupt), destination=str(self.root))
        key = self.root / "fixture.agekey"
        self.cat.key.rename(key)
        (self.cat.base / "key-id").rename(self.root / "old-marker")
        recovery = dict(project="", file=str(key), target=str(backup))
        token = self.action("check_key", **recovery)["key_proof"]
        with self.assertRaises(cache.Refused):
            self.action("restore_key", confirm="wrong", **recovery)
        self.assertFalse(self.cat.key.exists())
        self.action("restore_key", confirm=token, **recovery)
        result = self.action("restore", project="", file=str(backup), destination=str(self.root))
        restored = Path(result["result"])
        self.assertEqual(restored.read_bytes(), self.data)
        self.assertEqual(restored.with_suffix(".json").read_bytes(), self.raw)
        self.assertTrue(result["images"][0]["present"])
        self.assertNotIn(str(key), json.dumps(result))
