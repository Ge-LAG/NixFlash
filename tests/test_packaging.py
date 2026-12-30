"""Launcher contracts exercised without Nix, Wayland or real media."""
import configparser
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "packaging"


class DesktopPackaging(unittest.TestCase):
    def test_identity_matches_tauri_and_icon(self):
        config = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text())
        self.assertTrue(config["app"]["enableGTKAppId"])
        app_id = config["identifier"]
        entry = configparser.ConfigParser(interpolation=None)
        entry.read(PACKAGE / f"{app_id}.desktop", encoding="utf-8")
        desktop = entry["Desktop Entry"]
        self.assertEqual(desktop["Icon"], app_id)
        self.assertEqual(desktop["StartupWMClass"], config["productName"])
        self.assertEqual(desktop["Exec"], "nixflash")
        self.assertEqual(desktop["TryExec"], desktop["Exec"])
        self.assertFalse(desktop.getboolean("Terminal"))
        self.assertTrue(desktop["Comment[fr]"])
        self.assertEqual(ET.parse(ROOT / "public/nixflash.svg").getroot().get("viewBox"),
                         "0 0 128 128")

    def test_no_runtime_toolchain_and_no_argument_interpretation(self):
        shell = shutil.which("bash")
        self.assertTrue(shell)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "dossier séparé"
            binaries = root / "bin"
            binaries.mkdir(parents=True)
            for name in ("nixflash-desktop", "nixflash-cli", "python3"):
                tool = binaries / name
                tool.write_text(f"#!{shell}\nprintf '%s\\0' \"$0\" \"$@\"\numask\n")
                tool.chmod(0o700)
            launcher = binaries / "nixflash"
            template = (PACKAGE / "launcher.sh").read_text()
            launcher.write_text(template.replace("@shell@", shell)
                                .replace("@out@", str(root))
                                .replace("@tools@", str(binaries))
                                .replace("@python@", str(binaries / "python3")))
            launcher.chmod(0o700)

            def run(args):
                output = subprocess.check_output(
                    [str(launcher), *args], env={"PATH": "/missing"}, cwd=tmp
                ).decode().split("\0")
                self.assertEqual(int(output[-1], 8), 0o077)
                return [Path(output[0]).name, *output[1:-1]]

            path = "Image été * $(exit 1) ' --option"
            self.assertEqual(run([]), ["nixflash-desktop"])
            self.assertEqual(run(["pi", path, "--inspect"]),
                             ["nixflash-cli", "pi", path, "--inspect"])
            self.assertEqual(run(["cache", "list", "--project", path]),
                             ["python3", "-IB", str(root / "libexec/nixflash/cache.py"),
                              "list", "--project", path])


if __name__ == "__main__":
    unittest.main()
