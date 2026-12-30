"""Run from the private embedded distribution. Consume one bounded request."""
import json
import os
from pathlib import Path
import re
import sys


def main():
    if not sys.flags.isolated or os.geteuid() == 0:
        return 2
    os.umask(0o077)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import cache
    import images
    import storage
    try:
        raw = sys.stdin.buffer.read(131073)
        if len(raw) > 131072:
            raise ValueError()
        request = json.loads(raw)
        action = {"storage": storage.handle, "images": images.handle,
                  "vault": storage.vault_request}[request["area"]]
        with cache.operations_lock():
            result = action(request)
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
        elif not isinstance(code, str) or not re.fullmatch(r"(?:vault|image|storage)_[a-z_]{1,28}", code):
            code = "lifecycle_failed"
        print(json.dumps({"error": code}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
