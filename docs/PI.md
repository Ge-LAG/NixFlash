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
bash scripts/desktop.sh
```

Saisir le chemin absolu du clone système, inspecter, contrôler la révision, accepter et choisir le profil. Lancer la construction. Le chemin de l’image, sa taille et son empreinte apparaissent à l’export. Le bouton « Ouvrir Raspberry Pi Imager » prépare le catalogue uniquement pour les images SD ARM64 construites par Nix. Le mode de démonstration du navigateur utilise des données fictives.

**Konsole sur NixOS**. Pour faire tout le parcours avec le même moteur Rust et ouvrir Imager en fin de construction, utiliser cette commande dans le clone de NixFlash.

```bash
bash scripts/pi.sh "$HOME/DEV/mon-pi" --profile pi5 --imager
```

Saisir les douze caractères demandés de la révision pour autoriser la construction. Seul un dépôt lu et approuvé doit être évalué. Saisir `IMAGER` après l’export pour proposer l’image vérifiée. Le lanceur crée un dossier privé `nixflash-…` dans le dossier personnel. Pour une destination différente, ajouter `--output` avec un dossier absolu existant hors du clone cible. Sans `--imager`, la commande s’arrête après la relecture. Le dossier exporté est conservé même si l’ouverture d’Imager échoue.

Pour une longue construction, le [suivi en direct](SUIVI.md) apparaît automatiquement en terminal interactif. Les cases « Mode éco temporaire » et « Me prévenir à la fin » correspondent aux options `--eco` et `--notify`. Elles concernent uniquement cette opération sur l’ordinateur hôte. En cas de refus du mode Éco, consulter le profil actif avant de relancer.

<a id="reconstruction"></a>

### Refaire une image en conservant les paquets déjà construits

**Image déjà construite ?** Avant de lancer une autre construction, ouvrir **Caches du projet → Systèmes → Manifeste d’un export**. Le [guide des caches](CACHES.md) permet de retrouver et protéger le système d’une ancienne révision, y compris si le clone a évolué.

Sur la même machine, conserver le magasin Nix et, sauf mise à jour voulue des dépendances, le même `flake.lock`. Nix réutilise automatiquement les sorties compatibles du magasin, y compris celles d’une construction antérieure classique. La CLI ajoute deux options pour les profils dont le nom correspond à une entrée `nixosConfigurations` du flake. Ainsi, `pi5` doit exposer `nixosConfigurations.pi5.config.system.build.toplevel`. L’identifiant doit être sans point. La configuration doit être celle qu’utilise réellement l’image. Pour un projet sans cette convention, utiliser la construction ordinaire.

**Dans la fenêtre locale**, après accord sur la révision et sélection du profil, cocher « Conserver le système pour les prochaines images ». Vérifier le nom de la configuration NixOS affichée puis choisir « Construire et exporter ». La case est décochée par défaut. Elle apparaît uniquement pour les profils SD ARM64 nommés `pi5` ou `pi5-…`, sans point, dont la cible est un paquet `packages.aarch64-linux.*` ou l’image SD de la configuration du même nom. Le flake doit exposer le système correspondant. La disponibilité réelle de cette cible est vérifiée à la construction. Le chemin du lien est indiqué à côté des fichiers exportés, uniquement sur le poste. Changer de profil ou de projet réinitialise ce choix. Le mode de démonstration n’offre aucune conservation.

**Dans la CLI**, lancer séparément les deux commandes depuis le clone de NixFlash, avec un dossier de destination existant, local et hors du clone cible. La prévision est disponible dans la CLI.

```bash
projet="$HOME/DEV/mon-pi"
sortie="$HOME/Images"
bash scripts/pi.sh "$projet" --profile pi5 --output "$sortie" --plan
bash scripts/pi.sh "$projet" --profile pi5 --output "$sortie" --incremental --notify
```

1. **Prévision.** Après confirmation de la révision, `--plan` demande à `nix build --dry-run --no-link` les deux cibles, système et image. Nix peut récupérer les entrées du flake et consulter les caches. Les imports qui exigeraient de construire une dérivation pendant l’évaluation sont désactivés. Le plan ne lance ni export, ni Imager, ni création de lien permanent. Les compteurs de constructions et de téléchargements dépendent du format de Nix et de la partie du journal disponible. Une valeur inconnue apparaît comme `?` ou `null`. La présence locale des deux chemins attendus ne mesure ni les paquets réutilisés, ni le temps gagné, ni l’intégrité du contenu. Même avec 0/2, la plupart des dépendances peuvent être présentes.
2. **Construction.** Après une nouvelle confirmation, `--incremental` demande d’abord le système du profil, puis son image depuis la même copie Git. Le suivi recommence pour chaque commande Nix. Le mode Éco facultatif couvre les deux phases. Les dépendances absentes peuvent être téléchargées ou reconstruites. L’assemblage, la compression, l’export et la relecture d’une nouvelle image peuvent encore prendre du temps. Le fichier `.img` et le manifeste précédents restent intacts dans leur propre dossier.
3. **Conservation.** Le nouvel export privé contient aussi `gc-pi5/system`, un lien de résultat créé par Nix vers le système et ses dépendances. Conserver ce lien à son emplacement initial permet de les protéger du nettoyage automatique. L’image compressée, les outils de compilation et les autres intermédiaires ne sont pas tous protégés. Le lien vise le magasin de cette machine et ne doit pas accompagner l’image partagée.
4. **Espace.** Chaque export incrémental conservé protège sa version. Les paquets communs sont partagés dans le magasin. Après validation du nouvel export, on peut retirer uniquement le lien `gc-pi5/system` d’un ancien export identifié pour lever cette protection. Les fichiers `.img` et `.json` restent utilisables. Ne jamais effacer manuellement des fichiers du magasin. Prévoir la place pour la nouvelle image brute en plus de l’ancienne.

Une ancienne image brute isolée ne reconstitue pas le cache du constructeur. Aucune image existante n’est montée ou modifiée. Si le nettoyage a déjà eu lieu, le plan aide à estimer ce qui manque. Éviter un nettoyage entre les deux commandes. Un projet ou un verrou modifié exige une nouvelle inspection.

Références Nix pour [la construction et les liens de résultat](https://nix.dev/manual/nix/stable/command-ref/new-cli/nix3-build.html) et [les racines du ramasse-miettes](https://nix.dev/manual/nix/stable/package-management/garbage-collector-roots.html).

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
