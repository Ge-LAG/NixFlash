"""NixFlash project cache. Linux only, no privileged execution or global GC."""
import argparse
from collections import Counter
import contextlib
import fcntl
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
import sys
import tarfile
import tempfile
import time
import tomllib

HEX = r"[a-f0-9]{64}"
REV = r"(?:[a-f0-9]{40}|[a-f0-9]{64})"
PROFILE = r"[A-Za-z0-9_][A-Za-z0-9_-]{0,63}"
STORE = r"/nix/store/[0-9a-z]{32}-[A-Za-z0-9+._?=-]+"
MAGIC = b"NIXFLASH-CACHE-1\n"
BLOCK = 1024 * 1024
ACTIONS = ("inspect_manifest", "list", "probe", "protect", "pin", "release", "archive", "verify", "restore", "unpack",
           "compare", "check_key", "restore_key", "progress", "archive_build", "restore_admin")
SYSTEM = "/run/current-system/sw/bin:/nix/var/nix/profiles/default/bin:/usr/bin:/bin"


class Refused(Exception):
    pass


class SignatureRefused(Refused):
    pass


def require(ok, reason="Métadonnées de cache non valides."):
    if not ok:
        raise Refused(reason)


def private(folder):
    home = Path.home()
    require(home.is_absolute() and home.resolve() == home and folder.is_relative_to(home)
            and ".." not in folder.parts and folder != home,
            "Emplacement privé du compte requis.")
    parent = home
    for part in folder.relative_to(home).parts:
        parent /= part
        parent.mkdir(exist_ok=True, mode=0o700)
        st = parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o022,
                "Dossier de gestion non sûr. Vérifier les liens et les droits.")
    st = folder.lstat()
    require(stat.S_ISDIR(st.st_mode) and folder.resolve() == folder
            and st.st_uid == os.getuid() and st.st_mode & 0o077 == 0,
            "Le dossier de gestion doit être privé, sans lien ni accès tiers.")
    return folder


def regular(path):
    require(path.is_absolute() and path.resolve() == path and path.is_file(),
            "Fichier ordinaire requis, avec chemin absolu sans lien.")
    return path


def publish(file, data):
    # Same directory, exclusive publication and no replacement of existing data.
    with tempfile.NamedTemporaryFile(dir=file.parent) as temp:
        temp.write(data)
        temp.flush()
        os.fsync(temp.fileno())
        os.link(temp.name, file)


def encode(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def tool(name):
    for base in (SYSTEM + ":" + os.environ.get("PATH", "")).split(":"):
        if not base or ".." in Path(base).parts or (base not in SYSTEM.split(":") and not base.startswith("/nix/store/")):
            continue
        exe = Path(base) / name
        if exe.is_file() and os.access(exe, os.X_OK):
            if base in SYSTEM.split(":"):
                return str(exe)
            if exe.resolve().is_relative_to("/nix/store"):
                return str(exe.resolve())
    raise Refused(f"Outil manquant : {name}. Utiliser le lanceur NixFlash.")


def environment():
    return dict(PATH=SYSTEM, HOME=str(Path.home()), LC_ALL="C.UTF-8",
                GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1",
                GIT_NO_LAZY_FETCH="1", GIT_ALLOW_PROTOCOL="", GIT_OPTIONAL_LOCKS="0",
                NIX_CONFIG="accept-flake-config = false\n")


def run(*cmd, cwd="/", error="Commande refusée. Vérifier les outils et le magasin Nix.",
        timeout=120, data=None):
    result = sp.run([tool(cmd[0]), *cmd[1:]], cwd=cwd, input=data or b"",
                    stdout=sp.PIPE, stderr=sp.PIPE, env=environment(), timeout=timeout)
    if result.returncode and b"signature" in result.stderr.lower():
        raise SignatureRefused("Signature refusée par Nix. Consulter la procédure multi-utilisateur du guide Caches.")
    require(result.returncode == 0, error)
    return result.stdout


def git(repo, *args):
    return run("git", "--no-replace-objects", "-C", repo, "-c", "core.fsmonitor=false",
               "-c", "core.hooksPath=/dev/null", *args, error="Révision ou objet Git indisponible.")


def nix(*args, **kwargs):
    return run("nix", "--extra-experimental-features", "nix-command flakes", "--offline",
               "--option", "allow-import-from-derivation", "false", *args, **kwargs)


def revision(repo, requested):
    require(repo.is_dir() and (repo / ".git").exists()
            and Path(git(repo, "rev-parse", "--show-toplevel").decode().strip()) == repo,
            "Sélectionner la racine du clone Git.")
    rev = requested or git(repo, "rev-parse", "--verify", "HEAD").decode().strip()
    require(re.fullmatch(REV, rev), "Fournir le SHA complet d’un commit.")
    require(git(repo, "rev-parse", "--verify", rev + "^{commit}").decode().strip() == rev)
    return rev, digest(git(repo, "cat-file", "blob", rev + ":flake.lock"))


def snapshot(repo, rev, lock, dest):
    # Never evaluate local edits, Git hooks, submodules, links or ignored files.
    dest.mkdir()
    for entry in git(repo, "ls-tree", "-rz", "--full-tree", rev).split(b"\0"):
        if not entry:
            continue
        header, name = entry.split(b"\t", 1)
        mode, kind, oid = header.split()
        path = Path(name.decode())
        require(mode in (b"100644", b"100755") and kind == b"blob" and not path.is_absolute()
                and all(part.lower() not in ("..", ".git", ".gitmodules") for part in path.parts)
                and "\\" not in str(path), "Arbre Git non pris en charge.")
        target = dest / path
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as out:
            out.write(git(repo, "cat-file", "blob", oid.decode()))
        target.chmod(0o755 if mode == b"100755" else 0o644)
    require((dest / "flake.nix").is_file() and digest((dest / "flake.lock").read_bytes()) == lock)


def inspect_manifest(repo, filename):
    """Match provenance without executing the flake or reading the multi-GiB disk image."""
    file = regular(Path(filename))
    require(file.suffix == ".json" and file.stat().st_size <= 64 * 1024,
            "Sélectionner un manifeste JSON NixFlash.")
    raw = file.read_bytes()
    meta = json.loads(raw)
    require(meta["format_version"] == 1 and meta["builder"] == "nix"
            and re.fullmatch(HEX, meta["sha256"]) and type(meta["size_bytes"]) is int
            and 0 < meta["size_bytes"] < 2 ** 53 and re.fullmatch(REV, meta["source_revision"])
            and re.fullmatch(PROFILE, meta["profile_id"]), "Manifeste NixFlash incompatible.")
    rev, lock = revision(repo, meta["source_revision"])
    profiles = tomllib.loads(git(repo, "cat-file", "blob", rev + ":nixflash.toml").decode())
    matches = [p for p in profiles["profiles"] if p["id"] == meta["profile_id"]]
    require(lock == meta["lock_sha256"] and profiles["schema_version"] == 1 and len(matches) == 1
            and matches[0]["target_attribute"] == meta["target_attribute"]
            and matches[0]["architecture"] == meta["architecture"]
            and matches[0]["kind"] == meta["profile_kind"]
            and matches[0]["encoding"] == meta["encoding"],
            "Le verrou ou le profil de cet export diffère du commit.")
    return dict(revision=rev, profile=meta["profile_id"], lock_sha256=lock,
                fingerprint=digest(raw), bytes=meta["size_bytes"])


def resolve(repo, rev, lock, profile):
    require(re.fullmatch(PROFILE, profile), "Identifiant de profil non pris en charge.")
    with tempfile.TemporaryDirectory(prefix="nixflash-probe-") as tmp:
        source = Path(tmp) / "source"
        require(not source.is_relative_to(repo))
        snapshot(repo, rev, lock, source)
        manifest = tomllib.loads((source / "nixflash.toml").read_text())
        require(manifest["schema_version"] == 1 and
                sum(p["id"] == profile for p in manifest["profiles"]) == 1,
                "Profil absent de cette révision.")
        attr = f"path:.#nixosConfigurations.{profile}.config.system.build.toplevel.outPath"
        path = nix("eval", "--no-update-lock-file", "--no-write-lock-file", "--raw", attr,
                   cwd=source, timeout=600,
                   error="Évaluation hors ligne impossible. Vérifier les entrées verrouillées et le profil.").decode()
        require(re.fullmatch(STORE, path), "Chemin Nix inattendu.")
        return path


def measure(path):
    require(re.fullmatch(STORE, path))
    if not Path(path).exists():
        return {}
    raw = json.loads(nix("path-info", "--recursive", "--json", path,
                         error="Inventaire de la fermeture Nix indisponible."))
    # Nix 2.18 returns a list. Recent versions index records by store path.
    items = raw.items() if isinstance(raw, dict) else ((v["path"], v) for v in raw)
    sizes = {k: v["narSize"] for k, v in items}
    require(path in sizes and all(re.fullmatch(STORE, k) and type(n) is int and n >= 0
                                  for k, n in sizes.items()), "Inventaire Nix incomplet.")
    return sizes


def record(profile, rev, lock, path):
    require(re.fullmatch(PROFILE, profile) and re.fullmatch(REV, rev)
            and re.fullmatch(HEX, lock) and re.fullmatch(STORE, path))
    item = dict(profile=profile, revision=rev, lock_sha256=lock, path=path)
    return dict(item, id=digest(encode(item)))


def validate(item):
    require(item == record(item["profile"], item["revision"], item["lock_sha256"], item["path"]))
    return item


def summarize(rows, usage):
    counts = Counter(k for sizes in usage.values() for k in sizes)
    sizes = {k: n for group in usage.values() for k, n in group.items()}
    require(all(sizes[k] == n for group in usage.values() for k, n in group.items()),
            "Tailles NAR contradictoires. Actualiser le catalogue.")
    for row in rows:
        group = usage[row["id"]]
        row.update(present=bool(group), paths=len(group), bytes=sum(group.values()),
                   shared_bytes=sum(n for k, n in group.items() if counts[k] > 1),
                   exclusive_bytes=sum(n for k, n in group.items() if counts[k] == 1))
    return sum(sizes.values())


def compare(rows, usage, baseline, target):
    require(baseline != target and baseline in usage and target in usage,
            "Sélectionner deux versions distinctes du même catalogue.")
    by_id = {row["id"]: row for row in rows}
    left, right = by_id[baseline], by_id[target]
    require(left["profile"] == right["profile"], "Comparer deux versions du même profil.")
    a, b = usage[baseline], usage[target]
    require(a and b, "Restaurer les deux systèmes avant de les comparer.")
    common = a.keys() & b.keys()
    require(all(a[k] == b[k] for k in common), "Inventaires Nix incompatibles.")

    def group(keys, inventory):
        return dict(paths=sorted(keys), count=len(keys), bytes=sum(inventory[k] for k in keys))

    shared = group(common, a)
    return dict(baseline=baseline, target=target, lock_changed=left["lock_sha256"] != right["lock_sha256"],
                shared=shared, added=group(b.keys() - a.keys(), b), removed=group(a.keys() - b.keys(), a),
                delta_bytes=sum(b.values()) - sum(a.values()),
                reuse_fraction=shared["bytes"] / sum(b.values()) if sum(b.values()) else None,
                shared_path_fraction=len(common) / len(b))


def job_results(repo):
    """Match successful local exports only. History is optional and may predate these fields."""
    folder = Path.home() / ".local/share/nixflash/jobs-v1"
    if not folder.is_dir() or folder.resolve() != folder:
        return {}
    st = folder.stat()
    if st.st_uid != os.getuid() or st.st_mode & 0o077:
        return {}
    results = {}
    for file in folder.glob("*.json"):
        if not re.fullmatch(r"[a-f0-9]{32}", file.stem):
            continue
        try:
            st = regular(file).stat()
            if st.st_uid != os.getuid() or st.st_mode & 0o077 or st.st_nlink != 1 or st.st_size > 512 * 1024:
                continue
            job = json.loads(file.read_bytes())
            if job["id"] != file.stem or job["state"] != "succeeded" or job["path"] != str(repo):
                continue
            data = job["manifest"]
            key = (job["profile"], job["revision"], job["lock_sha256"])
            if key != (data["profile_id"], data["source_revision"], data["lock_sha256"]):
                continue
            stamp = job["started"]
            if type(stamp) is not int or not 0 <= stamp < 2 ** 40 or stamp <= results.get(key, {}).get("started", -1):
                continue
            observed = dict(started=stamp)
            seconds = (job.get("status") or {}).get("elapsed_secs")
            if type(seconds) is int and 0 <= seconds < 2 ** 53:
                observed["elapsed_secs"] = seconds
            size = data["size_bytes"]
            if type(size) is int and 0 < size < 2 ** 53:
                observed["image_bytes"] = size
            # Only stat already exported regular files. Never read or launch an image here.
            try:
                image = regular(Path(job["location"]["image_path"]))
                if image.stat().st_size == size:
                    observed["image_free_bytes"] = shutil.disk_usage(image.parent).free
            except (OSError, KeyError, TypeError, Refused, RuntimeError):
                pass
            results[key] = observed
        except (OSError, ValueError, TypeError, KeyError, AttributeError, Refused, RuntimeError):
            continue
    return results


def capacity(folder, estimate):
    require(shutil.disk_usage(folder).free > estimate + 64 * BLOCK,
            "Espace libre insuffisant pour l’opération et ses fichiers temporaires.")


def private_bytes(path):
    """No followed links, hard links, FIFOs or oversized secret material."""
    regular(path)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        st = os.fstat(source.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and st.st_nlink == 1
                and st.st_mode & 0o077 == 0 and 0 < st.st_size < 4096,
                "Fichier de clé privé requis (mode 0600, sans lien).")
        data = source.read(4096)
        require(len(data) == st.st_size)
        return data


def auth_key(data):
    lines = data.splitlines()
    require(lines and re.fullmatch(rb"# nixflash-auth-v1 [0-9a-f]{64}", lines[0])
            and len([line for line in lines if line and not line.startswith(b"#")]) == 1
            and any(line.startswith(b"AGE-SECRET-KEY-") for line in lines),
            "Clé de cache invalide ou incomplète.")
    return bytes.fromhex(lines[0].decode().split()[-1])


class Progress:
    """One opaque capability per request. No paths or credentials in progress files."""
    def __init__(self, folder, token=""):
        require(not token or re.fullmatch(HEX, token), "Identifiant de suivi invalide.")
        self.file = folder / ("progress-" + token) if token else None
        self.last = None

    def read(self):
        if not self.file or not self.file.exists():
            return {}
        return json.loads(private_bytes(self.file))

    def __call__(self, phase, complete=0, total=0):
        if not self.file:
            return
        now = time.monotonic()
        if self.last and self.last[0] == phase and complete < total and now - self.last[1] < .35:
            return
        if self.last is None:
            publish(self.file, encode(dict(phase=phase, complete=complete, total=total)))
            self.last = (phase, now)
            return
        self.last = (phase, now)
        with tempfile.NamedTemporaryFile(dir=self.file.parent, delete=False) as f:
            try:
                f.write(encode(dict(phase=phase, complete=complete, total=total)))
                f.flush()
                os.replace(f.name, self.file)
            finally:
                Path(f.name).unlink(missing_ok=True)

    def close(self):
        if self.file and self.last:
            self.file.unlink(missing_ok=True)


@contextlib.contextmanager
def operations_lock():
    """Exclude incompatible desktop and CLI builds before acquiring the cache lock."""
    directory = private(Path.home() / ".local/share/nixflash/jobs-v1")
    fd = os.open(directory / "active.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "r+") as handle:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid()
                and st.st_nlink == 1 and not st.st_mode & 0o077)
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Refused("Une construction ou une opération de cache est en cours.") from None
        yield


def inherited_lease(fd):
    # The Rust worker passes a duplicate of its open lock descriptor on stdin.
    # Require the correct inode and claim the same lock without a path-based bypass.
    file = private(Path.home() / ".local/share/nixflash/jobs-v1") / "active.lock"
    st = os.fstat(fd)
    require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o077
            and st.st_nlink == 1 and os.path.samestat(st, regular(file).stat()),
            "Verrou de construction absent ou non valide.")
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise Refused("Verrou de construction indisponible.") from None


def external_copy(source, folder, repo, progress):
    """Only copy the verified encrypted file. No key, staging cache or signing material."""
    require(folder.is_absolute() and folder.resolve(strict=True) == folder
            and folder.is_dir() and not folder.is_relative_to(repo)
            and not folder.is_relative_to(Path.home() / ".config/nixflash"),
            "Choisir un dossier distinct du clone et du dossier de clé.")
    expected_source = regular(source).stat()
    size = expected_source.st_size
    capacity(folder, size)
    # Exclusive publication on filesystems without hardlinks, including exchange drives.
    # An interrupted external file must be verified before use, as for any external copy.
    with contextlib.ExitStack() as context:
        reader = context.enter_context(os.fdopen(
            os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb"))
        st = os.fstat(reader.fileno())
        require(os.path.samestat(expected_source, st) and stat.S_ISREG(st.st_mode)
                and st.st_uid == os.getuid() and st.st_nlink == 1 and st.st_size == size
                and reader.read(len(MAGIC)) == MAGIC)
        reader.seek(0)
        dfd = os.open(folder, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
        context.callback(os.close, dfd)
        require(Path(f"/proc/self/fd/{dfd}").resolve() == folder)
        fd = os.open(source.name, os.O_NOFOLLOW | os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600, dir_fd=dfd)
        with os.fdopen(fd, "w+b") as output:
            expected = hashlib.sha256()
            while chunk := reader.read(BLOCK):
                output.write(chunk)
                expected.update(chunk)
                progress("copy", output.tell(), size)
            output.flush()
            os.fsync(output.fileno())
            output.seek(0)
            actual = hashlib.sha256()
            while chunk := output.read(BLOCK):
                actual.update(chunk)
                progress("readback", output.tell(), size)
            require(actual.digest() == expected.digest() and output.tell() == size)
            require(os.path.samestat(os.fstat(fd), os.stat(source.name, dir_fd=dfd, follow_symlinks=False)))
    return str(folder / source.name)


def system_executable(*paths):
    # Only conventional, administrator-controlled absolute paths. Never consult PATH.
    for path in paths:
        try:
            candidate = Path(path).resolve(strict=True)
            if not candidate.is_file() or not os.access(candidate, os.X_OK):
                continue
            for part in (candidate, *candidate.parents):
                st = part.lstat()
                sticky = stat.S_ISDIR(st.st_mode) and st.st_mode & stat.S_ISVTX
                if st.st_uid or stat.S_ISLNK(st.st_mode) or (st.st_mode & 0o022 and not sticky):
                    break
            else:
                return str(candidate)
        except (OSError, RuntimeError):
            continue
    raise Refused("Outil système sécurisé indisponible. Consulter le guide Caches.")


def authorized_import(folder, signer, path):
    # Only available following a failed ordinary import in this same invocation.
    # No shell, user script, GUI, ambient PATH or permanent Nix option is elevated.
    require(folder.resolve(strict=True) == folder and folder.name == "cache"
            and folder.is_relative_to(Path.home() / ".local/share/nixflash/cache-v1")
            and folder.is_dir() and folder.stat().st_uid == os.getuid()
            and not folder.stat().st_mode & 0o077
            and re.fullmatch(r"nixflash-[0-9a-f]{24}:[A-Za-z0-9+/]{43}=", signer)
            and re.fullmatch(STORE, path) and "?" not in path)
    pkexec = system_executable("/run/wrappers/bin/pkexec", "/usr/bin/pkexec")
    binary = system_executable("/run/current-system/sw/bin/nix", "/usr/bin/nix")
    command = [pkexec, "--disable-internal-agent", binary,
               "--extra-experimental-features", "nix-command", "--offline",
               "--option", "require-sigs", "true", "--option", "trusted-public-keys", signer,
               "--option", "substitute", "false", "copy", "--from", folder.as_uri(), path]
    result = sp.run(command, cwd="/", env={"PATH": SYSTEM, "LC_ALL": "C.UTF-8"},
                    stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=86400)
    require(result.returncode == 0, "Import administrateur refusé ou annulé.")


class Catalog:
    def __init__(self, repo, *, project_id=None):
        self.repo = repo
        home = Path.home()
        self.base = private(home / ".local/share/nixflash/cache-v1")
        token = digest(os.fsencode(repo)) if project_id is None else project_id
        require(re.fullmatch(HEX, token))
        self.directory = private(self.base / token)
        self.roots = private(self.directory / "roots")
        self.archives = private(self.directory / "archives")
        self.key = home / ".config/nixflash/cache.agekey"
        self.progress = Progress(self.directory)

    @contextlib.contextmanager
    def locked(self):
        with os.fdopen(os.open(self.base / "busy", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+") as fd:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Refused("Une autre opération de cache est en cours.") from None
            yield

    def read(self, token):
        require(re.fullmatch(HEX, token), "Identifiant de cache invalide.")
        file = regular(self.directory / (token + ".json"))
        require(file.stat().st_size < 4096)
        item = validate(json.loads(file.read_bytes()))
        require(item["id"] == token)
        return item

    def protected(self, item):
        root = self.roots / item["id"]
        if not root.is_symlink():
            require(not root.exists(), "Le chemin de protection est occupé.")
            return False
        require(str(root.readlink()) == item["path"], "La protection a changé. Vérification requise.")
        if not Path(item["path"]).exists():
            return False
        roots = run("nix-store", "--query", "--roots", item["path"]).splitlines()
        name = os.fsencode(root)
        return name in roots or name + b" -> " + os.fsencode(item["path"]) in roots

    def pin(self, item):
        validate(item)
        path, token = item["path"], item["id"]
        require(measure(path), "Système absent du store. Restaurer l’archive ou reconstruire.")
        meta = self.directory / (token + ".json")
        if meta.exists():
            require(self.read(token) == item)
        else:
            publish(meta, encode(item))
        if not self.protected(item):
            run("nix-store", "--option", "substitute", "false", "--add-root", self.roots / token,
                "--realise", path, error="Nix n’a pas enregistré la protection.")
        require(self.protected(item) and Path(path).exists(), "Protection à contrôler.")

    def release(self, item, confirm):
        require(confirm == item["id"][:8] and self.protected(item),
                "Confirmer le début de l’identifiant d’une protection active.")
        (self.roots / item["id"]).unlink()

    def inventory(self, pair=None):
        rows, usage, archives, measured = [], {}, [], {}
        jobs = job_results(self.repo)
        for file in sorted(self.directory.glob("*.json")):
            item = self.read(file.stem)
            path = item["path"]
            if path not in measured:
                measured[path] = measure(path)
            usage[item["id"]] = measured[path]
            row = dict(item, protected=self.protected(item), registered=int(file.stat().st_mtime))
            row.update(jobs.get((item["profile"], item["revision"], item["lock_sha256"]), {}))
            rows.append(row)
        for file in sorted(self.archives.glob("*.nfc"), reverse=True):
            token = file.name.split("-")[-1][:-4]
            if token not in usage or file.is_symlink() or not file.is_file():
                continue
            item = self.read(token)
            archives.append(dict(file=str(file), bytes=file.stat().st_size, id=token,
                                 profile=item["profile"], revision=item["revision"]))
        rows.sort(key=lambda row: row["registered"], reverse=True)
        total = summarize(rows, usage)
        for row in rows:
            own = [a for a in archives if a["id"] == row["id"]]
            if own:
                row["archive_bytes"] = own[0]["bytes"]
        result = dict(entries=rows, total_bytes=total, archives=archives,
                      shared_bytes=total - sum(r["exclusive_bytes"] for r in rows),
                      free_bytes=shutil.disk_usage("/nix/store").free,
                      archive_free_bytes=shutil.disk_usage(self.archives).free,
                      key_state=self.key_state(), key_path=str(self.key), archive_dir=str(self.archives))
        if pair:
            result["comparison"] = compare(rows, usage, *pair)
        return result

    def has_backups(self):
        return any(path for path in self.base.glob("*/archives/*.nfc")
                   if path.is_file() and path.resolve() == path)

    def key_state(self):
        if not os.path.lexists(self.key):
            if os.path.lexists(self.base / "key-id"):
                return "missing"
            return "recover" if self.has_backups() else "new"
        try:
            self.keys()
            return "ready" if (self.base / "key-id").exists() else "unbound"
        except (OSError, ValueError, Refused, RuntimeError):
            return "invalid"

    def recover_key(self, filename, archive, confirm, install):
        # The desktop only sees a confirmation token, never the secret or its marker.
        marker = self.base / "key-id"
        require(not os.path.lexists(self.key), "Une clé existe déjà. Aucun remplacement autorisé.")
        content = private_bytes(Path(filename))
        secret = auth_key(content)
        require(re.fullmatch(rb"age1[a-z0-9]+", run("age-keygen", "-y", data=content).strip()),
                "Identité age non valide.")
        evidence = digest(content)
        if os.path.lexists(marker):
            require(hmac.compare_digest(private_bytes(marker), evidence.encode()),
                    "La clé de sauvegarde ne correspond pas à key-id.")
            source = "marker"
        else:
            require(archive.endswith(".nfc"), "Sans key-id, sélectionner aussi une archive de confiance.")
            # A new account has no reference. Prove possession by fully authenticating
            # and decrypting the selected archive with a temporary private key copy.
            with tempfile.TemporaryDirectory(dir=self.directory) as tmp:
                original = self.key
                try:
                    self.key = Path(tmp) / "candidate"
                    publish(self.key, content)
                    _, _, fingerprint, _ = self.open_archive(Path(archive), Path(tmp) / "test", "", False)
                finally:
                    self.key = original
            source = "archive:" + fingerprint
        proof = hmac.new(secret, encode(["key-recovery", filename, evidence, source]), "sha256").hexdigest()
        if install:
            require(re.fullmatch(HEX, confirm) and hmac.compare_digest(proof, confirm),
                    "La clé ou la preuve de vérification a changé.")
            private(self.key.parent)
            if not os.path.lexists(marker):
                publish(marker, evidence.encode())
            publish(self.key, content)
            require(self.key_state() == "ready", "Contrôler la clé restaurée et key-id.")
            return {}
        return dict(key_proof=proof, key_evidence=source.split(":")[0])

    def keys(self, create=False):
        marker = self.base / "key-id"
        if create and not self.key.exists():
            require(not os.path.lexists(marker) and not os.path.lexists(self.key) and not self.has_backups(),
                    "Clé absente. Restaurer la clé sauvegardée avant de continuer.")
            private(self.key.parent)
            identity = run("age-keygen")
            require(b"AGE-SECRET-KEY-" in identity)
            publish(self.key, b"# nixflash-auth-v1 " + secrets.token_hex(32).encode() + b"\n" + identity)
        require(self.key.exists(), "Clé de cache absente. Restaurer la sauvegarde séparée.")
        content = private_bytes(self.key)
        secret = auth_key(content)
        if os.path.lexists(marker):
            require(hmac.compare_digest(private_bytes(marker), digest(content).encode()),
                    "Clé de cache différente de l’original.")
        elif create:
            recipient = run("age-keygen", "-y", data=content).decode().strip()
            require(re.fullmatch("age1[a-z0-9]+", recipient), "Identité age incompatible.")
            publish(marker, digest(content).encode())
        return secret

    def archive(self, item):
        require(self.protected(item), "Protéger cette version avant de l’archiver.")
        self.progress("measure")
        sizes = measure(item["path"])
        require(sizes, "Système absent du store.")
        total = sum(sizes.values())
        capacity(self.archives, total * 2)
        self.keys(create=True)
        name = f"{time.time_ns()}-{item['id']}.nfc"
        with tempfile.TemporaryDirectory(dir=self.archives) as tmp:
            directory = Path(tmp)
            meta = self.signed_cache(directory, item, sizes)
            target = self.seal_archive(directory, meta)
            final = self.archives / name
            os.link(target, final)
            return str(final)

    def signed_cache(self, directory, item, sizes):
        """Create a self-contained Nix cache. Only public signature material survives."""
        cache = directory / "cache"
        cache.mkdir()
        # The signed binary cache is authenticated inside the encrypted envelope.
        # Only the one-use public key is retained. It is never configured globally.
        secret = directory / "signing.key"
        public = directory / "signing.pub"
        key_name = "nixflash-" + secrets.token_hex(12)
        run("nix-store", "--generate-binary-cache-key", key_name, secret, public)
        signing_key = public.read_text().strip()
        uri = cache.as_uri() + "?compression=zstd&secret-key=" + secret.as_uri()[7:]
        self.progress("compress")
        nix("copy", "--to", uri, item["path"],
            timeout=86400, error="Export Nix interrompu. Contrôler l’espace disponible.")
        secret.unlink()
        files = sorted(f for f in cache.rglob("*") if not f.is_dir())
        require(all("Sig: " + key_name + ":" in f.read_text() for f in cache.glob("*.narinfo")),
                "Le cache produit ne contient pas les signatures requises.")
        require(len(list(cache.glob("*.narinfo"))) == len(sizes), "Export Nix incomplet.")
        meta = dict(format=1, entry=item, sizes=sizes, files={}, signing_key=signing_key)
        for index, file in enumerate(files):
            self.progress("hash", index, len(files))
            rel = str(file.relative_to(cache))
            require(cache_name(rel) and regular(file), "Fichier de cache inattendu.")
            meta["files"][rel] = [file.stat().st_size, hashfile(file)]
        return meta

    def seal_archive(self, directory, meta, *, check_revision=True):
        """Produce and read back a legacy v1 envelope around a measured signed closure."""
        cache = directory / "cache"
        files = [cache / name for name in sorted(meta["files"])]
        require(all(cache_name(name) and regular(cache / name) for name in meta["files"]))
        mac_key = self.keys()
        recipient = run("age-keygen", "-y", self.key).decode().strip()
        require(re.fullmatch("age1[a-z0-9]+", recipient), "Identité age incompatible.")
        manifest = directory / "catalog.json"
        manifest.write_bytes(encode(meta))
        target = directory / "snapshot"
        with target.open("x+b") as output:
            output.write(MAGIC + bytes(32))
            output.flush()
            with stream(["age", "-r", recipient], stdout=output, stdin=sp.PIPE) as age:
                with tarfile.open(fileobj=age.stdin, mode="w|", format=tarfile.GNU_FORMAT) as tar:
                    tar.add(manifest, "catalog.json", recursive=False)
                    for index, file in enumerate(files):
                        self.progress("encrypt", index, len(files))
                        tar.add(file, str(file.relative_to(cache)), recursive=False)
                age.stdin.close()
            output.seek(len(MAGIC) + 32)
            self.progress("seal")
            tag = authenticate(output, mac_key)
            output.seek(len(MAGIC))
            output.write(tag)
            output.flush()
            os.fsync(output.fileno())
        # The compressed staging cache is no longer needed during verification.
        shutil.rmtree(cache)
        self.open_archive(target, directory / "check", "", False, check_revision=check_revision)
        return target

    def import_system(self, cache, item, sizes, signer, *, admin=False):
        if not Path(item["path"]).exists():
            capacity(Path("/nix/store"), sum(sizes.values()))
            self.progress("import")
            try:
                nix("--extra-trusted-public-keys", signer, "copy", "--from", cache.as_uri(),
                    item["path"], timeout=86400,
                    error="Import refusé. Vérifier la confiance du démon Nix et l’espace libre (guide Caches).")
            except SignatureRefused:
                if not admin:
                    raise
                self.progress("authorize")
                authorized_import(cache, signer, item["path"])
        self.progress("measure")
        require(measure(item["path"]) == sizes, "Fermeture restaurée différente de l’archive.")
        self.pin(item)

    def open_archive(self, file, work, confirm, materialize, *, check_revision=True):
        mac_key = self.keys()
        regular(file)
        capacity(work.parent, file.stat().st_size * (2 if materialize else 1))
        work.mkdir()
        # Verify an immutable private copy before any decoding or import.
        with tempfile.TemporaryFile(dir=work) as frozen:
            with file.open("rb") as source:
                require(source.read(len(MAGIC)) == MAGIC, "Format d’archive inconnu.")
                tag = source.read(32)
                actual = authenticate(source, mac_key, frozen, self.progress)
            require(hmac.compare_digest(tag, actual), "Archive altérée ou autre clé de sauvegarde.")
            frozen.seek(0)
            fingerprint = hashlib.sha256(MAGIC + tag)
            while chunk := frozen.read(BLOCK):
                fingerprint.update(chunk)
            fingerprint = fingerprint.hexdigest()
            require(not confirm or hmac.compare_digest(confirm, fingerprint),
                    "Le fichier a changé depuis sa vérification.")
            frozen.seek(0)
            with stream(["age", "-d", "-i", self.key], stdin=frozen, stdout=sp.PIPE) as age:
                with tarfile.open(fileobj=age.stdout, mode="r|") as tar:
                    meta = unpack(tar, work, materialize, self.progress)
                while age.stdout.read(BLOCK):
                    pass
        item = meta["entry"]
        if check_revision:
            _, lock = revision(self.repo, item["revision"])
            require(lock == item["lock_sha256"], "Révision de l’archive incompatible avec ce projet.")
        return item, meta["sizes"], fingerprint, meta["signing_key"]

    def recover(self, action, filename, confirm):
        file = Path(filename)
        require(file.suffix == ".nfc" and str(file) == filename, "Indiquer le fichier .nfc complet.")
        importing = action in ("restore", "restore_admin", "unpack")
        if importing:
            require(re.fullmatch(HEX, confirm), "Vérifier cette archive avant la restauration.")
        with tempfile.TemporaryDirectory(dir=self.directory) as tmp:
            cache = Path(tmp) / "cache"
            item, sizes, fingerprint, signer = self.open_archive(file, cache, confirm, importing)
            summary = dict(fingerprint=fingerprint, verified=dict(
                id=item["id"], profile=item["profile"], revision=item["revision"],
                bytes=sum(sizes.values())))
            if action == "unpack":
                destination = self.directory / ("verified-" + secrets.token_hex(12))
                cache.rename(destination)
                return dict(summary, cache_uri=destination.as_uri(), path=item["path"], signing_key=signer)
            if action in ("restore", "restore_admin"):
                self.import_system(cache, item, sizes, signer, admin=action == "restore_admin")
                summary["info"] = "Système restauré, mesuré et protégé."
            return summary


def cache_name(name):
    return re.fullmatch(r"(?:nix-cache-info|[a-z0-9]{32}\.narinfo|nar/[a-z0-9]+\.nar(?:\.[a-z0-9]+)?)", name)


def hashfile(file):
    sha = hashlib.sha256()
    with file.open("rb") as source:
        while chunk := source.read(BLOCK):
            sha.update(chunk)
    return sha.hexdigest()


def authenticate(source, key, copy=None, progress=None):
    mac = hmac.new(key, MAGIC, "sha256")
    length = os.fstat(source.fileno()).st_size if progress else 0
    while chunk := source.read(BLOCK):
        if progress:
            progress("authenticate", source.tell(), length)
        mac.update(chunk)
        if copy is not None:
            copy.write(chunk)
    return mac.digest()


@contextlib.contextmanager
def stream(command, **redirects):
    with sp.Popen([tool(command[0]), *command[1:]], cwd="/", env=environment(),
                  stderr=sp.DEVNULL, **redirects) as proc:
        try:
            yield proc
            require(proc.wait(timeout=120) == 0, "Échec de chiffrement ou déchiffrement age.")
        finally:
            if proc.poll() is None:
                proc.kill()


def unpack(tar, directory, write, progress=None):
    header = tar.next()
    require(header and header.name == "catalog.json" and header.isreg()
            and 0 < header.size <= 32 * BLOCK, "Manifeste absent ou trop grand.")
    meta = json.loads(tar.extractfile(header).read())
    require(meta["format"] == 1 and re.fullmatch(r"nixflash-[0-9a-f]{24}:[A-Za-z0-9+/]{43}=", meta["signing_key"]))
    item, sizes, files = validate(meta["entry"]), meta["sizes"], meta["files"]
    require(item["path"] in sizes and all(re.fullmatch(STORE, path)
            and type(size) is int and size >= 0 for path, size in sizes.items()))
    expected = {p.split("/")[3][:32] + ".narinfo" for p in sizes}
    require(expected == {p for p in files if p.endswith(".narinfo")} and "nix-cache-info" in files)
    remaining = set(files)
    while member := tar.next():
        name = member.name
        require(member.isreg() and name in remaining and cache_name(name)
                and files[name][0] == member.size, "Entrée non admise dans l’archive.")
        remaining.remove(name)
        if progress:
            progress("unpack" if write else "verify", len(files) - len(remaining) - 1, len(files))
        target = directory / name
        if write:
            target.parent.mkdir(exist_ok=True)
        sha = hashlib.sha256()
        with tar.extractfile(member) as source, (
                target.open("xb") if write else contextlib.nullcontext()) as out:
            while chunk := source.read(BLOCK):
                sha.update(chunk)
                if write:
                    out.write(chunk)
        require(sha.hexdigest() == files[name][1], "Empreinte de composant incorrecte.")
    require(not remaining, "Composants absents de l’archive.")
    return meta


def execute(args):
    require(sys.platform.startswith("linux") and os.geteuid() != 0,
            "Utiliser un compte Linux ordinaire, sans sudo.")
    os.umask(0o077)
    repo = Path(args.project).expanduser().resolve(strict=True)
    rev, lock = revision(repo, args.revision)
    if args.desktop:
        require(args.action != "unpack" and rev == revision(repo, "")[0] and args.lock == lock,
                "Révision modifiée. Reprendre l’inspection.")
    require(not (Path.home() / ".local/share/nixflash").is_relative_to(repo)
            and not (Path.home() / ".config/nixflash").is_relative_to(repo),
            "Choisir un dépôt distinct des caches.")
    catalog = Catalog(repo)
    if args.action == "progress":
        require(args.target)
        return Progress(catalog.directory, args.target).read()
    # The post-build worker already owns the build lease in its parent.
    post_build = args.action == "archive_build" and args.desktop
    if post_build:
        inherited_lease(0)
    exclusive = args.action not in ("list", "inspect_manifest", "compare", "verify", "check_key") and not post_build
    with contextlib.ExitStack() as stack:
        if exclusive:
            stack.enter_context(operations_lock())
        stack.enter_context(catalog.locked())
        action, extra = args.action, {}
        if action in ("archive", "verify", "restore", "restore_admin") and args.target:
            catalog.progress = Progress(catalog.directory, args.target)
            stack.callback(catalog.progress.close)
            catalog.progress("measure")
        if action == "compare":
            return catalog.inventory((args.id, args.target))
        if action in ("check_key", "restore_key"):
            extra = catalog.recover_key(args.file, args.target, args.confirm, action == "restore_key")
            return dict(catalog.inventory(), **extra)
        if action == "inspect_manifest":
            extra["origin"] = inspect_manifest(repo, args.file)
        elif action in ("probe", "protect", "archive_build"):
            if action == "archive_build":
                require(args.desktop and args.profile and not args.file)
            if args.file:
                origin = inspect_manifest(repo, args.file)
                require(not args.profile or args.profile == origin["profile"])
                require(args.confirm == origin["fingerprint"],
                        "Vérifier le manifeste et confirmer son empreinte avant l’évaluation.")
                rev, lock, args.profile = origin["revision"], origin["lock_sha256"], origin["profile"]
            path = resolve(repo, rev, lock, args.profile)
            item = record(args.profile, rev, lock, path)
            sizes = measure(path)
            extra["probe"] = dict(path=path, present=bool(sizes), bytes=sum(sizes.values()),
                                  paths=len(sizes), revision=rev, id=item["id"])
            if action in ("protect", "archive_build"):
                if action == "archive_build":
                    require(revision(repo, "") == (rev, lock), "Révision modifiée. Reprendre l’inspection.")
                catalog.pin(item)
                if action == "archive_build":
                    return dict(archive=catalog.archive(item))
                extra["info"] = "Protection enregistrée."
        elif action in ("pin", "release", "archive"):
            item = catalog.read(args.id)
            if action == "pin":
                catalog.pin(item)
            elif action == "release":
                catalog.release(item, args.confirm)
            else:
                extra["created"] = catalog.archive(item)
                if args.file:
                    try:
                        extra["copied"] = external_copy(Path(extra["created"]), Path(args.file),
                                                        repo, catalog.progress)
                    except (Refused, OSError, RuntimeError):
                        extra["copy_failed"] = True
                extra["info"] = "Archive chiffrée et relue. Sauvegarder la clé séparément."
        elif action != "list":
            extra = catalog.recover(action, args.file, args.confirm)
        return dict(catalog.inventory(), **extra)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=ACTIONS)
    parser.add_argument("--project", required=True, help="Local Git repository")
    parser.add_argument("--profile", default="")
    parser.add_argument("--revision", default="", help="Exact Git commit, default HEAD")
    parser.add_argument("--id", default="", help="Full cache identifier")
    parser.add_argument("--file", "--manifest", "--destination", default="",
                        help="Absolute archive, manifest, backup key or external archive directory")
    parser.add_argument("--target", default="", help="Comparison target ID or archive for a new key store")
    parser.add_argument("--confirm", default="", help="Release prefix or verified file fingerprint")
    parser.add_argument("--desktop", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--lock", default="", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        answer = execute(args)
    except SignatureRefused as exc:
        answer = {"error": str(exc), "code": "signature"}
    except Refused as exc:
        answer = {"error": str(exc)}
    except (OSError, ValueError, TypeError, IndexError, KeyError, AttributeError,
            RuntimeError, tarfile.TarError, sp.SubprocessError, EOFError):
        answer = {"error": "Opération interrompue. Vérifier les fichiers, outils, droits et espace libre."}
    print(json.dumps(answer, ensure_ascii=True, indent=None if args.desktop else 2))
    return int("error" in answer)


if __name__ == "__main__":
    sys.exit(main())
