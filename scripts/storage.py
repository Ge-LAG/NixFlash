"""Local custody, verified replicas and explicit delayed snapshot removal.

All entry points run under the same operations_lock as Rust builds and cache
mutations. Never infer authority from a filesystem path or a missing file.
"""
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import time

import cache
import vault


GRACE = 7 * 86400
HEX = re.compile(r"[0-9a-f]{64}")


def require(ok, code="storage_incomplete"):
    if not ok:
        raise cache.Refused(code)


def canonical(value):
    path = Path(value)
    require(path.is_absolute() and path.resolve(strict=True) == path and path.is_dir(),
            "storage_unavailable")
    return path


def fingerprint(record):
    return cache.digest(cache.encode(record))


def state_file(repo):
    require(HEX.fullmatch(repo.id))
    base = cache.private(Path.home() / ".local/share/nixflash/storage-v1")
    return base / (repo.id + ".json")


def read_state(repo, root):
    path = state_file(repo)
    if not os.path.lexists(path):
        return dict(version=1, repository=repo.id, root=str(root), authority=False, expected={},
                    replicas={}, queue={}, journal=[], transaction=None)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        st = os.fstat(stream.fileno())
        require(stat.S_ISREG(st.st_mode) and not st.st_mode & 0o077 and st.st_nlink == 1
                and st.st_uid == os.getuid() and st.st_size < 32 * 1024**2)
        state = json.load(stream)
    require(state["version"] == 1 and state["repository"] == repo.id)
    return state


def commit(repo, state, operation, item=None):
    state["journal"].append(dict(action=operation, at=int(time.time()), item=item))
    state["journal"] = state["journal"][-200:]
    path = state_file(repo)
    payload = cache.encode(state)
    require(len(payload) < 32 * 1024**2)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
        stage = Path(output.name)
        try:
            output.write(payload)
            output.flush()
            os.fsync(output.fileno())
            os.replace(stage, path)
            fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            stage.unlink(missing_ok=True)


def inventory(repo):
    # Restic may list pending or foreign snapshots that the app omits.
    # Treat a mismatch as a stop signal, never as garbage.
    marked = repo.inventory()
    rows = json.loads(repo.run("snapshots", "--json"))
    require(isinstance(rows, list) and len(rows) == len(marked))
    require({row["id"] for row in rows} == set(marked))
    require(all(HEX.fullmatch(key) for key in marked))
    return marked


def index(records):
    return {key: fingerprint(value) for key, value in records.items()}


def checked(repo, expected=None):
    records = inventory(repo)
    before = index(records)
    require(expected is None or before == expected)
    repo.run("check", "--read-data")
    for key in sorted(records):
        require(fingerprint(repo.verify(key)) == before[key])
    require(index(inventory(repo)) == before)
    return records


def evidence(state, records):
    now = int(time.time())
    state["observed"] = {
        key: dict(profile=value["entry"]["profile"], revision=value["entry"]["revision"],
                  lock=value["entry"]["lock_sha256"], checked=now)
        for key, value in records.items()
    }


def vault_request(req):
    # Only the initial creator can opt a local, single-writer repository in.
    # A missing state file after reinstall cannot grant destructive privileges.
    action = req["action"]
    if action not in ("init", "save", "import"):
        result = vault.handle(req)
        if action == "verify":
            root = canonical(req["repository"])
            repo = vault.Vault(root)
            state = read_state(repo, root)
            identifier = req["snapshot"]
            require(result["repository_id"] == repo.id and result["verified"] == identifier)
            marked = repo.inventory()
            require(identifier in marked)
            new = {}
            evidence(new, {identifier: marked[identifier]})
            state.setdefault("observed", {}).update(new["observed"])
            commit(repo, state, "verified", identifier)
        if action == "reindex":
            root = canonical(req["repository"])
            repo = vault.Vault(root)
            state = read_state(repo, root)
            marked = inventory(repo)
            require(result["repository_id"] == repo.id and result["reindexed"] == len(marked)
                    and {entry["id"] for entry in result["snapshots"]} == set(marked))
            # Reading an external repository can rebuild evidence. It can
            # never grant local write authority or erase a missing reference.
            if state["root"] == str(root) and (state["authority"] or state.get("created_here")):
                require(state["expected"].items() <= index(marked).items())
                require(not state["transaction"], "storage_pending")
                state["expected"] = index(marked)
            evidence(state, marked)
            commit(repo, state, "reindexed")
        return result
    if action != "init":
        root = canonical(req["repository"])
        repo = vault.Vault(root)
        state = read_state(repo, root)
        require(not state["transaction"], "storage_pending")
        before = index(inventory(repo))
        if state["authority"]:
            require(state["root"] == str(root) and state["expected"] == before)
    result = vault.handle(req)
    if action == "init":
        root = canonical(req["repository"])
        repo = vault.Vault(root)
        state = read_state(repo, root)
        require(result["repository_id"] == repo.id and not state_file(repo).exists() and not inventory(repo))
        state["created_here"] = True
        state["authority"] = req.get("local_authority") is True
    else:
        marked = inventory(repo)
        after = index(marked)
        require(result["repository_id"] == repo.id and after.keys() - before.keys() == {result["saved"]})
        for key in after.keys() - before.keys():
            new = {}
            evidence(new, {key: marked[key]})
            state.setdefault("observed", {}).update(new["observed"])
        require(before.items() <= after.items())
        state["expected"] = after
        for destination in state["replicas"].values():
            destination["state"] = "pending"
    commit(repo, state, action)
    return result


def selection(records, victim):
    require(victim in records, "storage_selection")
    retained = set()
    sizes = {}
    for key, snapshot in records.items():
        for path, obj in snapshot["objects"].items():
            identity = (path, obj["hash"])
            require(identity not in sizes or sizes[identity] == obj["bytes"])
            sizes[identity] = obj["bytes"]
            if key != victim:
                retained.add(identity)
    candidates = []
    objects = records[victim]["objects"]
    for path, obj in sorted(objects.items()):
        if (path, obj["hash"]) not in retained:
            candidates.append(dict(path=path, nar_bytes=obj["bytes"], compressed=obj["compressed"]))
    snapshot = records[victim]
    source = snapshot.get("sources") or {}
    entry = snapshot.get("entry", {})
    unique_sources = bool(source) and not any(
        key != victim and other.get("project") == snapshot.get("project")
        and other.get("entry", {}).get("revision") == entry.get("revision")
        and other.get("sources") == source for key, other in records.items())
    return dict(snapshot=victim, objects=candidates, remaining=len(records) - 1,
                project=snapshot.get("project"), profile=entry.get("profile"),
                revision=entry.get("revision"), lock_sha256=entry.get("lock_sha256"),
                source_files=len(source), source_bytes=sum(v[0] for v in source.values()),
                last_source_copy=unique_sources,
                nar_bytes=sum(v["nar_bytes"] for v in candidates),
                compressed=sum(v["compressed"] for v in candidates),
                reclaimable=None)


def plan(repo, state, victim):
    require(not state["transaction"], "storage_pending")
    records = checked(repo, state["expected"])
    data = selection(records, victim)
    data["proof"] = fingerprint([repo.id, state["expected"], data, state["queue"].get(victim)])
    return data


def complete(repo, state):
    tx = state["transaction"]
    target, surviving = tx["target"], tx["remaining"]
    current = index(inventory(repo))
    # If still present, forgetting was not committed. Retract the intent,
    # leaving the quarantine and requiring another review and confirmation.
    if current == state["expected"]:
        state["transaction"] = None
        commit(repo, state, "forget_not_committed", target)
        return
    # A power loss can separate successful forget from writing the receipt.
    # This recovery branch also requires a fresh explicit confirmation, exact
    # local ownership, an intact pre-removal inventory and all surviving data.
    before = dict(state["expected"])
    require(before.pop(target, None) and before == surviving and current == surviving)
    checked(repo, surviving)
    # Restic traces all trees and blobs and locks its own repository. NixFlash
    # never removes packs or infers pack membership from logical NAR counts.
    repo.run("prune", "--dry-run", "--max-unused", "0")
    require(index(inventory(repo)) == surviving)
    repo.run("prune", "--max-unused", "0")
    checked(repo, surviving)
    state["expected"] = surviving
    state.get("observed", {}).pop(target, None)
    state["transaction"] = None
    state["queue"].pop(target, None)
    commit(repo, state, "purged", target)


def estimate_copy(source, destination):
    """Count only missing encoded NARs. No prediction of actual network traffic."""
    received = set(index(destination).values())
    missing = [item for item in source.values() if fingerprint(item) not in received]
    present = {obj["file_hash"] for item in destination.values() for obj in item["objects"].values()}
    payloads = {}
    for item in missing:
        for obj in item["objects"].values():
            key, size = obj["file_hash"], obj["compressed"]
            if key not in present:
                require(payloads.setdefault(key, size) == size)
    return dict(snapshots=len(missing), payloads=len(payloads), encoded_bytes=sum(payloads.values()))


def replica(repo, root, state, request):
    kind = request["action"]
    if kind == "add":
        folder = canonical(request["folder"])
        require(not root.is_relative_to(folder) and not folder.is_relative_to(root),
                "storage_conflict")
        child = folder / ("nixflash-" + repo.id[:16])
        require(not os.path.lexists(child), "storage_conflict")
        dest = repo.init_copy(child)
        require(dest.id != repo.id and dest.id not in state["replicas"])
        state["replicas"][dest.id] = dict(path=str(child), state="pending", verified_at=None,
                                          provider="directory", verified_remote=False, copies=[])
        commit(repo, state, "added", dest.id)
        return
    key = request["destination"]
    require(key in state["replicas"], "storage_selection")
    link = state["replicas"][key]
    if kind == "detach":
        require(request.get("confirm") == key)
        del state["replicas"][key]
        commit(repo, state, "detached", key)
        return
    if kind == "estimate":
        folder = canonical(link["path"])
        require(not folder.is_relative_to(root) and not root.is_relative_to(folder))
        dest = vault.Vault(folder)
        require(dest.id == key and dest.id != repo.id, "storage_conflict")
        source = checked(repo, state["expected"] if state["authority"] else None)
        destination = checked(dest)
        require(set(link["copies"]) <= set(index(destination).values()), "storage_conflict")
        require(index(inventory(repo)) == index(source) and index(inventory(dest)) == index(destination))
        return dict(destination=key, **estimate_copy(source, destination))
    link["state"] = "pending"
    commit(repo, state, "started_" + kind, key)
    try:
        folder = canonical(link["path"])
        require(not folder.is_relative_to(root) and not root.is_relative_to(folder))
        dest = vault.Vault(folder)
        require(dest.id == key and dest.id != repo.id, "storage_conflict")
        original = index(checked(repo, state["expected"] if state["authority"] else None))
        existing = set(index(checked(dest)).values())
        require(set(link["copies"]) <= existing, "storage_conflict")
        missing = [k for k, value in original.items() if value not in existing]
        if kind == "copy" and missing:
            for start in range(0, len(missing), 256):
                repo.copy_to(dest, missing[start:start + 256])
            link["state"] = "copied"
            commit(repo, state, "copied", key)
        received = set(index(checked(dest)).values())
        require(index(inventory(repo)) == original and existing <= received)
        require(set(original.values()) <= received)
        link.update(state="verified_local", verified_at=int(time.time()), copies=sorted(received))
        commit(repo, state, "verified_local", key)
    except Exception as error:
        code = str(error)
        link["state"] = {"storage_conflict": "conflict", "storage_unavailable": "unavailable"}.get(
            code, "incomplete")
        commit(repo, state, "interrupted_" + kind, key)
        raise


def preparing(repo):
    rows = json.loads(repo.run("snapshots", "--json"))
    return [row["id"] for row in rows if vault.PENDING in (row.get("tags") or [])
            and HEX.fullmatch(row["id"])]


def finish_backup(repo, state, target, confirm):
    # A tag change gives Restic a new snapshot ID. Only a single, complete
    # candidate with a distinct nonce may be promoted. No data is forgotten.
    require(not state["transaction"] and confirm == target and preparing(repo) == [target])
    require(index(repo.inventory()) == state["expected"])
    require(len(repo.snapshots()) == len(state["expected"]) + 1)
    repo.run("check", "--read-data")
    meta = repo.verify(target)
    nonce = meta["nonce"]
    rows = [r for r in repo.snapshots() if nonce in (r.get("tags") or [])]
    require(len(rows) == 1 and rows[0]["id"] == target
            and set(rows[0]["tags"]) == {vault.PENDING, nonce})
    require(index(repo.inventory()) == state["expected"] and preparing(repo) == [target])
    repo.run("tag", "--remove", vault.PENDING, "--add", vault.READY, target)
    records = checked(repo)
    updated = index(records)
    require(state["expected"].items() <= updated.items())
    added = set(updated) - set(state["expected"])
    require(len(added) == 1 and records[next(iter(added))] == meta)
    state["expected"] = updated
    evidence(state, records)
    for link in state["replicas"].values():
        link["state"] = "pending"
    commit(repo, state, "finished_backup", next(iter(added)))


def handle(req):
    root = canonical(req["repository"])
    repo = vault.Vault(root)
    state = read_state(repo, root)
    action = req["action"]
    local = state["authority"] is True and state["root"] == str(root)
    creator = local or (state.get("created_here") is True and state["root"] == str(root))
    preview = None
    now = int(time.time())
    estimate = None
    if action in ("add", "copy", "verify", "detach", "estimate"):
        require(not state["transaction"], "storage_pending")
        estimate = replica(repo, root, state, req)
    elif action != "list":
        require(local or (creator and action == "finish_backup"), "storage_readonly")
        target = req.get("snapshot", "")
        if action == "finish_backup":
            finish_backup(repo, state, target, req.get("confirm"))
        elif action == "resume":
            tx = state["transaction"]
            require(tx and req.get("confirm") == tx["target"], "storage_selection")
            complete(repo, state)
        elif action == "undo":
            require(target in state["queue"] and not state["transaction"])
            del state["queue"][target]
            commit(repo, state, "restored_selection", target)
        else:
            require(action in ("plan", "queue", "purge"))
            preview = plan(repo, state, target)
            if action != "plan":
                require(req.get("proof") == preview["proof"] and req.get("confirm") == target,
                        "storage_selection")
                if action == "queue":
                    require(target not in state["queue"])
                    state["queue"][target] = now + GRACE
                    commit(repo, state, "quarantined", target)
                else:
                    require(target in state["queue"] and state["queue"][target] <= now,
                            "storage_grace")
                    remaining = dict(state["expected"])
                    del remaining[target]
                    state["transaction"] = dict(target=target, remaining=remaining)
                    commit(repo, state, "forget_intent", target)
                    require(index(inventory(repo)) == state["expected"])
                    repo.run("forget", target)
                    state["transaction"]["forgotten"] = True
                    commit(repo, state, "forgotten", target)
                    complete(repo, state)
                preview = None
    links = []
    for key, entry in state["replicas"].items():
        status = entry["state"] if Path(entry["path"]).is_dir() else "unavailable"
        if status == "verified_local" and (action not in ("copy", "verify") or req.get("destination") != key):
            status = "review"
        links.append(dict(id=key, path=entry["path"], state=status, verified_at=entry["verified_at"],
                          verified_remote=False))
    pending = state["transaction"]
    return dict(repository_id=repo.id, authority=local, can_finish=creator, replicas=links, queue=state["queue"], estimate=estimate,
                pending=pending["target"] if pending else None, plan=preview,
                journal=state["journal"][-20:], preparing=preparing(repo),
                snapshots=sorted(state["expected"] if local else repo.inventory()))
