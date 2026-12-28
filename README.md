# NixFlash

**Préparer son système NixOS depuis une configuration déclarative.** NixFlash est un utilitaire de bureau et une CLI qui construisent une image, vérifient ses octets et préparent une carte ou une clé d’installation.

> **26 décembre 2026 • Préparation Raspberry Pi 5.** NixFlash peut construire le profil d’un clone Git local, exporter l’image brute, la relire et la proposer à Raspberry Pi Imager. Imager gère le choix de la carte, l’effacement et la vérification physique. Le moteur d’écriture interne reste limité aux fichiers virtuels. La qualification sur matériel reste à faire.

| Je veux… | Support préparé | Où fonctionnera NixOS ? |
| --- | --- | --- |
| Conserver une image pour plus tard | Fichier image brut et manifeste SHA-256 | Sur le support qui recevra l’image |
| Équiper un Raspberry Pi 5 | microSD avec le système complet | Directement sur la carte |
| Réinstaller un PC UEFI | Clé USB contenant l’installateur et le système choisi | Sur un autre disque, choisi depuis le PC |

## Retrouver ou sauvegarder une compilation

Sur NixOS, lancer le bureau depuis le clone de NixFlash en utilisateur ordinaire.

```bash
bash scripts/desktop.sh
```

Inspecter le clone du système et vérifier sa révision. Après accord, ouvrir **Caches du projet**. Dans **Systèmes**, choisir le profil actuel ou le manifeste JSON d’un ancien export. Vérifier la présence du système puis le protéger. Dans **Archives**, vérifier et restaurer les sauvegardes chiffrées. La première archive crée une clé privée à sauvegarder séparément.

Le [guide des caches](docs/CACHES.md) explique la mesure des dépendances communes, les protections contre le nettoyage, la restauration sur NixOS multi-utilisateur et les commandes équivalentes. Les mêmes fonctions sont accessibles avec `bash scripts/cache.sh --help` sans compiler le bureau.

## Préparer une microSD depuis un clone local

Sur NixOS, depuis le clone de NixFlash, commencer par inspecter un projet propre contenant `flake.nix`, `flake.lock`, ses modules et `nixflash.toml`. Le premier lancement compile la CLI. Le mode inspection n’évalue pas le projet cible.

```bash
bash scripts/pi.sh "$HOME/DEV/mon-pi" --profile pi5 --inspect
```

Le [guide Raspberry Pi](docs/PI.md) décrit le contrat du flake, le lancement de l’interface native, la construction et le passage à Imager avec `--imager`. Le [bilan technique](docs/AUDIT.md) distingue les contrôles automatiques des essais restant à faire.

Après une modification, la CLI Pi propose `--plan` pour estimer le travail restant. Dans la fenêtre locale, cocher « Conserver le système pour les prochaines images » pour protéger le système dans le magasin Nix. Cette case correspond à `--incremental` dans la CLI. Le [guide de reconstruction](docs/PI.md#reconstruction) détaille les prérequis, le coût en espace et la libération du cache.

Le [tableau de bord](docs/SUIVI.md) indique l’étape, la durée, le travail annoncé par Nix et les mesures de l’ordinateur qui construit l’image. Il apparaît dans la fenêtre native et dans le terminal. Le mode Éco temporaire et la notification de fin sont facultatifs. Aucune mesure n’est jointe à l’image.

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
