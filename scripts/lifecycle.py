"""Run from the private embedded distribution. Consume one bounded request."""
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import time


# Record action names from this allowlist only. Never log inputs, project
# paths, object identities, private keys or subprocess diagnostics.
ACTIONS = {
    "usb": {"write"},
    "images": {"register", "verify", "update", "copy", "compress", "decompress", "backup",
               "restore", "restore_key", "policy", "policy_reset", "apply", "archive_preview", "archive_retire"},
    "storage": {"add", "copy", "verify", "detach", "queue", "undo", "purge", "resume",
                "finish_backup", "plan", "estimate"},
    "vault": {"init", "save", "import", "verify", "restore", "restore_admin", "export",
              "sources", "recover_key", "reindex"},
}


def history(path):
    import images
    records = images.read_json(path, {"operations": []})["operations"]
    if not isinstance(records, list) or len(records) > 100:
        raise ValueError()
    clean = []
    for row in records:
        if (row["action"] not in ACTIONS[row["area"]] or not re.fullmatch("[0-9a-f]{32}", row["id"])
                or row["state"] not in {"running", "interrupted", "failed", "succeeded"}
                or type(row["started"]) is not int
                or (row["finished"] is not None and type(row["finished"]) is not int)):
            raise ValueError()
        clean.append({k: row[k] for k in ("area", "action", "id", "state", "started", "finished")})
    return clean


def tracked(request, invoke):
    import cache
    import images
    reading = request["area"] == "activity"
    if reading and request["action"] != "list":
        raise ValueError()
    if not reading and request["action"] not in ACTIONS[request["area"]]:
        return invoke(request)
    base = cache.private(Path.home() / ".local/share/nixflash/activity-v1")
    path = base / "recent.json"
    fd = os.open(base / "worker.lock", os.O_CREAT | os.O_NOFOLLOW | os.O_RDWR | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "r+") as lock:
        st = os.fstat(lock.fileno())
        if (not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid()
                or st.st_nlink != 1 or st.st_mode & 0o077):
            raise ValueError()
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if reading:
                return dict(operations=history(path))
            raise
        records = history(path)
        # No worker holds this lease. The owner of a running row has exited.
        changed = False
        for row in records:
            if row["state"] == "running":
                row["state"] = "interrupted"
                changed = True
        if reading:
            if changed:
                images.write_json(path, dict(operations=records))
            return dict(operations=records)
        current = dict(id=secrets.token_hex(16), area=request["area"], action=request["action"],
                       started=int(time.time()), finished=None, state="running")
        records = [current, *records[:99]]
        images.write_json(path, dict(operations=records))
        try:
            result = invoke(request)
        except Exception:
            current.update(state="failed", finished=int(time.time()))
            images.write_json(path, dict(operations=records))
            raise
        succeeded = True
        if request["area"] == "images" and request["action"] == "verify":
            succeeded = any(row["id"] == request["id"] and row["verification"] == "valid"
                            for row in result["images"])
        current.update(state="succeeded" if succeeded else "failed", finished=int(time.time()))
        images.write_json(path, dict(operations=records))
        return result


def main():
    if not sys.flags.isolated or os.geteuid() == 0:
        return 2
    os.umask(0o077)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import cache
    import images
    import storage
    import usb
    try:
        raw = sys.stdin.buffer.read(131073)
        if len(raw) > 131072:
            raise ValueError()
        request = json.loads(raw)
        if request["area"] == "activity":
            result = tracked(request, None)
        elif request["area"] == "usb" and request["action"] == "progress":
            # Never wait on the writer's operation lease when reading progress.
            result = usb.handle(request)
        else:
            action = {"usb": usb.handle, "storage": storage.handle, "images": images.handle,
                      "vault": storage.vault_request}[request["area"]]
            with cache.operations_lock():
                result = tracked(request, action)
        print(json.dumps(result, ensure_ascii=True, allow_nan=False))
        return 0
    except cache.SignatureRefused:
        print(json.dumps({"error": "vault_signature"}))
        return 1
    except Exception as exc:
        # Never pass free-form diagnostics, paths, command arguments or subprocess
        # output to either client. UI translates this narrow set of codes.
        code = getattr(exc, "code", str(exc)) if isinstance(exc, cache.Refused) else ""
        if isinstance(exc, OSError) and exc.errno == 28:
            code = "no_space"
        elif not isinstance(code, str) or not re.fullmatch(r"(?:vault|image|storage|usb)_[a-z_]{1,28}", code):
            code = "lifecycle_failed"
        print(json.dumps({"error": code}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
