"""Offline checks for the project documentation."""
from pathlib import Path
import re
import unittest
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
PAGES = ("README.md", "CONTRIBUTING.md", "ROADMAP.md",
         "docs/ARCHITECTURE.md", "docs/VALIDATION.md")


class Documentation(unittest.TestCase):
    def test_links(self):
        for name in PAGES:
            path = ROOT / name
            content = path.read_text(encoding="utf-8")
            self.assertTrue(content.startswith("# "), name)
            self.assertEqual(content.count("```") % 2, 0, name)
            for url in re.findall(r"\]\(([^)]+)\)", content):
                if url.startswith(("https://", "mailto:", "#")):
                    continue
                target = (path.parent / unquote(url.split("#")[0])).resolve()
                self.assertTrue(target.is_relative_to(ROOT) and target.is_file(), (name, url))

    def test_cases(self):
        content = (ROOT / "docs/VALIDATION.md").read_text(encoding="utf-8")
        cases = re.findall(r"^\| (V\d+) \| ([^|]+) \| ([^|]+) \|$", content, re.M)
        ids = [row[0] for row in cases]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue({f"V{i:02}" for i in range(1, 17)} <= set(ids))
        for number, action, result in cases:
            self.assertTrue(action.strip() and result.strip(), number)
