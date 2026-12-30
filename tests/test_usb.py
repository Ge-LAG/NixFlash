"""USB acceptance and refusal tests. No system bus and no real device is opened."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import cache
import usb


class FakeBus:
    def __init__(self, path):
        self.path = path
        self.opened = 0
        self.denied = False
        self.replace = False
        self.info = {
            "stick": {usb.DRIVE: dict(ConnectionBus="usb", Removable=True,
                MediaAvailable=True, Optical=False, MediaRemovable=False, Media="thumb",
                Model="Demo key", Serial="A123456", Size=8192)},
            "whole": {usb.BLOCK: dict(DeviceNumber=2048, Drive="stick", Size=8192,
                HintSystem=False, HintIgnore=False, ReadOnly=False,
                IdType="", IdUUID="", IdLabel="", IdUsage="")},
        }
        self.info["part"] = {usb.PART: {"Table": "whole"}, usb.FS: {"MountPoints": []},
                             usb.BLOCK: dict(self.info["whole"][usb.BLOCK], DeviceNumber=2049,
                                             Size=4096, IdType="vfat", IdUsage="filesystem")}

    def objects(self):
        return self.info

    @contextlib.contextmanager
    def exclusive(self, obj):
        assert obj == "whole"
        if self.denied:
            raise cache.Refused("usb_authorization")
        self.opened += 1
        if self.replace:
            self.info["stick"][usb.DRIVE]["Serial"] = "replacement"
        with self.path.open("r+b", buffering=0) as target:
            yield target.fileno()


class Usb(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        home = Path(temp.name).resolve()
        env = patch.dict(os.environ, HOME=str(home))
        env.start()
        self.addCleanup(env.stop)
        self.file = home / "installer.iso"
        self.data = b"NOT BOOTABLE".ljust(4096, b"x")
        self.file.write_bytes(self.data)
        self.digest = hashlib.sha256(self.data).hexdigest()
        self.manifest = dict(sha256=self.digest, size_bytes=len(self.data), format_version=1,
                             source_revision="1" * 40, lock_sha256="b" * 64, builder="nix",
                             architecture="x86_64", profile_kind="installer", profile_id="pc",
                             encoding="raw", target_attribute="packages.x86_64-linux.installer")
        self.sidecar = self.file.with_suffix(".json")
        self.sidecar.write_text(json.dumps(self.manifest))
        self.target = home / "test.virtual"
        self.target.write_bytes(b"X" * 8192)
        self.bus = FakeBus(self.target)
        self.sysfs = dict(seq=1, path="/test", node="/dev/fiction", members=["8:0", "8:1"], capacity=8192)
        mock = patch.object(usb, "kernel", return_value=self.sysfs)
        mock.start()
        self.addCleanup(mock.stop)
        entries, count = usb.inventory(self.bus)
        self.assertEqual((len(entries), count), (1, 0))
        self.request = dict(file=str(self.file), target=entries[0]["id"], sha256=self.digest,
                            trusted_sha256=self.digest, expected=self.manifest)

    def plan(self):
        view = usb.preview(self.bus, self.request)
        return dict(area="usb", action="write", token=view["token"], confirm=view["phrase"])

    def test_usb_accepts_safe_project_package_names_only(self):
        for target in ("packages.x86_64-linux.recovery.live-image", "packages.x86_64-linux.demo"):
            self.manifest["target_attribute"] = target
            self.sidecar.write_text(json.dumps(self.manifest))
            self.plan()
        for target in ("packages.x86_64-linux.", "packages.x86_64-linux..iso",
                       "packages.aarch64-linux.iso", "packages.x86_64-linux.iso#other",
                       "packages.x86_64-linux.iso --impure", "packages.x86_64-linux." + "a" * 256):
            with self.subTest(target=target), self.assertRaises(cache.Refused):
                self.manifest["target_attribute"] = target
                self.sidecar.write_text(json.dumps(self.manifest))
                self.plan()
        self.assertEqual(self.bus.opened, 0)

    def test_refuse_internal_fixed_mounted_protected_or_ambiguous(self):
        for obj, component, name, value in (
            ("stick", usb.DRIVE, "ConnectionBus", "nvme"),
            ("stick", usb.DRIVE, "Media", "fixed"),
            ("stick", usb.DRIVE, "Serial", ""),
            ("stick", usb.DRIVE, "Model", "External SSD"),
            ("part", usb.FS, "MountPoints", [b"/mount"]),
            ("part", usb.PART, "Table", "other"),
            ("part", usb.BLOCK, "IdLabel", "VTOYEFI"),
            ("part", usb.BLOCK, "IdType", "BitLocker"),
            ("part", usb.BLOCK, "IdUsage", "crypto"),
            ("part", usb.BLOCK, "HintSystem", True),
            ("whole", usb.BLOCK, "ReadOnly", True),
        ):
            with self.subTest(name=name), patch.dict(self.bus.info[obj][component], {name: value}):
                self.assertEqual(usb.inventory(self.bus)[0], [])
        del self.bus.info["part"]
        self.assertEqual(usb.inventory(self.bus)[0], [])

    def test_refuse_untrusted_or_synthetic_source_and_raw_device_path(self):
        for change in (dict(trusted_sha256=None), dict(target="/dev/fiction"),
                       dict(expected={}), dict(file=str(self.target))):
            with self.assertRaises(cache.Refused):
                usb.preview(self.bus, self.request | change)
        self.sidecar.write_text(json.dumps(self.manifest | dict(builder="synthetic")))
        with self.assertRaises(cache.Refused):
            self.plan()
        self.assertEqual(self.bus.opened, 0)

    def test_unique_confirmation_expires_and_cannot_redirect(self):
        old = self.plan()
        latest = self.plan()
        for request in (old, latest | dict(target="/dev/other"), latest | dict(confirm="yes")):
            with self.assertRaises(cache.Refused):
                usb.write(self.bus, request)
        latest = self.plan()
        with patch.object(usb, "now", return_value=usb.now() + 301), self.assertRaises(cache.Refused):
            usb.write(self.bus, latest)
        self.assertEqual(self.bus.opened, 0)

    def test_dismiss_is_capability_bound(self):
        plan = self.plan()
        usb.handle(dict(action="dismiss", token="other"))
        self.assertTrue((usb.state_dir() / "plan.json").exists())
        usb.handle(dict(action="dismiss", token=plan["token"]))
        with self.assertRaises(cache.Refused):
            usb.write(self.bus, plan)
        self.assertEqual(self.bus.opened, 0)

    def test_refuse_changed_source_or_replug(self):
        plan = self.plan()
        self.sysfs["seq"] += 1
        with self.assertRaises(cache.Refused):
            usb.write(self.bus, plan)
        self.sysfs["seq"] -= 1
        plan = self.plan()
        self.file.write_bytes(b"Y" * len(self.data))
        with self.assertRaises(cache.Refused):
            usb.write(self.bus, plan)
        self.assertEqual(self.bus.opened, 0)

    def test_refuse_denied_busy_or_substituted_after_authorization(self):
        self.bus.denied = True
        plan = self.plan()
        with self.assertRaisesRegex(cache.Refused, "usb_authorization"):
            usb.write(self.bus, plan)
        self.bus.denied = False
        with self.assertRaises(cache.Refused):
            usb.write(self.bus, plan)
        with self.assertRaisesRegex(cache.Refused, "usb_device"):
            usb.write(self.bus, self.plan())  # Production check rejects the regular file.
        self.bus.replace = True
        with patch.object(usb, "check_fd"), self.assertRaises(cache.Refused):
            usb.write(self.bus, self.plan())
        self.assertEqual(self.target.read_bytes(), b"X" * 8192)

    def test_bounded_copy_and_one_shot_receipt(self):
        plan = self.plan()
        with patch.object(usb, "check_fd") as check, patch.object(usb, "CHUNK", 1536):
            result = usb.write(self.bus, plan)
            self.assertEqual(check.call_count, 2)
        self.assertEqual(self.target.read_bytes(), self.data + b"X" * 4096)
        self.assertEqual(result["sha256"], self.digest)
        self.assertTrue(result["readback"])
        self.assertFalse(result["boot_observed"])
        with self.assertRaises(cache.Refused):
            usb.write(self.bus, plan)
        self.assertEqual(self.bus.opened, 1)

    def test_short_write_and_failed_sync_never_succeed(self):
        for method in ("pwrite", "fsync"):
            with self.target.open("r+b") as output, patch.object(os, method, side_effect=OSError()), \
                    self.assertRaises(OSError):
                usb.copy_readback(io.BytesIO(self.data), output.fileno(),
                                  {"bytes": 4096, "sha256": self.digest}, lambda *_: None)
        with patch.object(os, "pwrite", return_value=2), self.assertRaises(cache.Refused):
            usb.copy_readback(io.BytesIO(self.data), -1, {"bytes": 4096}, lambda *_: None)

    def test_detect_single_byte_corruption(self):
        def corrupt(phase, _):
            if phase == "sync":
                with self.target.open("r+b") as other:
                    other.write(b"!")

        with self.target.open("r+b") as output, self.assertRaisesRegex(cache.Refused, "usb_readback"):
            usb.copy_readback(io.BytesIO(self.data), output.fileno(),
                              {"bytes": 4096, "sha256": self.digest}, corrupt)


if __name__ == "__main__":
    unittest.main()
