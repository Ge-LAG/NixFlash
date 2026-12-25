# NixFlash

**Préparer son système NixOS depuis une configuration déclarative.** NixFlash est un utilitaire de bureau et une CLI qui construisent une image, vérifient ses octets et préparent une carte ou une clé d’installation.

> **État du projet • MVP virtuel 0.1.0, 25 décembre 2026.** Le moteur Rust, la CLI et l’interface Tauri/React sont fonctionnels sur images synthétiques et disques virtuels. Ce n’est pas une version de production : aucune construction Nix réelle, aucun démarrage matériel et aucune écriture sur support physique n’ont été validés. Voir les [preuves et limites](docs/MVP.md).

| Je veux… | Support préparé | Où fonctionnera NixOS ? |
| --- | --- | --- |
| Conserver une image pour plus tard | Fichier image brut et manifeste SHA-256 | Sur le support qui recevra l’image |
| Équiper un Raspberry Pi 5 | microSD avec le système complet | Directement sur la carte |
| Réinstaller un PC UEFI | Clé USB contenant l’installateur et le système choisi | Sur un autre disque, choisi depuis le PC |

## Essayer le MVP sans Nix et sans périphérique

Prérequis : Rust, Node.js 22, Git et Python 3.10+. La démonstration ne demande ni Nix, ni QEMU, ni droits administrateur.

```bash
out="$(mktemp -d)"
cargo run -p nixflash-cli -- demo "$out"
```

La commande exporte une image synthétique marquée `NOT BOOTABLE`, son manifeste, puis effectue une copie relue et une installation simulée sur des fichiers `.virtual`. Elle affiche `simulation=true` et `reboot_observed=false`. Le répertoire doit être nouveau : aucune destination existante n’est écrasée.

## Contrôles

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
npm ci
npm run check
npm test
npm run build
python scripts/verifier_plan.py
python -m unittest discover -s tests -v
git diff --check
```

La fenêtre native utilise Tauri 2 avec la feature Rust `desktop`. Ses bibliothèques système Linux sont documentées dans [docs/MVP.md](docs/MVP.md#limites-et-preuves-non-acquises). Le moteur desktop est testable sans GTK :

```bash
cargo test -p nixflash-desktop
```

## Se repérer

- [Vision du produit](Vision.md) — fondations validées et résultats attendus.
- [Décisions structurantes](docs/DECISIONS.md) — arbitrages du responsable produit.
- [Preuves du MVP](docs/MVP.md) — fonctions démontrées, commandes et limites.
- [Plan de développement](ROADMAP.md) — jalons et critères de passage.
- [Travaux détaillés](docs/TRAVAUX.md) — dépendances et critères d’acceptation.
- [Architecture](docs/ARCHITECTURE.md) — frontières du moteur et modèle de confiance.
- [Protocole de validation](docs/VALIDATION.md) — scénarios de refus et qualification matérielle future.
- [Contribuer](CONTRIBUTING.md) — contrôles locaux et gestion du suivi.

Les exemples et rapports publiés doivent rester anonymes. Ne jamais joindre de configuration personnelle, de jeton, d’image de support ou de journal brut. Aucune écriture sur un support physique n’est autorisée sans décision explicite du responsable produit présent devant la machine.
