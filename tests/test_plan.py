import copy
import json
import tempfile
from pathlib import Path
import unittest

from scripts import installer_methode as kit
from scripts import verifier_plan as plan


class Planning(unittest.TestCase):
    def setUp(self):
        self.items = [
            {"id": "T-001", "title": "Étudier", "type": "research", "status": "open",
             "detail": "Étude", "criteria": ["Constat"], "serves": ["R1"], "blocked_by": []},
            {"id": "T-002", "title": "Exporter", "type": "deliver", "status": "open",
             "detail": "Export", "risk": "normal", "criteria": ["Image"],
             "serves": ["P1"], "blocked_by": ["T-001"]},
        ]
        self.ids = {"P1", "R1"}

    def test_graph(self):
        self.assertEqual(set(plan.validate(self.items, self.ids)), {"T-001", "T-002"})

    def test_cycle(self):
        self.items[0]["blocked_by"] = ["T-002"]
        with self.assertRaisesRegex(ValueError, "cycle"):
            plan.validate(self.items, self.ids)

    def test_unknown_dependency(self):
        self.items[1]["blocked_by"] = ["T-999"]
        with self.assertRaisesRegex(ValueError, "dépendance"):
            plan.validate(self.items, self.ids)

    def test_missing_coverage(self):
        with self.assertRaisesRegex(ValueError, "sans travail"):
            plan.validate(self.items, self.ids | {"P2"})

    def test_unknown_promise(self):
        self.items[0]["serves"].append("R404")
        with self.assertRaisesRegex(ValueError, "inconnue"):
            plan.validate(self.items, self.ids)

    def test_duplicate(self):
        with self.assertRaisesRegex(ValueError, "double"):
            plan.validate(self.items + [copy.deepcopy(self.items[0])], self.ids)


class Maintenance(unittest.TestCase):
    def test_wrong_kit_cannot_replace_state(self):
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder) / ".method"
            source = Path(folder) / "kit"
            dest.mkdir()
            source.mkdir()
            data = json.dumps({"method_version": kit.VERSION, "name": "NixFlash", "template": False})
            (dest / "project.json").write_text(data, encoding="utf-8")
            for name in kit.DIRECTORIES:
                (source / name).mkdir()
            for name in kit.FILES:
                (source / name).write_bytes(b"dummy")
            with self.assertRaisesRegex(ValueError, "différent"):
                kit.install(source, dest)
            self.assertEqual([p.name for p in dest.iterdir()], ["project.json"])
            self.assertEqual((dest / "project.json").read_text(encoding="utf-8"), data)
