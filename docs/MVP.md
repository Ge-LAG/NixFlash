# MVP virtuel 0.1.0 — preuves et limites

**Révision de référence : branche `vibe/nixflash-mvp-a0cbf6`, 25 décembre 2026.** Ce document distingue les résultats réellement exécutés des fonctions seulement implémentées ou non vérifiées. Il ne vaut ni qualification matérielle ni autorisation d’écriture.

## Résultat démontré

Le parcours suivant fonctionne sur des fichiers temporaires, sans Nix, sans QEMU et sans périphérique :

1. inspection d’un projet Git local sans évaluation de la flake ;
2. consentement lié à la révision et à l’empreinte du verrou ;
3. construction d’une image synthétique explicitement `NOT BOOTABLE` ;
4. export brut avec manifeste SHA-256 et vérification indépendante ;
5. inventaire de disques virtuels et refus motivé des cibles protégées ;
6. plan lié à l’image, à l’inode, à la taille et à la génération de l’inventaire ;
7. copie bornée, verrou exclusif, synchronisation et relecture ;
8. bundle synthétique hors ligne, seconde confirmation liée à la machine et installation virtuelle relue ;
9. préservation des empreintes de la clé de démarrage et du disque témoin.

Le rapport produit par la CLI contient `builder=synthetic`, `simulation=true` et `reboot_observed=false`.

## Preuves exécutées

| Contrôle | Résultat |
| --- | --- |
| `cargo fmt --all -- --check` | Réussi |
| `cargo clippy --workspace --all-targets -- -D warnings` | Réussi |
| `cargo test --workspace` | 39 tests Rust réussis |
| `npm run check` | Réussi |
| `npm test -- --reporter=dot` | 5 tests React réussis |
| `npm run build` | Build Vite réussi |
| `python scripts/verifier_plan.py` | Plan cohérent, 26 travaux, 14 repères, liens valides |
| `python -m unittest discover -s tests -v` | 7 tests Python réussis |
| `git diff --check` | Réussi |
| `cargo run -p nixflash-cli -- demo <répertoire-temporaire>` | Export, copie relue et installation virtuelle réussis |

Les tests couvrent notamment les flux raw et Zstandard, la troncature, l’annulation, le non-écrasement, les secrets injectés, les arguments et l’environnement d’un faux exécutable Nix, les sorties ambiguës, deux lecteurs de même capacité, les liens symboliques, la cible trop petite, le verrou concurrent, la corruption d’un octet, la troncature et le remplacement de cible pendant la copie, la permutation des disques, le changement de machine et l’interruption après le premier octet.

## Couverture par jalon

| Jalon | État démontré | Limite |
| --- | --- | --- |
| M0 · Faisabilité | Contrats, menaces, profils déclarés et gabarits Pi 5/PC | Gabarits non verrouillés et non qualifiés ; pas d’image Nix construite |
| M1 · Export | Parcours synthétique complet, manifeste et diagnostic expurgé | Adaptateur Nix testé avec un exécutable factice, pas avec Nix réel |
| M2 · Simulation | Protections, confirmation révocable, copie et relecture sur fichiers virtuels | Inventaire Linux implémenté en lecture seule, non qualifié sur l’hôte |
| M3 · Carte microSD | Équivalent virtuel du verrou, de la copie et de la relecture | Pas d’UDisks2/polkit, de premier accès, de TFT, de Plasma/Labwc ou de Pi 5 |
| M4 · Clé d’installation | Bundle synthétique, double confirmation, témoin préservé et installation relue | Pas de fermeture Nix réelle, de partitionnement UEFI ou de démarrage QEMU |
| M5 · Candidat Linux | Non démarré | Aucun paquet publié |

Les statuts publics de `.method/map.json` et la vue générée `docs/TRAVAUX.md` n’ont pas été modifiés à la main. Le moteur privé Method_dev 9.1.0 étant absent, ce document constitue le point de reprise factuel en attendant sa réconciliation par l’outil officiel.

## Architecture livrée

- `crates/core` : inspection, consentement, construction Nix ou synthétique, export atomique, manifeste et diagnostic par liste de champs admis.
- `crates/device` : inventaire, éligibilité, plans, confirmations, fichiers virtuels à magic header, verrou, copie et relecture.
- `crates/installer` : bundle, seconde confirmation, exclusion de la clé et des témoins, installation virtuelle et récupération.
- `crates/cli` : adaptateur en ligne de commande et parcours `demo`.
- `src-tauri/src/engine.rs` : état local verrouillé, chemins conservés côté moteur et aliases séparés des identités techniques.
- `src-tauri/src/commands.rs` : commandes Tauri minces sans logique de sécurité ajoutée.
- `ui` : parcours React/TypeScript français/anglais, accessible au clavier, sans police ni appel réseau distant.

Les fonctions virtuelles refusent les liens symboliques, les fichiers non réguliers et tout fichier dépourvu du magic header NixFlash. Le frontend ne fournit jamais de chemin d’écriture arbitraire. Aucun writer de périphérique bloc n’est inclus dans ce MVP.

## Limites et preuves non acquises

- **Nix réel : non vérifié.** Nix est absent du sandbox. Les tests utilisent un exécutable factice pour contrôler arguments, environnement, annulation et sorties.
- **Démarrages ARM64/x86_64 : non vérifiés.** QEMU est absent. Aucun résultat de boot n’est déduit d’une copie relue.
- **Fenêtre native Tauri : compilation non aboutie dans le sandbox.** `cargo check -p nixflash-desktop --features desktop` s’arrête dans `glib-sys` car `pkg-config` et GLib sont absents. Le moteur desktop et le frontend sont testés séparément ; aucune fenêtre native n’a été lancée.
- **Supports physiques : aucun essai.** Aucun périphérique bloc n’a été ouvert en écriture, aucun processus élevé n’a été utilisé et aucun identifiant réel n’a été injecté.
- **Installation hors ligne réelle : non vérifiée.** Un manifeste Nix ne peut pas déclarer son bundle complet sans mesure de fermeture ; seul le mode synthétique est accepté à ce stade.
- **Raspberry Pi 5 TFT/tactile et bureaux : non vérifiés.** Les gabarits de `profiles/reference` ne sont ni verrouillés ni qualifiés.

## Reproduire

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
npm ci
npm run check
npm test -- --reporter=dot
npm run build
python scripts/verifier_plan.py
python -m unittest discover -s tests -v
git diff --check
out="$(mktemp -d)"
cargo run -p nixflash-cli -- demo "$out"
```

## Prochaines actions avant tout essai matériel

1. Sur un poste Linux autorisé, installer Nix, QEMU et les prérequis Tauri documentés par la distribution, sans élévation dans les tests automatisés.
2. Reviewer les gabarits, générer un vrai `flake.lock`, construire les images et consigner séparément construction, copie, relecture et démarrage.
3. Implémenter et mesurer la fermeture hors ligne, le partitionnement UEFI et le premier accès sans secret partagé.
4. Faire une revue destructive indépendante sur machines jetables. Ne proposer une carte ou une clé physique qu’après autorisation explicite de la personne présente.
