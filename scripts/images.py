"""Private image inventory. No path supplied by a caller is ever an unlink target."""
import base64
import contextlib
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess as sp
import tempfile
import time

import cache


MAGIC = b"NIXFLASH-IMAGE-1\n"
BLOCK = 1024 * 1024
KINDS = ("raw", "compressed", "cache", "archive", "snapshot")
DEFAULT = {k: {"mode": "all", "count": 1} for k in KINDS} | {"alert_bytes": 0}
OPS = ("remove_raw", "remove_compressed", "remove_folder", "transfer", "release_export")


def require(ok, message="image_invalid"):
    cache.require(ok, message)


def folder(path):
    require(path.is_absolute() and path.resolve(strict=True) == path
            and path.is_dir() and not any(path.is_relative_to(base) for base in (
                "/nix/store", "/dev", "/sys", "/proc", Path.home() / ".config/nixflash",
                Path.home() / ".local/share/nixflash/cache-v1")))
    return path


def writable(path):
    st = folder(path).stat()
    require(st.st_uid == os.getuid() and not st.st_mode & 0o022, "image_protected")
    return path


def stamp(st):
    return [str(n) for n in (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)]


@contextlib.contextmanager
def opened(file):
    folder(file.parent)
    with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        st = os.fstat(stream.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1
                and Path(f"/proc/self/fd/{stream.fileno()}").resolve() == file)
        yield stream
        require(stamp(st) == stamp(os.fstat(stream.fileno())) == stamp(file.lstat()), "image_changed")


def info(path):
    if path:
        try:
            with opened(Path(path)) as stream:
                return stamp(os.fstat(stream.fileno()))
        except (OSError, RuntimeError, cache.Refused):
            pass
    return None


def small(path, limit=1024 * 1024):
    with opened(path) as source:
        data = source.read(limit + 1)
        require(len(data) <= limit)
        return data


def write_json(path, data):
    if os.path.lexists(path):
        require(info(path))
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(cache.encode(data))
            tmp.flush()
            os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def read_json(path, fallback):
    if not os.path.lexists(path):
        return fallback
    raw = json.loads(small(path, 64 * BLOCK))
    require(isinstance(raw, dict))
    return raw


def space(path, count):
    require(shutil.disk_usage(path).free > count + 64 * BLOCK, "image_space")


@contextlib.contextmanager
def new_file(path):
    writable(path.parent)
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        raise cache.Refused("image_exists") from None
    with os.fdopen(fd, "w+b", buffering=0) as output:
        try:
            require(Path(f"/proc/self/fd/{fd}").resolve() == path)
            yield output
            output.flush()
            os.fsync(fd)
            require(os.path.samestat(path.lstat(), os.fstat(fd)), "image_changed")
        except BaseException:
            # Only roll back a file created exclusively by this call.
            if os.path.samestat(path.lstat(), os.fstat(fd)):
                path.unlink()
            raise


def transfer_bytes(source, target=None, limit=None, checksum=None):
    checksum = checksum or hashlib.sha256()
    size = 0
    while chunk := source.read(BLOCK):
        size += len(chunk)
        require(limit is None or size <= limit, "image_changed")
        checksum.update(chunk)
        if target is not None:
            target.write(chunk)
    require(limit is None or size == limit, "image_changed")
    return checksum.hexdigest()


def manifest(raw):
    m = json.loads(raw)
    require(m["format_version"] == 1 and m["builder"] in ("nix", "synthetic")
            and re.fullmatch(cache.HEX, m["sha256"]) and re.fullmatch(cache.HEX, m["lock_sha256"])
            and re.fullmatch(cache.REV, m["source_revision"])
            and re.fullmatch(r"[a-zA-Z0-9._-]{1,64}", m["profile_id"])
            and type(m["size_bytes"]) is int and 0 < m["size_bytes"] < 2 ** 53
            and m["architecture"] in ("aarch64", "x86_64")
            and m["profile_kind"] in ("sd_card", "installer")
            and m["encoding"] in ("raw", "zstd") and isinstance(m["target_attribute"], str))
    return m


def metadata(entry):
    return base64.b64decode(entry["sidecar"], validate=True)


def check(stream, entry, output=None):
    require(transfer_bytes(stream, output, entry["size_bytes"]) == entry["sha256"], "image_changed")


def readback(output, entry):
    output.flush()
    os.fsync(output.fileno())
    output.seek(0)
    check(output, entry)


def register(rows, file):
    if file.suffix == ".json":
        candidates = [file.with_suffix(s) for s in (".img", ".iso") if os.path.lexists(file.with_suffix(s))]
        require(len(candidates) == 1, "image_missing")
        file = candidates[0]
    require(file.suffix in (".img", ".iso"))
    sidecar = file.with_suffix(".json")
    raw = small(sidecar)
    m = manifest(raw)
    same = [r for r in rows if r["image"] == str(file)]
    if not same:
        same = [r for r in rows if metadata(r) == raw and not os.path.lexists(r["image"])]
    if same:
        require(len(same) == 1 and metadata(same[0]) == raw, "image_changed")
        row = same[0]
    else:
        row = dict(id=secrets.token_hex(16), profile=m["profile_id"], revision=m["source_revision"],
                   lock_sha256=m["lock_sha256"], label=file.stem[:120], size_bytes=m["size_bytes"],
                   sha256=m["sha256"], date=int(file.stat().st_mtime), favorite=False,
                   hardware=False, fallback=False, compressed=None, backups=[],
                   sidecar=base64.b64encode(raw).decode())
        rows.append(row)
    with opened(file) as src:
        check(src, row)
        observed = stamp(os.fstat(src.fileno()))
    row.update(image=str(file), manifest=str(sidecar), verified=int(time.time()),
               verification="valid", observed=observed)
    return row


def transform(args, source, output):
    result = sp.run([cache.tool(args[0]), *args[1:]], cwd="/", env=cache.environment(),
                    stdin=source, stdout=output, stderr=sp.DEVNULL, timeout=86400)
    require(result.returncode == 0, "image_backup")


def inflate(source, entry, target=None):
    # Bound decoded bytes even for malformed or malicious compressed files.
    with sp.Popen([cache.tool("zstd"), "-qdc", "--memory=256MB"], stdin=source, stdout=sp.PIPE,
                  stderr=sp.DEVNULL, env=cache.environment(), cwd="/") as proc:
        try:
            check(proc.stdout, entry, target)
            require(proc.wait(timeout=30) == 0, "image_backup")
        finally:
            if proc.poll() is None:
                proc.kill()


def compress(row):
    image = Path(row["image"])
    dst = image.with_name(image.name + ".zst")
    space(image.parent, row["size_bytes"] + row["size_bytes"] // 100)
    with opened(image) as src, new_file(dst) as out:
        transform(["zstd", "-qc", "-3"], src, out)
        out.seek(0)
        inflate(out, row)
    row.update(compressed=str(dst), compressed_stamp=info(dst))
    return str(dst)


def save_pair(image, row, writer):
    space(image.parent, row["size_bytes"])
    sidecar = image.with_suffix(".json")
    data = metadata(row)
    with new_file(image) as out:
        writer(out)
        readback(out, row)
        if os.path.lexists(sidecar):
            require(small(sidecar) == data, "image_changed")
        else:
            with new_file(sidecar) as dest:
                dest.write(data)


def existing_key(catalog):
    require(catalog.key_state() == "ready", "image_key")
    secret = catalog.keys()
    private = cache.private_bytes(catalog.key)
    require(hmac.compare_digest(cache.digest(private).encode(), cache.private_bytes(catalog.base / "key-id")),
            "image_key")
    recipient = cache.run("age-keygen", "-y", data=private).decode().strip()
    require(re.fullmatch(r"age1[a-z0-9]+", recipient), "image_key")
    return secret, recipient


def decode(cipher, catalog, secret, sink=None):
    cipher.seek(0)
    require(cipher.read(len(MAGIC)) == MAGIC, "image_backup")
    tag = cipher.read(32)
    actual = transfer_bytes(cipher, checksum=hmac.new(secret, MAGIC, "sha256"))
    require(hmac.compare_digest(actual, tag.hex()), "image_backup")
    cipher.seek(len(MAGIC) + 32)
    with tempfile.TemporaryFile(buffering=0, dir=catalog.base) as packed:
        transform(["age", "-d", "-i", catalog.key], cipher, packed)
        packed.seek(0)
        length = int.from_bytes(packed.read(4), "big")
        require(0 < length < 2 * BLOCK, "image_backup")
        row = json.loads(packed.read(length))
        require(row["suffix"] in (".img", ".iso"))
        m = manifest(metadata(row))
        row.update(sha256=m["sha256"], size_bytes=m["size_bytes"])
        # Align the inherited OS descriptor after buffered metadata reads.
        os.lseek(packed.fileno(), 4 + length, os.SEEK_SET)
        if sink:
            save_pair(sink / ("image" + row["suffix"]), row, lambda out: inflate(packed, row, out))
        else:
            inflate(packed, row)
        return row


def backup(row, dest, cat):
    secret, recipient = existing_key(cat)
    overhead = row["size_bytes"] * 102 // 100 + 2 * BLOCK
    space(cat.base, 3 * overhead)
    space(dest, overhead)
    target = dest / ("nixflash-" + secrets.token_hex(12) + ".nfi")
    attributes = {k: row[k] for k in ("sidecar", "label", "favorite", "fallback", "hardware", "date")}
    header = cache.encode(attributes | {"suffix": Path(row["image"]).suffix})
    with tempfile.TemporaryFile(buffering=0, dir=cat.base) as payload, tempfile.TemporaryFile(buffering=0, dir=cat.base) as cipher:
        payload.write(len(header).to_bytes(4, "big") + header)
        payload.flush()
        with opened(Path(row["image"])) as raw:
            transform(["zstd", "-qc", "-3"], raw, payload)
        payload.seek(0)
        cipher.write(MAGIC + bytes(32))
        cipher.flush()
        transform(["age", "-r", recipient], payload, cipher)
        cipher.seek(len(MAGIC) + 32)
        tag = transfer_bytes(cipher, checksum=hmac.new(secret, MAGIC, "sha256"))
        cipher.seek(len(MAGIC))
        cipher.write(bytes.fromhex(tag))
        cipher.flush()
        decoded = decode(cipher, cat, secret)
        require(metadata(decoded) == metadata(row), "image_backup")
        cipher.seek(0)
        with new_file(target) as out:
            digest = transfer_bytes(cipher, out)
            out.flush()
            os.fsync(out.fileno())
            out.seek(0)
            require(transfer_bytes(out) == digest, "image_backup")
    row["backups"].append(dict(file=str(target), stamp=info(target)))
    return str(target)


def restore(rows, file, dest, cat):
    require(file.suffix == ".nfi")
    secret, _ = existing_key(cat)
    space(cat.base, 2 * file.stat().st_size)
    # Authenticate a private copy before passing any data to the decoder.
    with opened(file) as source, tempfile.TemporaryFile(buffering=0, dir=cat.base) as cipher:
        transfer_bytes(source, cipher)
        cipher.flush()
        output = Path(tempfile.mkdtemp(dir=writable(dest), prefix="restored-"))
        data = decode(cipher, cat, secret, output)
    image = output / ("image" + data["suffix"])
    row = register(rows, image)
    annotate(row, data)
    row["date"] = data["date"]
    if not any(b["file"] == str(file) for b in row["backups"]):
        row["backups"].append(dict(file=str(file), stamp=info(file)))
    return str(image)


def annotate(row, req):
    label = req["label"]
    require(isinstance(label, str) and label.strip() and len(label) <= 120 and label.isprintable())
    row["label"] = label.strip()
    for flag in ("favorite", "hardware", "fallback"):
        require(type(req[flag]) is bool)
        row[flag] = req[flag]


def recover_key(cat, req):
    """Prove the backup key against an entire image when no Git clone remains."""
    from types import SimpleNamespace
    archive = Path(req["target"])
    require(archive.suffix == ".nfi" and not os.path.lexists(cat.key), "image_key")
    data = cache.private_bytes(Path(req["file"]))
    secret = cache.auth_key(data)
    marker = cat.base / "key-id"
    evidence = cache.digest(data).encode()
    if os.path.lexists(marker):
        require(hmac.compare_digest(cache.private_bytes(marker), evidence), "image_key")
    require(re.fullmatch(rb"age1[a-z0-9]+", cache.run("age-keygen", "-y", data=data).strip()), "image_key")
    with tempfile.TemporaryDirectory(dir=cat.base) as tmp:
        key = Path(tmp) / "candidate"
        cache.publish(key, data)
        with opened(archive) as source, tempfile.TemporaryFile(buffering=0, dir=tmp) as cipher:
            space(cat.base, 2 * os.fstat(source.fileno()).st_size)
            digest = transfer_bytes(source, cipher)
            cipher.flush()
            decode(cipher, SimpleNamespace(base=cat.base, key=key), secret)
    proof = hmac.new(secret, cache.encode(["recover-image-key", req["file"], req["target"],
                                         evidence.decode(), digest]), "sha256").hexdigest()
    if req["action"] == "check_key":
        return {"key_proof": proof}
    require(hmac.compare_digest(proof, req["confirm"]), "image_confirmation")
    cache.private(cat.key.parent)
    if not os.path.lexists(marker):
        cache.publish(marker, evidence)
    cache.publish(cat.key, data)
    require(cat.key_state() == "ready", "image_key")
    return None


def jobs():
    directory = Path.home() / ".local/share/nixflash/jobs-v1"
    if not directory.is_dir() or directory.resolve() != directory:
        return
    for path in directory.glob("*.json"):
        if not re.fullmatch(r"[a-f0-9]{32}", path.stem):
            continue
        try:
            job = read_json(path, {})
            if job["state"] == "succeeded" and job["location"] and Path(job["path"]).is_absolute():
                yield dict(project=job["path"], file=job["location"]["image_path"],
                           profile=job["profile"], revision=job["revision"])
        except (ValueError, KeyError, TypeError, OSError, RuntimeError, cache.Refused):
            continue


def validate_policy(data):
    require(isinstance(data, dict) and set(data) == set(DEFAULT)
            and type(data["alert_bytes"]) is int and 0 <= data["alert_bytes"] < 2 ** 53, "image_policy")
    for kind in KINDS:
        rule = data[kind]
        require(isinstance(rule, dict) and set(rule) == {"mode", "count"}
                and rule["mode"] in ("all", "latest", "weekly", "monthly", "yearly", "days")
                and type(rule["count"]) is int and 1 <= rule["count"] <= 36500, "image_policy")
    return data


def advise(rows, policy):
    """UTC calendar buckets by profile. Safety flags always win."""
    result = []
    for kind in KINDS:
        rule = policy[kind]
        mode, count = rule["mode"], rule["count"]
        if mode == "all":
            continue
        kept, seen = {}, set()
        protected = {r["snapshot"]["id"] for r in rows if r.get("snapshot")
                     and (r["hardware"] or r["favorite"] or r["fallback"])}
        for row in sorted(rows, key=lambda r: (r["date"], r["id"]), reverse=True):
            available = {"raw": row["present"], "compressed": row["compressed_present"],
                         "cache": row["protection"]["central"], "archive": bool(row["archives"]),
                         "snapshot": bool(row.get("snapshot"))}
            if not available[kind]:
                continue
            if kind == "snapshot":
                token = row["snapshot"]["id"]
                if token in seen or token in protected:
                    continue
                seen.add(token)
            date = datetime.fromtimestamp(row["date"], timezone.utc)
            period = {"weekly": "%G-W%V", "monthly": "%Y-%m", "yearly": "%Y"}.get(mode)
            key = row["profile"], date.strftime(period) if period else ""
            kept[key] = kept.get(key, 0) + 1
            keep = (time.time() - row["date"] < count * 86400) if mode == "days" else kept[key] <= count
            if keep or row["hardware"] or row["favorite"] or row["fallback"]:
                continue
            if kind == "cache" and row["protection"]["unknown"]:
                continue
            amount = {"raw": row["size_bytes"], "compressed": row["compressed_bytes"]}.get(kind)
            result.append(dict(id=row["id"], kind=kind, bytes=amount or 0,
                               action="remove_" + kind if amount else "review"))
    return result


def cache_state(cat):
    records, archives, usage = [], [], {}
    incomplete = temporary = 0
    for path in cat.directory.iterdir():
        if path.suffix == ".json":
            try:
                item = cat.read(path.stem)
                usage[item["id"]] = cache.measure(item["path"])
                records.append(item)
            except (OSError, ValueError, KeyError, TypeError, cache.Refused, sp.SubprocessError):
                incomplete += 1
    for path in cat.archives.iterdir():
        if path.is_dir() and not path.is_symlink() and path.name.startswith("tmp"):
            # A candidate for review only. Never traverse or delete staging data.
            temporary += 1
        if path.suffix != ".nfc":
            continue
        try:
            cache.regular(path)
            with path.open("rb") as stream:
                require(stream.read(len(cache.MAGIC)) == cache.MAGIC and path.stat().st_size > len(cache.MAGIC) + 32)
            archives.append((str(path), path.stat().st_size, path.stem.split("-")[-1]))
        except (OSError, cache.Refused):
            incomplete += 1
    total = cache.summarize(records, usage)
    exclusive = sum(r["exclusive_bytes"] for r in records)
    metrics = dict(archive_bytes=sum(a[1] for a in archives), shared_bytes=total - exclusive,
                   exclusive_bytes=exclusive, temporary=temporary, incomplete=incomplete,
                   orphan_archives=sum(a[2] not in usage for a in archives))
    return records, archives, metrics


def export_link(row):
    require(re.fullmatch(cache.PROFILE, row["profile"]), "image_protected")
    return Path(row["image"]).parent / ("gc-" + row["profile"]) / "system"


def protect_state(cat, row, records):
    result = dict(export=False, central=False, external=None, unknown=True)
    try:
        link = export_link(row)
        if os.path.lexists(link.parent):
            writable(link.parent)
        if os.path.lexists(link):
            require(link.is_symlink() and link.lstat().st_uid == os.getuid())
            target = os.readlink(link)
            require(re.fullmatch(cache.STORE, target))
            result["export"] = True
        else:
            require(len(records) == 1)
            target = records[0]["path"]
        item = cache.record(row["profile"], row["revision"], row["lock_sha256"], target)
        central = cat.roots / item["id"]
        roots = cache.run("nix-store", "--query", "--roots", target).splitlines()
        names = {line.removesuffix(b" -> " + os.fsencode(target)) for line in roots}
        require(not result["export"] or os.fsencode(link) in names)
        if os.fsencode(central) in names:
            require(central.is_symlink() and os.readlink(central) == target
                    and cat.read(item["id"]) == item and cat.protected(item))
            result["central"] = True
        result.update(unknown=False, external=len(names - {os.fsencode(central), os.fsencode(link)}))
        return result, item, sorted(names)
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, cache.Refused, sp.SubprocessError):
        return result, None, []


def provenance(cat, row):
    try:
        return cache.revision(cat.repo, row["revision"]) == (row["revision"], row["lock_sha256"])
    except (cache.Refused, OSError, sp.SubprocessError):
        return False


def related(records, row):
    return [r for r in records if all(r[k] == row[k] for k in ("profile", "revision", "lock_sha256"))]


def view(cat, row, records, archives):
    public = {k: row[k] for k in ("id", "label", "profile", "revision", "lock_sha256", "size_bytes",
                                  "date", "sha256", "verified", "verification", "image", "manifest",
                                  "compressed", "hardware", "favorite", "fallback")}
    image = info(row["image"])
    compressed = info(row["compressed"])
    if image and image != row["observed"]:
        public["verification"] = "unknown"
    matching = related(records, row)
    state, _, _ = protect_state(cat, row, matching)
    source = provenance(cat, row)
    backups = []
    for item in row["backups"]:
        observed = info(item["file"])
        backups.append(dict(file=item["file"], present=bool(observed and observed == item["stamp"]),
                            bytes=int(observed[2]) if observed else 0))
    recovery = []
    if any(b["present"] for b in backups):
        recovery.append("restore")
    if compressed and compressed == row.get("compressed_stamp"):
        recovery.append("decompress")
    if not image:
        recovery.append("locate")
    if source:
        recovery.append("rebuild")
    return public | dict(present=bool(image), actual_bytes=int(image[2]) if image else 0,
                         compressed_present=bool(compressed),
                         compressed_bytes=int(compressed[2]) if compressed else 0, backups=backups,
                         source=source, snapshot=None, protection=state, recovery=recovery,
                         archives=[a[0] for a in archives if any(r["id"] == a[2] for r in matching)])


def observed_snapshots():
    """Prior verified evidence only. Never infer current presence or exact image recovery."""
    folder = Path.home() / ".local/share/nixflash/storage-v1"
    if not folder.is_dir() or folder.resolve() != folder:
        return {}
    evidence = {}
    for state in folder.glob("*.json"):
        if not re.fullmatch(cache.HEX, state.stem):
            continue
        try:
            ledger = read_json(state, {})
            if ledger.get("repository") != state.stem or ledger.get("transaction"):
                continue
            for key, entry in ledger.get("observed", {}).items():
                if not re.fullmatch(cache.HEX, key) or type(entry["checked"]) is not int:
                    continue
                match = (entry["profile"], entry["revision"], entry["lock"])
                if entry["checked"] > evidence.get(match, {}).get("verified_at", -1):
                    evidence[match] = dict(id=key, verified_at=entry["checked"])
        except (OSError, KeyError, TypeError, AttributeError, ValueError, cache.Refused):
            continue
    return evidence


def inventory(cat, data, global_policy):
    records, archives, metrics = cache_state(cat)
    images = [view(cat, row, records, archives) for row in data["rows"]]
    snapshots = observed_snapshots()
    for image in images:
        image["snapshot"] = snapshots.get((image["profile"], image["revision"], image["lock_sha256"]))
    images.sort(key=lambda i: i["date"], reverse=True)
    policy = data.get("policy", global_policy)
    free = shutil.disk_usage(cat.base).free
    seen = {i["image"] for i in images}
    discovered = [dict(file=j["file"], profile=j["profile"], revision=j["revision"])
                  for j in jobs() if j["project"] == data["project"] and j["file"] not in seen]
    metrics.update(raw_bytes=sum(i["actual_bytes"] for i in images),
                   compressed_bytes=sum(i["compressed_bytes"] for i in images),
                   missing=sum(not i["present"] for i in images),
                   duplicates=sum(i["protection"]["export"] and i["protection"]["central"] for i in images),
                   free_bytes=free, alert=free < policy["alert_bytes"])
    metrics["incomplete"] += sum(not b["present"] for i in images for b in i["backups"])
    return dict(images=images, discovered=discovered, global_policy=global_policy, policy=policy,
                metrics=metrics, recommendations=advise(images, policy))


def bind_path(path):
    return stamp(path.lstat())


def remove_bound(path, expected, directory=False):
    parent = writable(path.parent)
    fd = os.open(parent, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        require(Path(f"/proc/self/fd/{fd}").resolve() == parent and
                stamp(os.stat(path.name, dir_fd=fd, follow_symlinks=False)) == expected, "image_changed")
        if directory:
            os.rmdir(path.name, dir_fd=fd)
        else:
            os.unlink(path.name, dir_fd=fd)
        os.fsync(fd)
    finally:
        os.close(fd)


def simulate(cat, data, row, operation, global_policy):
    require(operation in OPS)
    image = Path(row["image"])
    sidecar = Path(row["manifest"])
    require(sidecar == image.with_suffix(".json") and image.suffix in (".img", ".iso"))
    folder_path = image.parent
    require(not data["project"] or not folder_path.is_relative_to(cat.repo), "image_protected")
    paths, roots, item = [], [], None
    size = 0
    if operation == "remove_raw":
        writable(folder_path)
        with opened(image) as stream:
            check(stream, row)
        size = row["size_bytes"]
        paths = [image]
    elif operation == "remove_compressed":
        require(row["compressed"], "image_missing")
        path = Path(row["compressed"])
        writable(path.parent)
        require(path.name.endswith((".img.zst", ".iso.zst"))
                and info(path) == row.get("compressed_stamp"), "image_changed")
        with opened(path) as source:
            inflate(source, row)
        size = path.stat().st_size
        paths = [path]
    else:
        writable(folder_path)
        require(small(sidecar) == metadata(row), "image_changed")
        link = export_link(row)
        if operation == "remove_folder":
            # Never recursively remove a tree. Empty the known GC directory only
            # after an independent release, preserving the manifest in history.
            require(re.fullmatch(r"nixflash-[A-Za-z0-9_-]{6}", folder_path.name)
                    and not folder_path.stat().st_mode & 0o077
                    and not any(Path(other["image"]).parent == folder_path and other["id"] != row["id"]
                                for other in data["rows"]), "image_protected")
            permitted = {sidecar}
            if os.path.lexists(link.parent):
                writable(link.parent)
                require(not any(link.parent.iterdir()), "image_protected")
                permitted.add(link.parent)
                paths.append(link.parent)
            require(set(folder_path.iterdir()) == permitted, "image_protected")
            paths.extend([sidecar, folder_path])
            size = sidecar.stat().st_size
        else:
            require(data["project"], "image_protected")
            origin = cache.inspect_manifest(cat.repo, str(sidecar))
            require(origin["fingerprint"] == cache.digest(metadata(row)), "image_changed")
            state, item, roots = protect_state(cat, row, [])
            require(item and state["export"] and not state["unknown"], "image_protected")
            central = cat.roots / item["id"]
            if operation == "transfer":
                require(not state["central"] and not os.path.lexists(central), "image_protected")
            else:
                require(state["central"], "image_protected")
            paths = [link, central]
    bindings = {str(p): bind_path(p) if os.path.lexists(p) else None for p in paths}
    plan = dict(id=row["id"], operation=operation, paths=list(bindings), bytes=size,
                confirm=operation.upper() + " " + row["id"][:8].upper())
    witness = cache.encode([data["project"], row, global_policy, data.get("policy"), plan,
                            bindings, item, [os.fsdecode(name) for name in roots]])
    return plan, witness, item, bindings


def manage(base, cat, data, row, req, policy):
    operation = req["operation"]
    keyfile = base / "confirmation"
    if not os.path.lexists(keyfile):
        require(req["action"] == "preview", "image_proof")
        cache.publish(keyfile, secrets.token_bytes(32))
    key = cache.private_bytes(keyfile)
    plan, witness, item, bindings = simulate(cat, data, row, operation, policy)
    now = int(time.time())
    if req["action"] == "preview":
        issued = str(now)
    else:
        require(req.get("confirm") == plan["confirm"], "image_confirmation")
        issued = req.get("token", "").partition(".")[0]
        require(re.fullmatch(r"[0-9]{1,12}", issued) and 0 <= now - int(issued) <= 900, "image_proof")
    mac = hmac.new(key, issued.encode() + b":" + witness, "sha256").hexdigest()
    plan["token"] = issued + "." + mac
    if req["action"] == "preview":
        return {"plan": plan}
    require(hmac.compare_digest(req["token"], plan["token"]), "image_proof")
    paths = [Path(p) for p in plan["paths"]]
    if operation == "transfer":
        require(req.get("accepted") is True and req.get("revision") == row["revision"]
                and req.get("lock_sha256") == row["lock_sha256"], "image_confirmation")
        resolved = cache.resolve(cat.repo, row["revision"], row["lock_sha256"], row["profile"])
        require(resolved == item["path"] and bind_path(paths[0]) == bindings[str(paths[0])]
                and os.readlink(paths[0]) == resolved, "image_changed")
        cat.pin(item)
        require(cat.protected(item) and os.readlink(paths[0]) == resolved, "image_protected")
    elif operation == "release_export":
        require(cat.protected(item) and os.readlink(paths[0]) == item["path"], "image_protected")
        remove_bound(paths[0], bindings[str(paths[0])])
    elif operation == "remove_folder":
        for path in paths[:-1]:
            remove_bound(path, bindings[str(path)], directory=path == export_link(row).parent)
        parent = paths[-1]
        # Removing the known children necessarily changes directory timestamps.
        current = bind_path(parent)
        require(current[:2] == bindings[str(parent)][:2] and not any(parent.iterdir()), "image_changed")
        remove_bound(parent, current, directory=True)
    else:
        remove_bound(paths[0], bindings[str(paths[0])])
    return None


def archive_action(base, req, cat, row):
    """Retire only a managed copy with an independently reopened identical backup."""
    require(req.get("project") == str(cat.repo) and req["id"] == row["id"], "image_protected")
    chosen = Path(req["file"])
    match = re.fullmatch(r"[0-9]{1,24}-([a-f0-9]{64})\.nfc", chosen.name)
    require(match and chosen.parent == cat.archives, "image_protected")
    item = cat.read(match[1])
    require(related([item], row), "image_protected")
    local = cat.archives / chosen.name
    st = local.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1,
            "image_protected")
    copy = Path(req["copy"])
    require(copy.suffix == ".nfc" and not copy.is_relative_to(cat.repo)
            and not copy.is_relative_to(Path.home() / ".local/share/nixflash"), "image_protected")
    original, alternate = stamp(st), info(copy)
    require(alternate and alternate[:2] != original[:2] and alternate[2] == original[2], "image_changed")
    with opened(copy) as stream:
        fingerprint = transfer_bytes(stream, limit=st.st_size)
    # Authenticating one complete byte stream and comparing the other's full digest
    # keeps the two reads independent without trusting names or a stale receipt.
    verified = cat.recover("verify", str(local), "")
    require(verified["verified"]["id"] == item["id"]
            and hmac.compare_digest(fingerprint, verified["fingerprint"]), "image_changed")
    require(info(copy) == alternate and stamp(local.lstat()) == original, "image_changed")
    plan = dict(file=str(local), copy=str(copy), bytes=st.st_size, confirm="NFC-" + fingerprint[:12])
    keyfile = base / "confirmation"
    if not os.path.lexists(keyfile):
        require(req["action"] == "archive_preview", "image_proof")
        cache.publish(keyfile, secrets.token_bytes(32))
    preview = req["action"] == "archive_preview"
    now = int(time.time())
    issued = str(now) if preview else req.get("token", "").partition(".")[0]
    require(re.fullmatch(r"[0-9]{1,12}", issued) and 0 <= now - int(issued) <= 900, "image_proof")
    witness = cache.encode(["archive_retire", issued, plan, item, row, fingerprint, original, alternate])
    plan["token"] = issued + "." + hmac.new(cache.private_bytes(keyfile), witness, "sha256").hexdigest()
    if preview:
        return {"plan": plan}
    require(req["action"] == "archive_retire" and req.get("confirm") == plan["confirm"]
            and hmac.compare_digest(req.get("token", ""), plan["token"]), "image_confirmation")
    fd = os.open(cat.archives, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        require(Path(f"/proc/self/fd/{fd}").resolve() == cat.archives and info(copy) == alternate
                and stamp(os.stat(local.name, dir_fd=fd, follow_symlinks=False)) == original, "image_changed")
        os.unlink(local.name, dir_fd=fd)
        os.fsync(fd)
    finally:
        os.close(fd)


def act(base, req, cat):
    action = req["action"]
    project = req.get("project", "")
    if action == "projects":
        known = {j["project"] for j in jobs()}
        for path in base.glob("*.json"):
            if re.fullmatch(cache.HEX, path.stem):
                try:
                    known.add(read_json(path, {})["project"])
                except (OSError, ValueError, KeyError, TypeError, cache.Refused):
                    continue
        return dict(projects=sorted(known - {""}))
    state = base / (cache.digest(os.fsencode(project)) + ".json")
    data = read_json(state, dict(version=1, project=project, rows=[]))
    require(data["version"] == 1 and project == data["project"])
    global_path = base / "policy.json"
    policy = validate_policy(read_json(global_path, DEFAULT))
    rows = data["rows"]
    result = None
    if action == "list":
        return inventory(cat, data, policy)
    if action == "policy":
        setting = validate_policy(req["policy"])
        require(req["scope"] in ("project", "global"), "image_policy")
        if req["scope"] == "global":
            policy = setting
            write_json(global_path, policy)
        else:
            data["policy"] = setting
    elif action == "policy_reset":
        data.pop("policy", None)
    elif action in ("check_key", "restore_key"):
        response = recover_key(cat, req)
        if response:
            return response
    elif action == "register":
        register(rows, Path(req["file"]))
    elif action == "restore":
        result = restore(rows, Path(req["file"]), Path(req["destination"]), cat)
    else:
        row = next((r for r in rows if r["id"] == req.get("id")), None)
        require(row, "image_missing")
        image = Path(row["image"])
        if action in ("archive_preview", "archive_retire"):
            response = archive_action(base, req, cat, row)
            return response or inventory(cat, data, policy)
        if action in ("preview", "apply"):
            response = manage(base, cat, data, row, req, policy)
            if response:
                return response
        elif action == "verify":
            observed = info(image)
            require(observed, "image_missing")
            try:
                require(small(Path(row["manifest"])) == metadata(row), "image_changed")
                with opened(image) as src:
                    check(src, row)
                outcome = "valid"
            except (OSError, cache.Refused):
                outcome = "invalid"
            row.update(verification=outcome, verified=int(time.time()), observed=observed)
        elif action == "update":
            annotate(row, req)
        elif action == "copy":
            dest = writable(Path(req["destination"]))
            space(dest, row["size_bytes"])
            target = Path(tempfile.mkdtemp(dir=dest, prefix="copy-")) / image.name
            with opened(image) as src:
                save_pair(target, row, lambda out: check(src, row, out))
            copy = register(rows, target)
            annotate(copy, row)
            result = str(target)
        elif action == "compress":
            result = compress(row)
        elif action == "decompress":
            require(row["compressed"], "image_missing")
            with opened(Path(row["compressed"])) as source:
                save_pair(image, row, lambda out: inflate(source, row, out))
            row.update(verification="valid", verified=int(time.time()), observed=info(image))
            result = str(image)
        elif action == "backup":
            result = backup(row, writable(Path(req["destination"])), cat)
        else:
            raise cache.Refused("image_invalid")
    write_json(state, data)
    response = inventory(cat, data, policy)
    if result:
        response["result"] = result
    return response


def handle(req):
    """The trusted lifecycle dispatcher holds the global operations lock."""
    project = req.get("project", "")
    require(isinstance(project, str) and (not project or Path(project).is_absolute()))
    base = cache.private(Path.home() / ".local/share/nixflash/images-v1")
    repo = Path(project) if project else base / "detached"
    require(repo.resolve() == repo)
    cat = cache.Catalog(repo)
    try:
        with cat.locked():
            return act(base, req, cat)
    except FileNotFoundError:
        raise cache.Refused("image_missing") from None
    except FileExistsError:
        raise cache.Refused("image_exists") from None
    except (ValueError, KeyError, TypeError, OverflowError):
        raise cache.Refused("image_invalid") from None
