# Du clone Git à une microSD Raspberry Pi 5

## 1. Déclarer les images dans le projet système

NixFlash travaille sur un clone Git local de confiance. Les identifiants GitHub restent dans les outils Git habituels. Le flake définit les modules, le noyau, le bureau et la configuration matérielle. NixFlash ne tente pas de déduire une cible d’écriture à partir des noms de fichiers Nix.

Ajouter à la racine du projet, à côté de `flake.nix` et `flake.lock`, un fichier `nixflash.toml` versionné. Exemple pour un flake qui expose son image sous `packages.aarch64-linux.sd`.

```toml
schema_version = 1

[[profiles]]
id = "pi5"
name = "Raspberry Pi 5"
description = "Bureau et écran tactile"
architecture = "aarch64"
kind = "sd_card"
encoding = "zstd"
target_attribute = "packages.aarch64-linux.sd"
```

Pour une seconde image, ajouter un bloc `[[profiles]]` avec un identifiant unique et la cible correspondante. Une cible de type `nixosConfigurations.pi5.config.system.build.sdImage` convient aussi. Un fichier `configuration.nix` isolé doit d’abord être intégré à un flake qui produit l’image complète. Les liens symboliques et sous-modules Git ne sont pas pris en charge dans l’instantané. Versionner tous les modules nécessaires. Garder les secrets hors du dépôt et du store Nix.

La sortie doit être un fichier régulier ou un répertoire avec une image unique dans `sd-image/`. Déclarer `raw` pour `.img` ou `zstd` pour `.img.zst`. Le fichier exporté est toujours un `.img` brut. L’empreinte porte sur les octets décompressés.

## 2. Mettre à jour et inspecter

Les exemples supposent deux clones de confiance dans `~/DEV`. Remplacer `mon-pi` par le nom du projet. Sur NixOS, Git et Nix doivent être accessibles dans le profil système. Le lanceur récupère les outils Rust dans le registre nixpkgs de l’hôte. L’image cible conserve ses propres entrées verrouillées.

```bash
(
  set -euo pipefail
  projet="$HOME/DEV/mon-pi"
  for dossier in "$HOME/DEV/NixFlash" "$projet"; do
    test "$(git -C "$dossier" branch --show-current)" = main
    test -z "$(git -C "$dossier" status --porcelain)"
    git -C "$dossier" pull --ff-only origin main
    test "$(git -C "$dossier" rev-parse HEAD)" = "$(git -C "$dossier" rev-parse origin/main)"
    git -C "$dossier" log -1 --oneline
  done
  cd "$HOME/DEV/NixFlash"
  bash scripts/pi.sh "$projet" --profile pi5 --inspect
)
```

Comparer la révision aux changements attendus. L’inspection lit les déclarations, sans exécuter le flake sélectionné. Une mise à jour après l’inspection demande un nouveau consentement. Les fichiers ignorés, les modifications locales et les métadonnées Git ne sont pas importés dans le store. La copie de construction est une source Nix de type `path`. Un flake qui exige `self.rev` doit prévoir une valeur de repli.

## 3. Construire depuis l’interface ou Konsole

Utiliser un hôte ARM64, un constructeur ARM64 configuré ou une émulation fonctionnelle. Vérifier l’espace libre pour le store et l’image décompressée. Les dernières étapes de compilation et de compression peuvent durer longtemps. Ne pas lancer deux constructions pour le même besoin.

**Interface native sur NixOS**. Dans le clone de NixFlash, démarrer la fenêtre en utilisateur ordinaire avec les ressources intégrées.

```bash
nix-shell scripts/desktop.nix --run 'npm ci --no-audit --no-fund && npm run build && cargo run --locked --release -p nixflash-desktop --features desktop,custom-protocol'
```

Saisir le chemin absolu du clone système, inspecter, contrôler la révision, accepter et choisir le profil. Lancer la construction. Le chemin de l’image, sa taille et son empreinte apparaissent à l’export. Le bouton « Ouvrir Raspberry Pi Imager » prépare le catalogue uniquement pour les images SD ARM64 construites par Nix. Le mode de démonstration du navigateur utilise des données fictives.

**Konsole sur NixOS**. Pour faire tout le parcours avec le même moteur Rust et ouvrir Imager en fin de construction, utiliser cette commande dans le clone de NixFlash.

```bash
bash scripts/pi.sh "$HOME/DEV/mon-pi" --profile pi5 --imager
```

Saisir les douze caractères demandés de la révision pour autoriser la construction. Seul un dépôt lu et approuvé doit être évalué. Saisir `IMAGER` après l’export pour proposer l’image vérifiée. Le lanceur crée un dossier privé `nixflash-…` dans le dossier personnel. Pour une destination différente, ajouter `--output` avec un dossier absolu existant hors du clone cible. Sans `--imager`, la commande s’arrête après la relecture. Le dossier exporté est conservé même si l’ouverture d’Imager échoue.

Pour une longue construction, le [suivi en direct](SUIVI.md) apparaît automatiquement en terminal interactif. Les cases « Mode éco temporaire » et « Me prévenir à la fin » correspondent aux options `--eco` et `--notify`. Elles concernent uniquement cette opération sur l’ordinateur hôte. En cas de refus du mode Éco, consulter le profil actif avant de relancer.

## 4. Écrire et vérifier la carte

Confirmer d’abord qu’une sauvegarde indépendante est lisible. Débrancher les supports de sauvegarde. Identifier la microSD en comparant l’inventaire avant et après connexion. En cas d’ambiguïté, interrompre l’opération.

```bash
lsblk -b -o NAME,MODEL,SIZE,TYPE,TRAN,FSTYPE,LABEL,MOUNTPOINTS
```

1. Dans Imager, sélectionner le Pi 5 puis l’entrée NixFlash correspondant au profil et aux douze premiers caractères de l’empreinte. Si le catalogue n’apparaît pas, utiliser « Utiliser une image personnalisée » avec le fichier `.img` affiché. Une relecture manuelle est possible avec `target/release/nixflash verify CHEMIN.img CHEMIN.json`.
2. Contrôler le modèle et la capacité du support. La confirmation dans Imager efface la totalité du support choisi. Désactiver la personnalisation Raspberry Pi OS.
3. Attendre la fin de la vérification d’Imager. NixFlash n’en déduit aucun résultat. La fermeture d’Imager ne garantit pas une copie réussie.
4. Suivre la procédure de provisionnement du projet, notamment si un compte doit être préparé hors ligne. Tester ensuite le démarrage physique, l’accès à la session et les périphériques.

Le catalogue local repose sur le traitement de [--repo par Raspberry Pi Imager 2.0.12](https://github.com/raspberrypi/rpi-imager/blob/v2.0.12/src/main.cpp). Le transfert vers l’interface graphique ne sélectionne aucun périphérique et ne contient aucun argument d’écriture.
