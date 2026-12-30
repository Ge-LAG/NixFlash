"""Fault injection on a synthetic repository. No Nix, devices or credentials."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import sys

if sys.platform != "linux" or sys.version_info < (3, 11):
    raise unittest.SkipTest("The optional cache worker needs Linux and Python 3.11+")

from scripts import cache

with patch.dict(sys.modules, {"cache": cache}):
    from scripts import vault
    with patch.dict(sys.modules, {"vault": vault}):
        from scripts import storage


class Store:
    def __init__(self, char):
        self.id = char * 64
        self.records = {}
        self.commands = []
        self.pending = False
        self.fail_prune = False

    def inventory(self):
        return dict(self.records)

    def verify(self, key):
        return self.records[key]

    def run(self, *args):
        self.commands.append(args)
        if args[0] == "snapshots":
            rows = [{"id": key} for key in self.records]
            if self.pending:
                rows.append({"id": "p" * 64})
            return json.dumps(rows).encode()
        if args[0] == "forget":
            del self.records[args[1]]
        if args[0] == "prune" and "--dry-run" not in args and self.fail_prune:
            raise OSError("interruption")

    def copy_to(self, other, ids):
        for key in ids:
            other.records[key] = self.records[key]


class StorageTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        home = Path(work.name).resolve()
        self.root = home / "repo"
        self.root.mkdir()
        self.second = home / "copy"
        self.second.mkdir()
        env = patch.dict(os.environ, HOME=str(home))
        env.start()
        self.addCleanup(env.stop)
        self.repo = Store("a")
        self.copy = Store("b")
        self.ids = ["1" * 64, "2" * 64, "3" * 64]
        for key, names in zip(self.ids, ("ABCD", "ABCE", "ABEF")):
            self.repo.records[key] = {
                "objects": {name: dict(hash=name, bytes=100, compressed=70) for name in names}
            }
        self.state = storage.read_state(self.repo, self.root)
        self.state.update(authority=True, expected=storage.index(self.repo.records))
        storage.commit(self.repo, self.state, "test")
        constructor = patch.object(storage.vault, "Vault", side_effect=lambda path:
                                   self.repo if path == self.root else self.copy)
        constructor.start()
        self.addCleanup(constructor.stop)

    def call(self, action, **opts):
        return storage.handle(dict(action=action, repository=str(self.root), **opts))

    def preview(self, target):
        plan = self.call("plan", snapshot=target)["plan"]
        return dict(snapshot=target, confirm=target, proof=plan["proof"])

    def test_middle_version_has_no_unique_object(self):
        first, middle, _ = self.ids
        plan = self.call("plan", snapshot=first)["plan"]
        self.assertEqual([o["path"] for o in plan["objects"]], ["D"])
        self.assertEqual(plan["nar_bytes"], 100)
        self.assertIsNone(plan["reclaimable"])
        self.assertEqual(self.call("plan", snapshot=middle)["plan"]["objects"], [])
        self.call("queue", **self.preview(middle))
        with self.assertRaises(cache.Refused):
            self.call("purge", **self.preview(middle))
        self.assertIn(middle, self.repo.records)
        self.call("undo", snapshot=middle)
        self.assertNotIn(middle, self.call("list")["queue"])

    def test_incomplete_inventory_or_missing_local_state_cannot_authorize_prune(self):
        target = self.ids[0]
        request = self.preview(target)
        self.repo.pending = True
        with self.assertRaises(cache.Refused):
            self.call("queue", **request)
        self.repo.pending = False
        lost = self.repo.records.pop(self.ids[-1])
        with self.assertRaises(cache.Refused):
            self.call("queue", **request)
        self.repo.records[self.ids[-1]] = lost
        storage.state_file(self.repo).unlink()
        with self.assertRaises(cache.Refused):
            self.call("plan", snapshot=target)
        self.assertFalse(any(c[0] == "forget" for c in self.repo.commands))

    def test_interruption_after_forget_resumes_only_the_same_transaction(self):
        first, middle, last = self.ids
        with patch.object(storage, "GRACE", 0):
            self.call("queue", **self.preview(middle))
        self.repo.fail_prune = True
        with self.assertRaises(OSError):
            self.call("purge", **self.preview(middle))
        self.assertEqual(self.call("list")["pending"], middle)
        with self.assertRaises(cache.Refused):
            self.call("resume", confirm=last)
        self.repo.fail_prune = False
        self.assertIsNone(self.call("resume", confirm=middle)["pending"])
        self.assertEqual(set(self.repo.records), {first, last})
        self.assertEqual(len([c for c in self.repo.commands if c[0] == "forget"]), 1)

    def test_power_loss_between_forget_and_receipt(self):
        middle = self.ids[1]
        survivors = dict(self.state["expected"])
        del survivors[middle]
        self.state["transaction"] = dict(target=middle, remaining=survivors)
        storage.commit(self.repo, self.state, "forget_intent", middle)
        del self.repo.records[middle]
        self.assertIsNone(self.call("resume", confirm=middle)["pending"])
        self.assertEqual(len(self.repo.records), 2)
        self.assertFalse(any(c[0] == "forget" for c in self.repo.commands))

    def test_directory_readback_never_implies_cloud_confirmation(self):
        key = self.copy.id
        self.state["replicas"][key] = dict(path=str(self.second), state="pending", copies=[],
                                           verified_at=None, verified_remote=False)
        storage.commit(self.repo, self.state, "test")
        result = self.call("copy", destination=key)["replicas"][0]
        self.assertEqual(result["state"], "verified_local")
        self.assertFalse(result["verified_remote"])
        self.copy.records.pop(self.ids[0])
        with self.assertRaises(cache.Refused):
            self.call("verify", destination=key)
        self.assertEqual(self.call("list")["replicas"][0]["state"], "conflict")
        self.assertEqual(len(self.repo.records), 3)
