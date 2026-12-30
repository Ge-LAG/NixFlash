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

    def test_removal_of_the_last_source_copy_is_visible_even_without_exclusive_nars(self):
        middle = self.ids[1]
        source = self.repo.records[middle]
        source.update(project="fixture", entry={"revision": "head", "profile": "sample"},
                      sources={"flake.nix": [21, "digest", False]})
        preview = storage.selection(self.repo.records, middle)
        self.assertEqual(preview["nar_bytes"], 0)
        self.assertTrue(preview["last_source_copy"])
        self.assertEqual(preview["source_bytes"], 21)
        self.repo.records["4" * 64] = source
        self.assertFalse(storage.selection(self.repo.records, middle)["last_source_copy"])

    def test_replica_preview_counts_missing_encodings_once(self):
        for row in self.repo.records.values():
            for obj in row["objects"].values():
                obj["file_hash"] = obj["hash"]
        received = {"5" * 64: self.repo.records[self.ids[0]]}
        estimate = storage.estimate_copy(self.repo.records, received)
        self.assertEqual(estimate, dict(snapshots=2, payloads=2, encoded_bytes=140))

    def test_creating_host_can_finish_without_promoting_cleanup_rights(self):
        self.state.update(authority=False, created_here=True)
        storage.commit(self.repo, self.state, "test")
        with patch.object(storage, "finish_backup") as finish:
            result = self.call("finish_backup", snapshot=self.ids[0], confirm=self.ids[0])
            finish.assert_called_once()
            self.assertTrue(result["can_finish"])
            self.assertFalse(result["authority"])
        with self.assertRaises(cache.Refused):
            self.call("plan", snapshot=self.ids[0])
        self.state["root"] = "/missing"
        storage.commit(self.repo, self.state, "moved")
        with self.assertRaises(cache.Refused):
            self.call("finish_backup", snapshot=self.ids[0], confirm=self.ids[0])

    def test_swap_during_init_and_incomplete_reindex_never_create_authority(self):
        storage.state_file(self.repo).unlink()
        request = dict(repository=str(self.root), action="init", local_authority=True)
        with patch.object(vault, "handle", return_value={"repository_id": self.copy.id}):
            with self.assertRaises(cache.Refused):
                storage.vault_request(request)
        result = dict(repository_id=self.repo.id, reindexed=0, snapshots=[])
        with patch.object(vault, "handle", return_value=result):
            with self.assertRaises(cache.Refused):
                storage.vault_request(dict(request, action="reindex"))
        self.assertFalse(storage.state_file(self.repo).exists())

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
