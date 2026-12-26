# Architecture de NixFlash

> **État au 25 décembre 2026.** La stack Rust/Tauri 2/React est confirmée. L’implémentation et les preuves du MVP virtuel sont décrites dans [docs/MVP.md](MVP.md) ; les sections suivantes conservent la cible produit et ne constituent pas une qualification matérielle.

La première version vise un moteur Rust partagé entre une commande locale et une fenêtre Tauri. La fenêtre présente les intentions et les résultats. Le moteur vérifie chaque transition, y compris si elle est demandée directement par la commande locale.

## Modules du MVP

| Module | Responsabilité |
| --- | --- |
| `crates/core` | Source figée, consentement, construction, export, manifeste et diagnostic |
| `crates/device` | Inventaire, protections, plans, disques virtuels, copie et relecture |
| `crates/installer` | Bundle, double confirmation, témoins et récupération |
| `crates/cli` | Commandes locales et démonstration virtuelle |
| `src-tauri` | État local, commandes et fenêtre native |
| `ui` | Parcours React bilingue et accessible |

## 1. De la source à l’image

| Phase | Entrée | Sortie contrôlable |
| --- | --- | --- |
| Repérage | Dossier local sélectionné | Présence des fichiers, état Git, chemins et taille. Aucune évaluation. |
| Autorisation | Projet et révision présentés à la personne | Accord limité à l’évaluation et à la construction de cette source. |
| Diagnostic | Copie figée de la révision | Attribut d’image explicite, architecture du constructeur, machine de destination, espace et prérequis. |
| Construction | Cible choisie et verrou inchangé | Sortie Nix protégée du nettoyage jusqu’à la fin de l’export. |
| Export | Un seul fichier compatible, brut ou compressé en Zstandard | Image brute complète, longueur exacte et empreinte SHA-256 calculée sur les octets décompressés. |

### Contrat d’entrée initial

Exemple de cible pour un projet de confiance qui expose une image SD. Cette commande illustre le futur moteur. Ce dépôt ne fournit pas encore la flake d’exemple.

```bash
nix build --json --no-update-lock-file --out-link "$JOB/image" .#packages.aarch64-linux.sd
```

Le moteur doit créer lui-même un répertoire privé neuf pour chaque tâche. Il transmet à Nix une liste d’arguments sans interpréteur de commandes. Il ne reprend aucun argument libre de l’interface. Les chemins retenus doivent appartenir à la sortie attendue. Il refuse un lien vers un fichier extérieur, plusieurs images candidates ou une archive tant que son contenu reste ambigu.

- Autoriser une sortie déclarée telle que `packages.<système>.sd` ou `nixosConfigurations.<hôte>.config.system.build.sdImage`. Une configuration NixOS quelconque n’expose pas forcément de constructeur d’image.
- Pour une adaptation ultérieure, envisager les variantes NixOS `sd-card` et `iso-installer`. Vérifier les modules déjà importés pour éviter de déclarer deux fois le constructeur.
- Distinguer architecture hôte, architecture d’exécution des dérivations et architecture de la cible. Un poste x86_64 ne peut pas exécuter des étapes ARM64 simplement en changeant le nom de la cible. Diagnostiquer les constructeurs disponibles et l’émulation avant la construction longue.
- Une source verrouillée peut rester dangereuse. Désactiver l’acceptation automatique des réglages proposés par la flake. Utiliser un environnement limité, sans transfert implicite de jetons, d’agent SSH ou de configuration utilisateur. Montrer quand le réseau ou un constructeur distant sera nécessaire.

### Manifeste envisagé

Le manifeste indique la version du format, le type d’image, la révision, l’empreinte du verrou, l’attribut retenu, les architectures, la version de Nix, la taille et l’empreinte du flux brut. Les informations privées restent locales. La fiche de partage est construite à partir d’une liste restreinte de champs, sans recopier les sorties de commande. L’empreinte permet de comparer deux contenus. Elle ne prouve ni l’origine de l’image ni sa capacité à démarrer.

## 2. De l’image au support

1. **Inventorier.** Demander à UDisks2 l’identité et les relations des périphériques. Recouper avec les montages, les volumes actifs et la chaîne des disques parents. Exclure les disques système, source, magasin Nix, destination d’export, échange et les volumes dont l’usage est incertain. Le seul indicateur « amovible » ne suffit pas.
2. **Préparer.** Ne rien présélectionner. Lier le plan à l’image vérifiée, à sa longueur, à l’identité de la cible et à son apparition dans l’inventaire courant. Contrôler la capacité décompressée. Bloquer les supports montés ou occupés. Ne jamais les démonter automatiquement.
3. **Faire confirmer.** Afficher modèle, capacité, connexion et données menacées. Toute déconnexion, nouvelle sélection ou modification annule la confirmation. Si le lecteur ne permet pas de détecter un échange de carte de façon fiable, refuser ce lecteur.
4. **Ouvrir.** Garder l’interface non privilégiée. Tester l’autorisation ponctuelle via polkit et `UDisks2.Block.OpenDevice` avec accès exclusif et synchronisation. Revérifier identité, taille et usage du descripteur avant le premier octet. En cas de divergence, fermer. Ne jamais relancer par le seul nom de périphérique.
5. **Écrire et vérifier.** Gérer les écritures courtes, synchroniser, relire la longueur exacte de l’image en contrôlant les effets du cache, puis comparer. Une erreur de synchronisation ou de relecture interdit le succès. L’espace au-delà du flux peut garder des données antérieures. Le flash ne garantit aucun effacement sécurisé.
6. **Préparer l’accès.** Pour un profil reconnu, distinguer la vérification de l’image initiale de toute modification de premier accès. Préférer une saisie locale au premier démarrage. Toute écriture de personnalisation exige un contrat de profil testé. Ne jamais exécuter un programme fourni par le support avec des privilèges sur l’hôte.
7. **Conclure.** Afficher séparément « image construite », « copie relue », « accès préparé » et « démarrage observé ». Après interruption d’une écriture, considérer le support incomplet et recommencer depuis le début après nouvelle sélection.

## 3. Installer un PC hors ligne

Le système temporaire de la clé et le système final du PC sont deux configurations distinctes. La clé doit contenir le système cible déjà construit et toutes ses dépendances, ainsi que l’installateur et les outils de partitionnement. Un premier prototype pourra inclure la sortie `system.build.toplevel` dans `isoImage.storeContents`. Valider le démarrage du média présenté comme disque USB, puis sa capacité à réaliser une installation sans accès aux caches distants.

Sur le PC cible, vérifier la disponibilité de tous les éléments avant de proposer un effacement. Écarter le média de démarrage et identifier de nouveau les disques. Construire le plan de partitions à partir d’un profil explicitement compatible avec le système final. Prévoir des identifiants de montage cohérents et le mode UEFI attendu. Une fois la destination confirmée sur place, tester le chemin `nixos-install --system` sur des volumes préparés et montés dans la machine virtuelle. Évaluer Disko pour la description des partitions. Aucune commande de partitionnement n’est fournie dans cette phase.

## Repères techniques

- [Nix build et sorties JSON](https://nix.dev/manual/nix/stable/command-ref/new-cli/nix3-build)
- [Variantes d’images NixOS 26.11](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/nixos/modules/image/images.nix)
- [Composition des ISO NixOS](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/nixos/modules/installer/cd-dvd/iso-image.nix)
- [Implémentation de nixos-install](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/pkgs/by-name/ni/nixos-install/nixos-install.sh)
- [API Block d’UDisks2](https://storaged.org/doc/udisks2-api/latest/gdbus-org.freedesktop.UDisks2.Block.html)
- [Secrets et magasin Nix](https://nix.dev/manual/nix/stable/store/secrets)
- [Installation avec Disko](https://github.com/nix-community/disko/blob/master/docs/disko-install.md)
