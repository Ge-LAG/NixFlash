"""Independent CLI processes, synthetic files and an intentionally invalid flake.

Build nixflash-cli first. Set NIXFLASH_TEST_CLI to that executable. Nothing here
discovers a real job, invokes Nix, signals a recorded PID or opens a device.
"""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import subprocess as sp
import sys
import tempfile
import time
import unittest


CLI = os.environ.get("NIXFLASH_TEST_CLI")
PROFILE = """schema_version = 1
[[profiles]]
id = "test"
name = "Synthetic SD"
description = "Non-bootable test bytes"
architecture = "aarch64"
kind = "sd_card"
encoding = "raw"
target_attribute = "packages.aarch64-linux.sd"
"""

# Each invocation has a private control directory, separate from the clone and
# the builder's frozen source. A bounded rendezvous replaces timing guesses.
FAKE = r'''
import json
import os
from pathlib import Path
import sys
import time

if sys.argv[1:] == ["--version"]:
    print("nix (test fixture) 1")
    sys.exit(0)
if "build" not in sys.argv or sys.argv[-1] != "path:.#packages.aarch64-linux.sd":
    sys.exit(3)
control = Path(__file__).parent
owner = os.getppid()
print('@nix {"action":"start","id":9,"type":104}', file=sys.stderr)
print('@nix {"action":"result","id":9,"type":105,"fields":[2,7,1,0]}',
      file=sys.stderr, flush=True)
with (control / "owner").open("x") as file:
    file.write(str(owner))
deadline = time.monotonic() + 45
while not (control / "finish").exists():
    if os.getppid() != owner:
        (control / "orphan-exited").touch()
        sys.exit(0)
    if time.monotonic() > deadline:
        sys.exit(4)
    time.sleep(.05)
error = (control / "finish").read_text()
if error:
    print("PRIVATE-FIXTURE-DIAGNOSTIC", error, file=sys.stderr)
    sys.exit(5)
image = control / "test.img"
with image.open("xb") as file:
    file.write(b"NixFlash synthetic bytes\n" * 4096)
print(json.dumps([{"outputs": {"out": str(image)}}]))
'''


@unittest.skipUnless(CLI and sys.platform == "linux", "Requires built NIXFLASH_TEST_CLI on Linux")
class SharedJobs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="nixflash-process-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.cli = Path(CLI).resolve(strict=True)
        self.home = self.root / "home"
        self.home.mkdir(mode=0o700)
        self.env = {
            "HOME": str(self.home), "TMPDIR": str(self.root), "LC_ALL": "C.UTF-8",
            "PATH": "/usr/bin:/bin:/run/current-system/sw/bin",
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_ALLOW_PROTOCOL": "file", "GIT_TERMINAL_PROMPT": "0",
        }
        original = self.root / "source"
        original.mkdir()
        (original / "flake.nix").write_text("intentionally invalid {")
        (original / "flake.lock").write_text("{}")
        (original / "nixflash.toml").write_text(PROFILE)
        self.repo = self.root / "projet témoin"
        for args in (["init", "-q"], ["add", "."],
                     ["-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                      "commit", "-qm", "synthetic fixture"],
                     ["clone", "-q", "--no-hardlinks", ".", self.repo]):
            sp.run(["git", *args], cwd=original, env=self.env, check=True, timeout=10)
        self.snapshot = self.read("inspect", self.repo)
        self.assertFalse(self.snapshot["dirty"])
        self.assertEqual(self.read("jobs"), [])

    def invoke(self, *args, success=True):
        result = sp.run([self.cli, *args], env=self.env, cwd=self.root, timeout=10,
                        stdin=sp.DEVNULL, capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result

    def read(self, *args):
        return json.loads(self.invoke(*args).stdout)

    def prepare(self, name):
        control = self.root / name
        control.mkdir()
        builder = control / "fake nix"
        builder.write_text(f"#!{sys.executable} -I\n" + FAKE)
        builder.chmod(0o700)
        output = control / "export"
        output.mkdir()
        args = ["export", self.repo, "test", self.snapshot["revision"],
                self.snapshot["lock_sha256"], output, "--accept", "--nix-program", builder,
                "--no-progress"]
        return control, args

    def running(self, child, control):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if child.poll() is not None:
                self.fail(f"Fixture exited before rendezvous: {child.communicate()}")
            for job in self.read("jobs"):
                if job["state"] != "running":
                    continue
                status = job["status"] or {}
                if status.get("activity", {}).get("expected") != 7:
                    continue
                owner = control / "owner"
                if not owner.exists() or owner.read_text() != str(child.pid):
                    continue
                self.assertEqual(status["phase"], "building")
                self.assertEqual(status["activity"]["built"], 2)
                self.assertEqual(job["path"], str(self.repo))
                self.assertRegex(job["id"], r"^[0-9a-f]{32}$")
                return job["id"]
            time.sleep(.1)
        self.fail("No shared live snapshot from the synthetic worker")

    @contextmanager
    def worker(self, name):
        control, args = self.prepare(name)
        child = sp.Popen([self.cli, *args], env=self.env, cwd=self.root, stdin=sp.DEVNULL,
                         stdout=sp.PIPE, stderr=sp.PIPE, text=True)
        try:
            yield child, control, self.running(child, control), args
        finally:
            # Only the test's own Popen handle is eligible for cleanup.
            if child.poll() is None:
                child.kill()
            child.communicate(timeout=10)

    def test_lifecycle_embedded_dispatch_with_empty_catalogue(self):
        result = sp.run([self.cli, "lifecycle", "images", "projects"], input=b"{}",
                        cwd=self.home, env=self.env, stdout=sp.PIPE, check=True, timeout=20)
        self.assertEqual(json.loads(result.stdout), {"projects": []})

    def test_lifecycle_log_redacts_inputs_and_reconciles_after_crash(self):
        def lifecycle(area, action, payload, check=True):
            return sp.run([self.cli, "lifecycle", area, action], input=json.dumps(payload),
                          cwd=self.home, env=self.env, stdout=sp.PIPE, stderr=sp.PIPE,
                          text=True, check=check, timeout=20)

        bad = lifecycle("images", "verify", {"id": "PRIVATE-INPUT"}, check=False)
        self.assertNotEqual(bad.returncode, 0)
        data = lifecycle("activity", "list", {}).stdout
        self.assertNotIn("PRIVATE-INPUT", data)
        self.assertNotIn(str(self.home), data)
        row, = json.loads(data)["operations"]
        self.assertEqual(row["state"], "failed")
        path = self.home / ".local/share/nixflash/activity-v1/recent.json"
        row.update(state="running", finished=None)
        path.write_text(json.dumps({"operations": [row]}))
        after, = json.loads(lifecycle("activity", "list", {}).stdout)["operations"]
        self.assertEqual(after["state"], "interrupted")
        self.assertEqual(row["id"], after["id"])

    def test_follow_duplicate_cancel_and_verify_in_fresh_processes(self):
        with self.worker("slow") as (child, control, first, args):
            self.assertEqual(self.read("jobs", first)["state"], "running")
            self.assertIn("nixflash jobs", self.invoke(*args, success=False).stderr)
            self.assertEqual([job["id"] for job in self.read("jobs")], [first])
            self.invoke("cancel", "0" * 32, success=False)
            self.assertIsNone(child.poll())
            self.assertEqual(self.read("cancel", first), {"requested": first})
            self.assertNotEqual(child.wait(timeout=10), 0)
            self.assertEqual(self.read("jobs", first)["state"], "cancelled")
            self.assertFalse(list((control / "export").iterdir()))
            self.invoke("cancel", first, success=False)

        control, args = self.prepare("success")
        (control / "finish").touch()
        result = self.read(*args)
        image = Path(result["image_path"])
        manifest = self.read("verify", image, result["manifest_path"])
        self.assertEqual(image.parent, control / "export")
        self.assertEqual(manifest["sha256"], hashlib.sha256(image.read_bytes()).hexdigest())
        jobs = self.read("jobs")
        self.assertEqual(len(jobs), 2)
        completed, = [job for job in jobs if job["id"] != first]
        self.assertEqual(completed["state"], "succeeded")
        phases = [e["phase"] for e in completed["events"]]
        self.assertIn("imaging", phases)
        self.assertLess(phases.index("exporting"), phases.index("verifying"))
        self.assertEqual(completed["manifest"], manifest)
        self.assertEqual(completed["location"]["image_path"], str(image))
        self.invoke("cancel", completed["id"], success=False)
        self.assertEqual(self.read("jobs", first)["state"], "cancelled")

    def test_worker_loss_reconciles_then_allows_a_new_job(self):
        with self.worker("loss") as (child, control, lost, _):
            child.kill()
            child.wait(timeout=10)
            recovered = self.read("jobs", lost)
            self.assertEqual(recovered["state"], "interrupted")
            self.assertEqual(recovered["events"][-1]["phase"], "interrupted")
            self.invoke("cancel", lost, success=False)
            deadline = time.monotonic() + 5
            while not (control / "orphan-exited").exists() and time.monotonic() < deadline:
                time.sleep(.05)
            self.assertTrue((control / "orphan-exited").exists())
            self.assertFalse(list((control / "export").iterdir()))
        retry, args = self.prepare("retry")
        (retry / "finish").touch()
        self.read(*args)
        self.assertCountEqual([j["state"] for j in self.read("jobs")],
                              ["interrupted", "succeeded"])

    def test_source_change_after_approval_blocks_export(self):
        with self.worker("change") as (child, control, job_id, _):
            (self.repo / "flake.lock").write_text('{"changed":true}')
            (control / "finish").touch()
            self.assertNotEqual(child.wait(timeout=10), 0)
            self.assertEqual(self.read("jobs", job_id)["state"], "failed")
            self.assertFalse(list((control / "export").iterdir()))

    def test_reported_network_and_space_failures_keep_raw_logs_private(self):
        for name, message in (("disk", "No space left on device"), ("offline", "unable to download")):
            control, args = self.prepare(name)
            (control / "finish").write_text(message)
            failed = self.invoke(*args, success=False)
            self.assertNotIn("PRIVATE-FIXTURE-DIAGNOSTIC", failed.stdout + failed.stderr)
            self.assertFalse(list((control / "export").iterdir()))
        jobs = self.read("jobs")
        self.assertEqual([j["state"] for j in jobs], ["failed", "failed"])
        self.assertNotIn("PRIVATE-FIXTURE-DIAGNOSTIC", json.dumps(jobs))


if __name__ == "__main__":
    if not CLI:
        raise SystemExit("Set NIXFLASH_TEST_CLI to the built nixflash CLI executable")
    unittest.main()
