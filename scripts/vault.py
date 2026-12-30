"""NixFlash vault v1. One complete, independently verifiable signed closure per restic snapshot."""
from collections import Counter
import contextlib
import json
import os
from pathlib import Path
import re
import secrets
import selectors
import shutil
import stat
import subprocess as sp
import sys
import tempfile
import time

import cache

READY = "nixflash-v1"
PENDING = "nixflash-v1-preparing"
MAX_META = 32 * cache.BLOCK
SIGNER = r"nixflash-[0-9a-f]{24}:[A-Za-z0-9+/]{43}="


class VaultError(cache.Refused):
    def __init__(self, code="vault_failed"):
        self.code = code
        super().__init__(code)


def need(condition, code="vault_corrupt"):
    if not condition:
        raise VaultError(code)


def token(value):
    return isinstance(value, str) and bool(re.fullmatch(cache.HEX, value))


def size(value):
    return type(value) is int and 0 <= value < 2 ** 53


def local_folder(value):
    path = Path(value)
    need(path.is_absolute() and path.resolve(strict=True) == path and path.is_dir()
         and all(ord(c) >= 32 for c in str(path)), "vault_input")
    return path


def repository_path(value, create=False):
    path = Path(value)
    need(path.is_absolute() and path.parent != path and ".." not in path.parts, "vault_input")
    state = Path.home() / ".local/share/nixflash"
    local = state / "vaults-v1"
    if path.is_relative_to(state):
        need(path.is_relative_to(local) and path != local, "vault_input")
    else:
        need(not state.is_relative_to(path), "vault_input")
    for excluded in (Path.home() / ".config/nixflash", Path.home() / ".cache/nixflash",
                     Path("/nix/store"), Path("/dev"), Path("/proc"), Path("/sys")):
        need(not path.is_relative_to(excluded) and not excluded.is_relative_to(path), "vault_input")
    if create:
        local_folder(path.parent)
        path.mkdir(mode=0o700, exist_ok=True)
    path = local_folder(path)
    st = path.stat()
    need(st.st_uid == os.getuid() and not st.st_mode & 0o022, "vault_input")
    if create:
        need(not any(path.iterdir()), "vault_input")
    return path


def project_identity(repo, revision):
    """A portable grouping key, never a substitute for approving a specific revision."""
    need(re.fullmatch(cache.REV, revision), "vault_source")
    marker = ".nixflash-project-id"
    entry = cache.git(repo, "ls-tree", "-z", revision, "--", marker)
    if entry:
        need(re.fullmatch(rb"100644 blob [a-f0-9]{40,64}\t\.nixflash-project-id\x00", entry), "vault_source")
        ref = revision + ":" + marker
        need(int(cache.git(repo, "cat-file", "-s", ref)) <= 65, "vault_source")
        value = cache.git(repo, "cat-file", "blob", ref).decode().removesuffix("\n")
        need(token(value), "vault_source")
        scheme, basis = "declared-v1", value
    else:
        need(cache.git(repo, "rev-parse", "--is-shallow-repository").strip() == b"false", "vault_source")
        roots = sorted(cache.git(repo, "rev-list", "--max-parents=0", revision, "--").decode().splitlines())
        need(roots and all(re.fullmatch(cache.REV, root) for root in roots), "vault_source")
        scheme, basis = "git-roots-v1", roots
    return scheme, cache.digest(cache.encode(["nixflash-project", scheme, basis]))


def repository_bytes(folder):
    total = 0
    for node in folder.rglob("*"):
        st = node.lstat()
        need(st.st_uid == os.getuid() and not st.st_mode & 0o022)
        if stat.S_ISDIR(st.st_mode):
            continue
        need(stat.S_ISREG(st.st_mode) and st.st_nlink == 1)
        total += st.st_size
    return total


def password(key):
    try:
        raw = cache.private_bytes(key)
        cache.auth_key(raw)
        marker = Path.home() / ".local/share/nixflash/cache-v1/key-id"
        if os.path.lexists(marker):
            need(cache.private_bytes(marker) == cache.digest(raw).encode(), "vault_key")
    except (cache.Refused, OSError, ValueError):
        raise VaultError("vault_key") from None
    # Domain separate from .nfc authentication. Restic performs its own password KDF.
    return cache.digest(b"nixflash-restic-v1\0" + raw).encode() + b"\n"


@contextlib.contextmanager
def credentials(key):
    # No password in argv, the environment, a persistent file or the repository.
    fd = os.memfd_create("nixflash-vault", flags=os.MFD_CLOEXEC)
    with os.fdopen(fd, "w+b") as output:
        output.write(password(key))
        output.seek(0)
        yield fd


def bounded(cmd, cwd, fds, limit, timeout):
    """Stop a hostile metadata stream before accumulating more than the declared limit."""
    deadline = time.monotonic() + timeout
    output = bytearray()
    with sp.Popen(cmd, cwd=cwd, pass_fds=fds, env=cache.environment(), stdin=sp.DEVNULL,
                  stdout=sp.PIPE, stderr=sp.DEVNULL) as child, selectors.DefaultSelector() as selector:
        try:
            selector.register(child.stdout, selectors.EVENT_READ)
            while True:
                left = deadline - time.monotonic()
                need(left > 0 and selector.select(left))
                chunk = os.read(child.stdout.fileno(), min(65536, limit + 1 - len(output)))
                if not chunk:
                    break
                need(len(output) + len(chunk) <= limit)
                output.extend(chunk)
            need(child.wait(timeout=max(0, deadline - time.monotonic())) == 0)
        finally:
            if child.poll() is None:
                child.kill()
    return bytes(output)


def restic(folder, key, args, cwd="/", timeout=86400, source=None):
    try:
        exe = cache.tool("restic")
    except cache.Refused:
        raise VaultError("vault_tool") from None
    with contextlib.ExitStack() as stack:
        fd = stack.enter_context(credentials(key))
        passed = [fd]
        cmd = [exe, "--repo", str(folder), "--no-cache", "--password-file", f"/proc/self/fd/{fd}", *args]
        if source:
            other = stack.enter_context(credentials(source.key))
            passed.append(other)
            cmd.extend(["--from-repo", str(source.path), "--from-password-file", f"/proc/self/fd/{other}"])
        if args[0] in ("dump", "ls"):
            return bounded(cmd, cwd, passed, MAX_META if args[0] == "dump" else 2 * MAX_META, timeout)
        result = sp.run(cmd, cwd=cwd, pass_fds=passed, env=cache.environment(), timeout=timeout,
                        stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.PIPE)
    if result.returncode:
        reason = result.stderr.lower()
        if b"wrong password" in reason or b"no key found" in reason:
            raise VaultError("vault_key")
        if b"locked" in reason:
            raise VaultError("vault_busy")
        if b"no space" in reason:
            raise VaultError("vault_space")
        if b"unknown flag" in reason or b"unsupported version" in reason:
            raise VaultError("vault_version")
        raise VaultError("vault_corrupt" if args[0] in ("check", "restore", "dump", "cat") else "vault_failed")
    return result.stdout


def file_map(folder):
    files = {}
    for file in sorted(folder.rglob("*")):
        name = str(file.relative_to(folder))
        need(not file.is_symlink())
        if file.is_dir():
            need(name == "nar")
            continue
        need(cache.cache_name(name) and cache.regular(file).stat().st_nlink == 1)
        files[name] = [file.stat().st_size, cache.hashfile(file)]
    return files


def nar_objects(folder, meta):
    """Bind the signed Nix path, references, NAR identity and compressed object."""
    files, sizes, signer = meta["files"], meta["sizes"], meta["signing_key"]
    need(re.fullmatch(SIGNER, signer))
    objects, expected = {}, {"nix-cache-info"}
    for path, amount in sizes.items():
        need(re.fullmatch(cache.STORE, path) and size(amount))
        info = path.split("/")[3][:32] + ".narinfo"
        need(info in files and files[info][0] <= cache.BLOCK)
        data, signatures = {}, []
        for line in (folder / info).read_text().splitlines():
            field, sep, value = line.partition(":")
            need(sep and field)
            if field == "Sig":
                signatures.append(value.strip())
            else:
                need(field not in data)
                data[field] = value.strip()
        name = data["URL"]
        need(name in files and name.startswith("nar/") and cache.cache_name(name)
             and data["StorePath"] == path and int(data["NarSize"]) == amount
             and int(data["FileSize"]) == files[name][0]
             and re.fullmatch(r"sha256:[0-9a-z]{52}", data["NarHash"])
             and any(s.startswith(signer.split(":")[0] + ":") for s in signatures))
        expected.update((info, name))
        refs = sorted("/nix/store/" + value for value in data["References"].split())
        need(all(p in sizes for p in refs))
        objects[path] = dict(hash=data["NarHash"], bytes=amount, compressed=files[name][0],
                             compression=data["Compression"], file_hash=files[name][1],
                             file=name, references=refs)
    need(set(files) == expected)
    return objects


def safe_source(name):
    parts = Path(name).parts
    denied = {".npmrc", ".pypirc", ".git-credentials", "credentials", "credentials.json",
              "service-account.json", "kubeconfig", ".docker", ".kube", ".password-store"}
    return (bool(parts) and str(Path(name)) == name and not Path(name).is_absolute()
            and all(part.lower() not in denied and not part.lower().startswith(".env.") for part in parts)
            and not name.lower().endswith((".kdbx", ".nmconnection", ".ppk", ".ovpn", ".jks"))
            and all(part.lower() not in ("..", ".git", ".gitmodules", ".env", ".netrc", ".ssh",
                                         "id_rsa", "id_ed25519", ".aws", ".gnupg") for part in parts)
            and not name.lower().endswith((".key", ".agekey", ".pem", ".pfx", ".p12"))
            and "\\" not in name and all(ord(c) >= 32 for c in name))


def check_source_tree(repo, revision):
    """Refuse oversized or obviously private blobs before reading them into staging."""
    total = 0
    for line in cache.git(repo, "ls-tree", "-rlz", "--full-tree", revision).split(b"\0"):
        if not line:
            continue
        header, name = line.split(b"\t", 1)
        mode, kind, _, length = header.split()
        need(kind == b"blob" and mode in (b"100644", b"100755")
             and safe_source(name.decode()) and length.isdigit(), "vault_source")
        amount = int(length)
        total += amount
        need(amount <= 32 * cache.BLOCK and total <= 256 * cache.BLOCK, "vault_source")


def sources(folder):
    files = {}
    total = 0
    need(folder.is_dir() and not folder.is_symlink(), "vault_source")
    for file in sorted(folder.rglob("*")):
        name = str(file.relative_to(folder))
        need(safe_source(name) and not file.is_symlink(), "vault_source")
        if file.is_dir():
            continue
        st = cache.regular(file).stat()
        total += st.st_size
        need(st.st_nlink == 1 and st.st_size <= 32 * cache.BLOCK and total <= 256 * cache.BLOCK, "vault_source")
        content = file.read_bytes()
        need(not re.search(rb"AGE-SECRET-KEY-|-----BEGIN [^\n]*PRIVATE KEY-----", content), "vault_source")
        files[name] = [st.st_size, cache.digest(content), bool(st.st_mode & 0o111)]
    return files


def validate(meta):
    need(meta["format"] == 1, "vault_version")
    entry = cache.validate(meta["entry"])
    need(token(meta["project"]) and size(meta["created"]) and token(meta["nonce"]))
    need(meta.get("project_scheme", "path-v1") in ("path-v1", "declared-v1", "git-roots-v1"), "vault_version")
    need(re.fullmatch(SIGNER, meta["signing_key"]))
    objects, files = meta["objects"], meta["files"]
    need(isinstance(objects, dict) and isinstance(files, dict) and "nix-cache-info" in files)
    need(all(cache.cache_name(name) and len(pair) == 2 and size(pair[0]) and token(pair[1])
             for name, pair in files.items()))
    todo, reached = [entry["path"]], set()
    while todo:
        path = todo.pop()
        if path in reached:
            continue
        need(path in objects and re.fullmatch(cache.STORE, path))
        item = objects[path]
        need(re.fullmatch(r"sha256:[0-9a-z]{52}", item["hash"]) and size(item["bytes"])
             and item["file"] in files and files[item["file"]] == [item["compressed"], item["file_hash"]]
             and isinstance(item["references"], list))
        reached.add(path)
        todo.extend(item["references"])
    need(reached == set(objects))
    if meta["sources"] is not None:
        need(isinstance(meta["sources"], dict)
             and all(safe_source(name) and len(value) == 3 and size(value[0]) and token(value[1])
                     and type(value[2]) is bool for name, value in meta["sources"].items())
             and meta["sources"]["flake.lock"][1] == entry["lock_sha256"], "vault_source")
    return meta


def legacy(meta):
    return dict(format=1, entry=meta["entry"], files=meta["files"], signing_key=meta["signing_key"],
                sizes={path: row["bytes"] for path, row in meta["objects"].items()})


def verify_nix(folder, meta, installed=False):
    # Nix itself verifies every decompressed NAR and the ephemeral signing identity.
    signer = meta["signing_key"]
    store = ["--substituter", folder.as_uri()] if installed else ["--store", folder.as_uri()]
    cache.nix("--option", "trusted-public-keys", signer, "store", "verify", *store,
              "--sigs-needed", "1", "--recursive", meta["entry"]["path"], timeout=86400,
              error="vault_corrupt")


def preflight(raw, meta):
    """Only materialize declared regular files and their exact parent directories."""
    expected = {"/manifest.json": len(cache.encode(meta))}
    for prefix, rows in (("/cache/", meta["files"]), ("/sources/", meta["sources"] or {})):
        expected.update({prefix + name: row[0] for name, row in rows.items()})
    dirs = {str(parent) for path in expected for parent in Path(path).parents}
    seen, visited = {}, set()
    for line in raw.splitlines():
        row = json.loads(line)
        kind = row.get("message_type", row.get("struct_type"))
        if kind == "snapshot":
            continue
        need(kind == "node")
        name = row["path"]
        need(isinstance(name, str) and name.startswith("/") and name not in visited)
        visited.add(name)
        if row["type"] == "dir":
            need(name in dirs)
        else:
            need(row["type"] == "file" and name in expected and row.get("links", 1) == 1
                 and not row.get("linktarget") and row.get("size", 0) == expected[name])
            seen[name] = expected[name]
    need(seen == expected)


def crosscheck(directory, meta):
    folder = directory / "cache"
    need(file_map(folder) == meta["files"])
    need(nar_objects(folder, legacy(meta)) == meta["objects"])
    if meta["sources"] is not None:
        need(sources(directory / "sources") == meta["sources"], "vault_source")
    verify_nix(folder, meta)


def tally(items):
    counts, objects, hashes, encoded = Counter(), {}, {}, {}
    cumulative = 0
    representations = {}
    comparable = True
    for meta in items:
        for path, obj in meta["objects"].items():
            identity = (obj["hash"], obj["bytes"])
            need(objects.setdefault(path, identity) == identity)
            need(hashes.setdefault(obj["hash"], obj["bytes"]) == obj["bytes"])
            if "file_hash" in obj:
                need(encoded.setdefault(obj["file_hash"], obj["compressed"]) == obj["compressed"])
                cumulative += obj["compressed"]
                if representations.setdefault(obj["hash"], obj["file_hash"]) != obj["file_hash"]:
                    comparable = False
            else:
                comparable = False
            counts[path] += 1
    logical = sum(counts[p] * n for p, (_, n) in objects.items())
    unique = sum(n for _, n in objects.values())
    shared = sum(n for p, (_, n) in objects.items() if counts[p] > 1)
    comparable = comparable and len(representations) == len(encoded)
    return dict(logical_bytes=logical, unique_paths=len(objects), unique_bytes=unique,
                compression_delta_bytes=sum(hashes.values()) - sum(encoded.values()) if comparable else None,
                shared_paths=sum(n > 1 for n in counts.values()), shared_bytes=shared,
                unique_objects=len(hashes), unique_object_bytes=sum(hashes.values()),
                unique_compressed_bytes=sum(encoded.values()),
                compressed_saved_bytes=cumulative - sum(encoded.values()),
                saved_bytes=logical - unique), counts


def estimate_growth(snapshots):
    """Use up to nine most recent comparable observations, newest first."""
    samples = {}
    for item in snapshots:
        group = samples.setdefault((item["project"], item["profile"]), [])
        if len(group) < 9 and size(item["added_bytes"]):
            group.append(item["added_bytes"])
    for item in snapshots:
        values = sorted(samples[item["project"], item["profile"]])
        n = len(values)
        item["next_growth_bytes"] = (values[n // 2] + values[(n - 1) // 2]) // 2 if n >= 3 else None


class Vault:
    def __init__(self, path, key=None):
        self.path = repository_path(path)
        self.key = key or Path.home() / ".config/nixflash/cache.agekey"
        repository_bytes(self.path)
        config = json.loads(self.run("cat", "config"))
        need(config["version"] == 2, "vault_version")
        need(token(config["id"]))
        self.id = config["id"]
        self.added = {}
        self.pending = 0

    def run(self, *args, cwd="/", timeout=86400):
        return restic(self.path, self.key, args, cwd, timeout)

    def init_copy(self, path):
        need(not Path(path).is_relative_to(self.path), "vault_input")
        target = repository_path(path, create=True)
        restic(target, self.key, ["init", "--repository-version", "2", "--copy-chunker-params"], source=self)
        return Vault(target, self.key)

    def copy_to(self, destination, ids):
        need(self.id != destination.id and ids and all(token(s) for s in ids), "vault_input")
        inventory = self.inventory()
        need(set(ids) <= set(inventory), "vault_input")
        for identifier in ids:
            self.verify(identifier)
        restic(destination.path, destination.key, ["copy", *ids], source=self)
        copied = destination.inventory()
        by_digest = {cache.digest(cache.encode(m)): k for k, m in copied.items()}
        mapped = {}
        for identifier in ids:
            signature = cache.digest(cache.encode(inventory[identifier]))
            need(signature in by_digest)
            mapped[identifier] = by_digest[signature]
            destination.verify(mapped[identifier])
        return mapped

    def snapshots(self):
        rows = json.loads(self.run("snapshots", "--json"))
        need(isinstance(rows, list) and all(token(row["id"]) for row in rows))
        return rows

    def manifest(self, identifier):
        need(token(identifier), "vault_input")
        raw = self.run("dump", identifier, "/manifest.json")
        need(0 < len(raw) <= MAX_META)
        return validate(json.loads(raw))

    def inventory(self):
        out = {}
        self.pending = 0
        for row in self.snapshots():
            tags = row.get("tags") or []
            if PENDING in tags:
                self.pending += 1
                continue
            need(READY in tags, "vault_version")
            identifier = row["id"]
            meta = self.manifest(identifier)
            need(meta["nonce"] in tags)
            prefix = "growth-" + self.id + "-"
            values = [tag[len(prefix):] for tag in tags if tag.startswith(prefix)]
            self.added[identifier] = int(values[0]) if len(values) == 1 and values[0].isdigit() else None
            out[identifier] = meta
        return out

    def summarize(self, inventory=None):
        items = self.inventory() if inventory is None else inventory
        stats, count = tally(items.values())
        stats.update(physical_bytes=repository_bytes(self.path), transfer_bytes=None,
                     free_bytes=shutil.disk_usage(self.path).free, interrupted=self.pending)
        groups = {}
        snapshots = []
        for identifier, meta in items.items():
            entry = meta["entry"]
            groups.setdefault(meta["project"], []).append(meta)
            total = sum(v["bytes"] for v in meta["objects"].values())
            exclusive = sum(v["bytes"] for p, v in meta["objects"].items() if count[p] == 1)
            added = self.added.get(identifier)
            snapshots.append(dict(id=identifier, profile=entry["profile"], revision=entry["revision"],
                                  lock_sha256=entry["lock_sha256"], created=meta["created"], project=meta["project"],
                                  paths=len(meta["objects"]), bytes=total, exclusive_bytes=exclusive,
                                  shared_paths=sum(count[p] > 1 for p in meta["objects"]),
                                  compressed_bytes=sum(v["compressed"] for v in meta["objects"].values()),
                                  shared_bytes=total - exclusive, added_bytes=added if size(added) else None,
                                  source_bytes=None if meta["sources"] is None else
                                  sum(f[0] for f in meta["sources"].values())))
        snapshots.sort(key=lambda row: row["created"], reverse=True)
        estimate_growth(snapshots)
        return dict(repository_id=self.id, format=1, key_path=str(Path.home() / ".config/nixflash/cache.agekey"),
                    snapshots=snapshots, stats=stats, projects={k: tally(g)[0] for k, g in groups.items()})

    @contextlib.contextmanager
    def materialized(self, identifier, expected):
        scratch = cache.private(Path.home() / ".local/share/nixflash/cache-v1/vault-work-v1")
        need(not scratch.is_relative_to(self.path) and not self.path.is_relative_to(scratch), "vault_input")
        required = sum(pair[0] for pair in expected["files"].values())
        required += sum(pair[0] for pair in (expected["sources"] or {}).values())
        preflight(self.run("ls", "--json", identifier), expected)
        cache.capacity(scratch, required + MAX_META)
        with tempfile.TemporaryDirectory(dir=scratch) as temporary:
            directory = Path(temporary)
            self.run("restore", identifier, "--target", str(directory), "--verify")
            allowed = {"cache", "manifest.json"}
            if expected["sources"] is not None:
                allowed.add("sources")
            need({file.name for file in directory.iterdir()} == allowed)
            file = cache.regular(directory / "manifest.json")
            need(file.stat().st_size <= MAX_META and json.loads(file.read_bytes()) == expected)
            need(not (directory / "cache").is_symlink())
            crosscheck(directory, expected)
            yield directory

    def verify(self, identifier):
        meta = self.manifest(identifier)
        with self.materialized(identifier, meta):
            return meta

    def save(self, catalog, req):
        repo = catalog.repo
        need(not self.path.is_relative_to(repo) and not repo.is_relative_to(self.path), "vault_input")
        need(cache.revision(repo, "") == (req["revision"], req["lock_sha256"]), "vault_source")
        with tempfile.TemporaryDirectory(dir=catalog.directory) as tmp:
            directory = Path(tmp)
            if req["action"] == "import":
                archive = Path(req["file"])
                need(archive.suffix == ".nfc" and token(req["confirm"]), "vault_input")
                folder = directory / "cache"
                entry, sizes, _, signer = catalog.open_archive(archive, folder, req["confirm"], True)
                data = dict(format=1, entry=entry, sizes=sizes, signing_key=signer, files=file_map(folder))
            else:
                entry = catalog.read(req["id"])
                need(catalog.protected(entry), "vault_input")
                sizes = cache.measure(entry["path"])
                need(sizes, "vault_input")
                cache.capacity(directory, sum(sizes.values()) * 2)
                data = catalog.signed_cache(directory, entry, sizes)
            need(cache.revision(repo, entry["revision"])[1] == entry["lock_sha256"], "vault_source")
            nonce = secrets.token_hex(32)
            files = None
            inputs = ["cache", "manifest.json"]
            if req.get("include_sources") is True:
                check_source_tree(repo, entry["revision"])
                cache.snapshot(repo, entry["revision"], entry["lock_sha256"], directory / "sources")
                files = sources(directory / "sources")
                inputs.append("sources")
            scheme, project = project_identity(repo, entry["revision"])
            meta = validate(dict(format=1, nonce=nonce, project=project, project_scheme=scheme,
                                 entry=entry, created=int(time.time()), files=data["files"], sources=files,
                                 signing_key=data["signing_key"], objects=nar_objects(directory / "cache", data)))
            verify_nix(directory / "cache", meta)
            need(len(cache.encode(meta)) <= MAX_META, "vault_input")
            cache.publish(directory / "manifest.json", cache.encode(meta))
            need(cache.revision(repo, "") == (req["revision"], req["lock_sha256"]), "vault_source")
            # Only these inputs. Never back up the working directory or a private signing key.
            # Nix creates empty auxiliary directories in a file:// cache. Exclude them
            # from the snapshot so extraction accepts only declared regular files.
            for child in sorted((directory / "cache").rglob("*"), reverse=True):
                need(not child.is_symlink())
                if child.is_dir() and not any(child.iterdir()):
                    child.rmdir()
            previous = repository_bytes(self.path)
            self.run("backup", "--host", "nixflash", "--force", "--tag", PENDING, "--tag", nonce,
                     *inputs, cwd=directory)
            growth = repository_bytes(self.path) - previous
        candidates = [s["id"] for s in self.snapshots() if nonce in (s.get("tags") or []) and PENDING in s["tags"]]
        need(len(candidates) == 1)
        candidate = candidates[0]
        need(self.verify(candidate) == meta)
        extra = ["--add", f"growth-{self.id}-{growth}"] if size(growth) else []
        self.run("tag", "--remove", PENDING, "--add", READY, *extra, candidate)
        ids = [row["id"] for row in self.snapshots() if nonce in (row.get("tags") or []) and READY in row["tags"]]
        need(len(ids) == 1 and self.manifest(ids[0]) == meta)
        return ids[0]

    def read_action(self, req, catalog):
        action = req["action"]
        if action in ("list", "stats"):
            return self.summarize()
        if action == "reindex":
            self.run("check", "--read-data")
            items = self.inventory()
            for identifier, meta in items.items():
                with self.materialized(identifier, meta):
                    pass
            return dict(self.summarize(items), reindexed=len(items))
        identifier = req["snapshot"]
        inventory = self.inventory()
        need(token(identifier) and identifier in inventory, "vault_input")
        meta = inventory[identifier]
        response = self.summarize(inventory)
        with self.materialized(identifier, meta) as directory:
            if action == "verify":
                return dict(response, verified=identifier)
            if action in ("restore", "restore_admin"):
                need(req.get("confirm") == identifier, "vault_input")
                if req.get("project"):
                    need(cache.revision(catalog.repo, meta["entry"]["revision"])[1] == meta["entry"]["lock_sha256"],
                         "vault_source")
                    if meta.get("project_scheme", "path-v1") != "path-v1":
                        need(project_identity(catalog.repo, meta["entry"]["revision"]) ==
                             (meta["project_scheme"], meta["project"]), "vault_source")
                else:
                    catalog = cache.Catalog(catalog.repo, project_id=meta["project"])
                data = legacy(meta)
                folder = directory / "cache"
                catalog.import_system(folder, data["entry"], data["sizes"], data["signing_key"],
                                      admin=action == "restore_admin")
                verify_nix(folder, meta, installed=True)
                return dict(response, restored=identifier, protected=data["entry"]["id"])
            need(action in ("export", "sources"), "vault_input")
            target = local_folder(req["destination"])
            need(not target.is_relative_to(self.path) and not target.is_relative_to(Path.home() / ".config/nixflash")
                 and not target.is_relative_to(Path.home() / ".local/share/nixflash"), "vault_input")
            if action == "export":
                envelope = catalog.seal_archive(directory, legacy(meta), check_revision=False)
                output = directory / f"{time.time_ns()}-{meta['entry']['id']}.nfc"
                envelope.rename(output)
                created = cache.external_copy(output, target, catalog.repo, catalog.progress)
                return dict(response, created=created)
            need(meta["sources"] is not None, "vault_source")
            destination = target / ("nixflash-" + identifier[:16] + "-sources")
            destination.mkdir(mode=0o700)
            for name, (_, _, executable) in meta["sources"].items():
                source, file = directory / "sources" / name, destination / name
                file.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                need(file.parent.resolve() == file.parent, "vault_input")
                with file.open("xb") as writer, source.open("rb") as reader:
                    shutil.copyfileobj(reader, writer)
                    writer.flush()
                    os.fsync(writer.fileno())
                    if executable:
                        os.fchmod(writer.fileno(), 0o700)
            need(sources(destination) == meta["sources"], "vault_source")
            return dict(response, created=str(destination))


def recover_key(catalog, path, req):
    need(not os.path.lexists(catalog.key), "vault_key")
    candidate = Path(req["file"])
    content = cache.private_bytes(candidate)
    need(re.fullmatch(rb"age1[a-z0-9]+", cache.run("age-keygen", "-y", data=content).strip()), "vault_key")
    # Use one private frozen copy even if the backup medium changes during verification.
    with tempfile.TemporaryDirectory(dir=catalog.base) as tmp:
        frozen = Path(tmp) / "candidate"
        cache.publish(frozen, content)
        vault = Vault(path, frozen)
        response = vault.summarize()
        if not req.get("confirm"):
            return dict(response, key_restored=False)
        need(req["confirm"] == vault.id, "vault_key")
        vault.run("check", "--read-data")
        cache.private(catalog.key.parent)
        marker = catalog.base / "key-id"
        if os.path.lexists(marker):
            need(cache.private_bytes(marker) == cache.digest(content).encode(), "vault_key")
        else:
            cache.publish(marker, cache.digest(content).encode())
        cache.publish(catalog.key, content)
        need(catalog.key_state() == "ready", "vault_key")
        return dict(response, key_restored=True)


def handle(req):
    """Called under the lifecycle dispatcher's build lease. Acquire the cache lock second."""
    need(sys.platform.startswith("linux") and os.geteuid() != 0, "vault_input")
    os.umask(0o077)
    action = req["action"]
    path = Path(req["repository"])
    project = (local_folder(req["project"]) if req.get("project") else
               Path.home() / ".local/share/nixflash/vault-work-v1")
    if action in ("save", "import"):
        need(req.get("project") and token(req.get("lock_sha256")), "vault_input")
    if req.get("project"):
        need(not path.is_relative_to(project), "vault_input")
    catalog = cache.Catalog(project)
    with catalog.locked():
        if action == "recover_key":
            return recover_key(catalog, path, req)
        if action == "init":
            folder = repository_path(path, create=True)
            catalog.keys(create=True)
            restic(folder, catalog.key, ["init", "--repository-version", "2"])
        vault = Vault(path)
        if action == "init":
            return vault.summarize()
        if action in ("save", "import"):
            identifier = vault.save(catalog, req)
            return dict(vault.summarize(), saved=identifier)
        return vault.read_action(req, catalog)
