"""Launcher contracts exercised without Nix, Wayland or real media."""
import configparser
import json
import os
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
        self.assertEqual(desktop["StartupWMClass"], app_id[0].upper() + app_id[1:])
        self.assertEqual(desktop["Exec"], "nixflash")
        self.assertEqual(desktop["TryExec"], desktop["Exec"])
        self.assertFalse(desktop.getboolean("Terminal"))
        self.assertTrue(desktop["Comment[fr]"])
        self.assertEqual(ET.parse(ROOT / "public/nixflash.svg").getroot().get("viewBox"),
                         "0 0 128 128")

    @unittest.skipIf(hasattr(os, "geteuid") and os.geteuid() == 0, "Trials require an unprivileged user")
    def test_isolated_trial_keeps_session_and_respects_existing_entries(self):
        shell = shutil.which("bash")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "session with spaces"
            binaries = root / "bin"
            binaries.mkdir(parents=True)
            data = root / "custom-data"
            app_id = "org.nixflash.desktop"
            entry = data / "applications" / (app_id + ".desktop")
            launcher = binaries / "nixflash-trial"
            launcher.write_text((PACKAGE / "trial.sh").read_text()
                                .replace("@shell@", shell).replace("@coreutils@", str(binaries))
                                .replace("@appId@", app_id).replace("@out@", str(root)))
            launcher.chmod(0o700)
            app = binaries / "nixflash"
            app.write_text(f"#!{shell}\n" + r"""
set -eu
[[ "$PWD" == "$HOME" && "$HOME" != "$OLD_HOME" ]]
[[ "$XDG_DATA_HOME" == "$HOME/.local/share" && "$XDG_STATE_HOME" == "$HOME/.local/state" ]]
[[ "$XDG_CACHE_HOME" == "$HOME/.cache" && "$XDG_CONFIG_HOME" == "$HOME/.config" ]]
[[ "$XDG_RUNTIME_DIR" == "$OLD_HOME/session" && "$WAYLAND_DISPLAY" == wayland-test ]]
[[ ! -e "$ENTRY" ]] || cat "$ENTRY"
exit "$RESULT"
""")
            app.chmod(0o700)

            def run(*args, expected=0):
                env = dict(PATH=os.environ["PATH"],
                           HOME=str(root), OLD_HOME=str(root), ENTRY=str(entry),
                           XDG_RUNTIME_DIR=str(root / "session"), XDG_DATA_HOME=str(data),
                           WAYLAND_DISPLAY="wayland-test", RESULT=str(expected))
                result = subprocess.run([str(launcher), *args], env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                return result.stdout

            self.assertNotIn("Desktop Entry", run())
            self.assertFalse(entry.parent.exists())
            for code in (0, 9):
                text = run("--plasma-icon", expected=code)
                self.assertIn("NoDisplay=true", text)
                self.assertIn(f"Exec={launcher}\n", text)
                self.assertIn(f"Icon={root}/share/icons/hicolor/256x256/apps/{app_id}.png", text)
                self.assertFalse(entry.is_symlink() or entry.exists())
            entry.write_text("existing launcher")
            self.assertNotIn("Desktop Entry", run("--plasma-icon"))
            self.assertEqual(entry.read_text(), "existing launcher")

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
