"""Git and Gitleaks integration on isolated, disposable repositories."""

import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CHECK = ["bash", "scripts/check-secrets.sh"]


class PublicationGuard(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="nixflash publication ")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = dict(PATH=os.environ["PATH"], HOME=tmp.name, GIT_CONFIG_NOSYSTEM="1",
                        GIT_CONFIG_GLOBAL=os.devnull, LC_ALL="C")
        self.git("init", "--template=", "-q", "-b", "main")
        self.git("config", "user.name", "Synthetic")
        self.git("config", "user.email", "test@example.invalid")
        for name in (".gitignore", ".gitleaks.toml", "scripts/check-secrets.sh"):
            dest = self.root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
        self.git("add", ".")
        self.git("commit", "-qm", "clean fixture")

    def git(self, *args, data=None):
        return subprocess.run(["git", *args], cwd=self.root, env=self.env, input=data,
                              capture_output=True, check=True).stdout

    def scan(self, mode, expected, sensitive=""):
        result = subprocess.run([*CHECK, mode], cwd=self.root, env=self.env,
                                capture_output=True, text=True, timeout=30)
        if sensitive and (sensitive in result.stdout or sensitive in result.stderr):
            self.fail("Scanner exposed a synthetic value")
        self.assertEqual(result.returncode, expected)
        return result.stderr

    def test_private_paths_and_public_sources(self):
        private = {
            "demo.iso", "usb/live.iso.zst", "image.img.zst", "data/cache.nfc", "archive.nfi",
            "image.rpi-imager-manifest", "nixflash-report-sample.json",
            "work/desk-front-012345abcdef.json", "copy-a34_y901/moved.json",
            "restored-12345678/image.json", "gc-office/system",
            "one/nixflash-0123456789abcdef-sources/configuration.nix",
            "two/nixflash-fedcba9876543210/config", ".nixflash-import-123456/flake.nix",
            "work/.config/nixflash/cache.agekey", "cache.agekey.bak", "signing.key", "key-id",
            "work/.local/share/nixflash/future/index.json", "gitleaks-report.json",
        }
        for directory in ("cache", "jobs", "images", "storage", "usb", "activity", "vault-work"):
            private.add(f"backup folder/{directory}-v1/state.json")
        public = {
            "package.json", "package-lock.json", "tsconfig.json", "flake.lock", "Cargo.lock",
            ".nixflash-project-id", "src-tauri/tauri.conf.json", "src-tauri/capabilities/session.json",
            ".method/map.json", ".method/project.json", ".method/gates.json", ".gitleaks.toml",
            "ui/fixtures/demo-project.json", "profiles/reference/nixflash.toml",
            "docs/example.json", "tests/copy-helper/example.json", "src/station-012345.json",
        }
        names = "\0".join(sorted(private | public)) + "\0"
        ignored = self.git("check-ignore", "--no-index", "--stdin", "-z", data=names.encode())
        self.assertEqual(set(ignored.decode().rstrip("\0").split("\0")), private)

    def test_forced_add_is_rejected(self):
        (self.root / "archive.nfi").write_bytes(b"synthetic")
        self.git("add", "-f", "archive.nfi")
        self.assertIn("tracked file", self.scan("--staged", 1, "archive.nfi"))

    def test_staged_deletion_does_not_hide_committed_material(self):
        self.scan("--history", 0)
        value = secrets.token_hex(32)
        file = self.root / "notes.txt"
        file.write_text("# nixflash-auth-v1 " + value + "\n")
        self.scan("--staged", 0)
        self.git("add", "notes.txt")
        self.assertIn("Possible secret", self.scan("--staged", 1, value))
        self.git("commit", "-qm", "temporary test input")
        self.git("rm", "-q", "notes.txt")
        self.git("commit", "-qm", "remove test input")
        self.scan("--staged", 0)
        self.assertIn("Possible secret", self.scan("--history", 1, value))

    def test_builtin_and_project_rules_are_active(self):
        name = "nixflash-" + secrets.token_hex(12) + ":"
        # Generated markers only. No real key is created.
        public = name + "P" * 43 + "="
        file = self.root / "notes.txt"
        file.write_text(public + "\n")
        self.git("add", "notes.txt")
        self.scan("--staged", 0)
        for value in (name + secrets.token_hex(42) + "==",
                      "AGE-SECRET-KEY-1" + "Q9VZ4X5LGC" * 5 + "Y4A7KCLN"):
            file.write_text(value + "\n")
            self.git("add", "notes.txt")
            self.assertIn("Possible secret", self.scan("--staged", 1, value))


if __name__ == "__main__":
    unittest.main()
