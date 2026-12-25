"""Raccorder un kit local de maintenance à un clone déjà initialisé."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
KIT = ROOT / ".method"
VERSION = "9.1.0"
DIGEST = "958662f91c7f4113eb8b2f15afe1fe48cc4c215bec55cf7be734989bf489c99b"
DIRECTORIES = ("docs", "roles", "skills", "templates", "tests", "tools")
FILES = ("START.md", "models.json", "harnesses.json", ".gitignore", ".gitattributes")


def read_kit(source):
    paths = [source / name for name in FILES]
    for name in DIRECTORIES:
        directory = source / name
        if directory.is_symlink() or not directory.is_dir():
            raise ValueError(f"Dossier du kit manquant ou symbolique — {name}")
        for path in directory.rglob("*"):
            if path.is_symlink():
                raise ValueError("Lien symbolique refusé dans le kit")
            if path.is_file() and "__pycache__" not in path.parts and path.suffix != ".pyc":
                paths.append(path)
    content = {}
    for path in paths:
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Fichier absent ou symbolique — {path.name}")
        content[path.relative_to(source).as_posix()] = path.read_bytes().replace(b"\r\n", b"\n")
    digest = hashlib.sha256()
    for name, data in sorted(content.items()):
        digest.update(name.encode() + b"\0" + hashlib.sha256(data).digest())
    if digest.hexdigest() != DIGEST:
        raise ValueError("Kit différent de la version attendue. Aucune copie.")
    return content


def install(source, dest):
    if dest.is_symlink() or not dest.is_dir():
        raise ValueError("État NixFlash absent ou symbolique")
    state = json.loads((dest / "project.json").read_text(encoding="utf-8"))
    if state["name"] != "NixFlash" or state["method_version"] != VERSION or state["template"]:
        raise ValueError("Version ou projet inattendu")
    missing = {}
    for name, data in read_kit(source).items():
        target = dest / name
        if target.is_symlink() or target.resolve() != dest.resolve() / name:
            raise ValueError(f"Chemin de destination symbolique — {name}")
        if target.exists():
            if target.read_bytes().replace(b"\r\n", b"\n") != data:
                raise ValueError(f"Fichier local différent, copie annulée — {name}")
        else:
            missing[target] = data
    for target, data in missing.items():
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as stream:
            stream.write(data)
    return len(missing)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kit", type=Path, help="Dossier local du modèle de maintenance 9.1.0")
    try:
        count = install(parser.parse_args().kit.resolve(strict=True), KIT)
    except (OSError, KeyError, ValueError) as err:
        sys.exit(f"Installation interrompue — {err}")
    print(f"Method_dev {VERSION} • {count} fichiers ajoutés • état conservé")
