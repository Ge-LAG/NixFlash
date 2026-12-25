"""Check the public planning files and regenerate their reader-facing index."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "docs/TRAVAUX.md"
MILESTONES = [
    ("Faisabilité", 1, 4),
    ("Export", 5, 10),
    ("Simulation", 11, 15),
    ("Carte microSD", 16, 20),
    ("Clé d’installation", 21, 25),
    ("Candidat Linux", 26, 26),
]
KINDS = {"deliver": "Livraison", "research": "Étude", "prototype": "Maquette",
         "task": "Opération", "decide": "Décision"}
RISKS = {"high": "élevé", "normal": "normal", "low": "faible"}
STATES = {"open": "à traiter", "claimed": "en cours", "built": "à vérifier",
          "resolved": "terminé", "dropped": "écarté"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read(path):
    return (ROOT / path).read_text(encoding="utf-8-sig")


def validate(tickets, promises):
    by_id = {t["id"]: t for t in tickets}
    require(len(by_id) == len(tickets), "Identifiant en double")
    mentioned = set()
    for key, t in by_id.items():
        require(re.fullmatch(r"T-\d{3,}", key), f"{key} — identifiant incorrect")
        require(t["title"].strip() and t["detail"].strip(), f"{key} — description absente")
        require(t["criteria"] and all(c.strip() for c in t["criteria"]), f"{key} — critère absent")
        require(set(t["serves"]) <= promises, f"{key} — promesse inconnue")
        require(set(t["blocked_by"]) <= set(by_id), f"{key} — dépendance inconnue")
        if t["type"] == "deliver":
            require(t["risk"] in RISKS, f"{key} — risque inconnu")
        if t["status"] != "dropped":
            mentioned.update(t["serves"])
    require(promises == mentioned, f"Promesses sans travail associé {sorted(promises - mentioned)}")
    seen, active = set(), set()

    def visit(key):
        require(key not in active, f"{key} — cycle de dépendances")
        if key in seen:
            return
        active.add(key)
        for previous in by_id[key]["blocked_by"]:
            visit(previous)
        active.remove(key)
        seen.add(key)

    for key in by_id:
        visit(key)
    return by_id


def render(by_id):
    lines = ["# Travaux de NixFlash", "",
             "Vue générée depuis la [carte du projet](../.method/map.json). "
             "Les critères décrivent des vérifications à effectuer. "
             "Voir le [plan](../ROADMAP.md) et le [protocole](VALIDATION.md).", ""]
    listed = set()
    groups = []
    for i, (name, start, end) in enumerate(MILESTONES):
        keys = [f"T-{n:03}" for n in range(start, end + 1)]
        groups.append((f"M{i} · {name}", keys))
        listed.update(keys)
    extra = sorted(set(by_id) - listed)
    if extra:
        groups.append(("Travaux ajoutés", extra))
    for section, keys in groups:
        anchor = section.split(" ")[0].lower()
        lines.extend([f'<a id="{anchor}"></a>', "", f"## {section}", ""])
        for key in keys:
            t = by_id[key]
            info = [KINDS[t["type"]], STATES[t["status"]]]
            if "risk" in t:
                info.append("risque " + RISKS[t["risk"]])
            info.extend(t["serves"])
            lines += [f'<a id="{key.lower()}"></a>', "", f"### {key} · {t['title']}", "",
                      " · ".join(info), "", t["detail"], ""]
            if t["blocked_by"]:
                links = [f"[{s}](#{s.lower()})" for s in t["blocked_by"]]
                lines += ["Dépend de " + ", ".join(links) + ".", ""]
            lines.extend("- " + re.sub(r"^A[0-9]+ ", "", c) for c in t["criteria"])
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def check_links():
    for path in [*ROOT.glob("*.md"), *(ROOT / "docs").rglob("*.md")]:
        for dest in re.findall(r"\]\(([^)]+)\)", read(path)):
            if dest.startswith(("https://", "http://", "mailto:")):
                continue
            name, _, anchor = dest.partition("#")
            target = (path.parent / unquote(name)).resolve() if name else path
            require(target.is_relative_to(ROOT) and target.is_file(), f"{path.name} — lien absent {dest}")
            if anchor and target == INDEX:
                require(f'id="{anchor}"' in read(target), f"{path.name} — section absente {dest}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ecrire", action="store_true", help="Régénérer docs/TRAVAUX.md")
    args = parser.parse_args()
    state = json.loads(read(".method/project.json"))
    require(state["name"] == "NixFlash" and not state["template"], "Projet non initialisé")
    vision = read("Vision.md")
    require("À_COMPLÉTER" not in vision, "Vision incomplète")
    ids = re.findall(r"^([RP]\d+)\.", vision, flags=re.MULTILINE)
    require(ids and len(ids) == len(set(ids)), "Promesses absentes ou en double")
    data = json.loads(read(".method/map.json"))
    by_id = validate(data["tickets"], set(ids))
    expected = render(by_id)
    if args.ecrire:
        INDEX.write_text(expected, encoding="utf-8", newline="\n")
    require(read(INDEX) == expected, "Index périmé. Relancer avec --ecrire.")
    check_links()
    print(f"Plan cohérent • {len(by_id)} travaux • {len(ids)} repères • liens locaux valides")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, TypeError) as err:
        sys.exit(f"Contrôle interrompu — {err}")
