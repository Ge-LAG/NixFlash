# Retrouver, protéger et restaurer un système Nix

Après avoir construit une première image, garder ensemble le fichier `.img` et le manifeste `.json` associé. Conserver aussi le dépôt Git, son historique et `flake.lock`. Pour retrouver les composants réutilisables, travailler sur la machine qui a construit l’image, avec le même compte. Attendre d’avoir vérifié la protection avant de nettoyer le magasin.

## Depuis le bureau

Depuis le clone de NixFlash sous NixOS, lancer `bash scripts/desktop.sh` sans sudo. Le premier démarrage récupère les outils, installe les dépendances et compile le bureau. Les lancements suivants réutilisent les dépendances npm si les fichiers de dépendances et la version de Node sont identiques. Cargo conserve ses résultats dans le dossier de construction habituel. La démonstration web est isolée du magasin.

1. Saisir le chemin absolu du clone Git du système. Inspecter le projet propre puis vérifier et accepter la révision. Ouvrir **Caches du projet**.
2. Dans **Systèmes**, choisir **Manifeste d’un export** pour une image antérieure. Indiquer le chemin absolu du fichier JSON voisin de l’image, puis **Lire le manifeste**. Comparer le profil, la révision et le verrou aux sources attendues. Cette étape vérifie la cohérence des métadonnées avec Git. Elle ne lit pas les octets de l’image et ne garantit pas la fiabilité du code.
3. Pour une révision connue et approuvée, autoriser son évaluation. L’option **Profil actuel** permet aussi de vérifier directement le commit courant. NixFlash évalue le système hors ligne, sans changer de branche ni lancer la construction de l’image.
4. Si le système est présent, contrôler son chemin, son volume et le nombre de composants. Choisir **Protéger ce système**, confirmer et actualiser. La ligne doit indiquer **Protégé**. NixFlash vérifie que Nix reconnaît son lien comme une racine de conservation.
5. Pour une copie indépendante, sélectionner **Créer une archive** sur la ligne protégée. Laisser l’application terminer la compression, le chiffrement et la relecture. **Sauvegarder immédiatement la clé complète à part.**
6. Dans **Archives**, sélectionner une archive ou coller le chemin absolu d’une copie externe locale. **Vérifier l’archive** avant de confirmer **Restaurer le système**. La restauration vérifie à nouveau l’empreinte, importe les composants manquants si nécessaire, compare l’inventaire et rétablit la protection. Elle ne change ni le système actif ni la carte SD.

### Lire les mesures

| Affichage | Interprétation |
| --- | --- |
| Volume logique | Somme des tailles NAR des chemins présents, chaque chemin compté une seule fois dans le projet |
| En commun | Partie du volume de cette entrée également référencée par une autre entrée enregistrée pour ce clone |
| Espace libre | Espace disponible sur le système de fichiers de `/nix/store` |
| Taille d’archive | Taille réelle du fichier chiffré, distincte du volume logique |
| Présent sans protection du gestionnaire | Une autre racine Nix peut encore conserver le système |
| Absent | Le chemin du système manque. Certaines dépendances peuvent subsister |

Nix garde ses objets dans un magasin partagé. Le catalogue est indexé par le chemin canonique du clone. Déplacer un clone ou en sélectionner un autre ouvre un catalogue distinct. Les chiffres portent sur les versions enregistrées. Ils ne prédisent pas le gain après nettoyage, notamment avec Btrfs, les liens physiques, les autres profils et les autres projets. Deux archives autonomes peuvent contenir les mêmes composants.

**Retirer la protection** exige de recopier les huit premiers caractères de l’identifiant du cache. Seul le lien créé par le gestionnaire disparaît. Les racines des exports [incrémentaux](PI.md#reconstruction), les générations NixOS et les protections des autres projets restent indépendantes. Cette action ne lance aucun nettoyage, ne retire aucune archive et ne supprime pas l’image. Une version toujours présente peut être protégée de nouveau.

## Ce qui est conservé

Le profil `pi5` doit correspondre au système réellement utilisé pour l’image et exposer `nixosConfigurations.pi5.config.system.build.toplevel`. Le gestionnaire conserve cette sortie et l’ensemble des chemins qu’elle référence, aussi appelé fermeture du système. Les programmes nécessaires uniquement à la construction, les entrées de flake, les fichiers temporaires et l’image disque elle-même ne sont pas inclus systématiquement.

Pour la version suivante, conserver le verrou tant que les dépendances ne doivent pas changer. Utiliser [la prévision et la construction incrémentale](PI.md#reconstruction). Nix réutilise les sorties compatibles et peut reconstruire les parties modifiées, réassembler et recompresser une nouvelle image. Une archive de cache ne remplace ni la sauvegarde du code ni celle de l’image prête à flasher.

- **Commit introuvable** — récupérer l’historique Git du projet depuis sa source habituelle. Un clone superficiel peut ne pas inclure la version recherchée.
- **Évaluation impossible** — vérifier la déclaration du profil, le verrou et la disponibilité locale des entrées du flake. Une erreur d’évaluation ne permet pas de conclure à l’absence du système.
- **Système absent après évaluation** — vérifier le profil et l’ancien commit, puis rechercher une archive. Sans archive, conserver l’image et les chemins restants. Examiner le plan avant de reconstruire. Le gestionnaire ne tente pas de déduire le cache depuis l’image brute.
- **Protection indisponible** — contrôler l’espace, les droits et l’accès au démon Nix. Ne pas déplacer les liens du gestionnaire. Aucun dossier personnel ne doit être ajouté au dépôt du système.

## Archives et clé

Les catalogues, liens et archives locales sont rangés sous `~/.local/share/nixflash/cache-v1/`. Chaque archive `.nfc` contient un cache binaire Nix compressé avec zstd, ses signatures, l’inventaire et les empreintes des fichiers. NixFlash chiffre le contenu avec age et authentifie l’enveloppe. Il ne publie ni les archives ni les clés. Prévoir de l’espace pour le cache intermédiaire, la copie privée vérifiée et les composants à réimporter. La création contrôle notamment la disponibilité de deux fois le volume logique plus une marge.

**Conserver le fichier complet `~/.config/nixflash/cache.agekey`, première ligne et commentaires compris.** Cette clé privée commune aux projets du compte est créée lors de la première archive. La sauvegarder sur un support chiffré séparé. Pour utiliser un espace distant, copier uniquement les fichiers `.nfc` souhaités, puis vérifier une copie récupérée avant de retirer une protection. Garder la clé hors du dossier synchronisé, hors de Git et hors des messages. Sa perte rend les archives inutilisables.

Sur un autre poste, récupérer le clone avec le commit d’origine et restaurer la clé à son emplacement avant la première opération d’archive. Le répertoire de clé doit être privé (0700), le fichier appartenir au compte (0600), sans lien symbolique. Éviter d’écraser une clé existante. Si l’identité locale diffère, utiliser un autre compte dédié. Vérifier puis restaurer depuis le chemin externe. Utiliser uniquement des archives issues de sources de confiance.

## Commandes équivalentes

Depuis le clone de NixFlash, sur Linux avec Git et Nix. Le lanceur utilise Python 3.11 ou plus récent et age pour les archives. S’ils manquent, il les demande au registre nixpkgs de l’hôte, ce qui peut nécessiter un téléchargement. Ne pas utiliser sudo pour NixFlash. Le clone et les fichiers doivent être indiqués avec des chemins absolus. Chaque opération produit du JSON. Exécuter les commandes séparément et s’arrêter à la première erreur.

### Identifier une ancienne version

```bash
PI="$HOME/DEV/mon-pi"
nixflash_cache() { bash scripts/cache.sh "$1" --project "$PI" "${@:2}"; }
nixflash_cache list
read -r -p "Chemin absolu du manifeste JSON de l’image : " MANIFESTE
nixflash_cache inspect_manifest --manifest "$MANIFESTE"
```

Comparer `origin.revision`, `origin.profile` et `origin.lock_sha256` avec le projet attendu. Après avoir établi la confiance dans la révision, recopier `origin.fingerprint`. Cette empreinte identifie le fichier JSON.

```bash
read -r -p "Empreinte complète du manifeste : " EMPREINTE
nixflash_cache probe --manifest "$MANIFESTE" --confirm "$EMPREINTE"
```

Si `probe.present` vaut `true` et que le chemin correspond, enregistrer la protection et relire le résultat.

```bash
nixflash_cache protect --manifest "$MANIFESTE" --confirm "$EMPREINTE"
nixflash_cache list
```

Avec une révision déjà connue et contrôlée, l’autre méthode consiste à lancer `nixflash_cache probe --profile pi5 --revision "$REV"` puis `nixflash_cache protect --profile pi5 --revision "$REV"`, avec le SHA Git complet dans `REV`. Sans `--revision`, NixFlash prend le dernier commit du clone. Les modifications non validées ne sont pas évaluées.

### Sauvegarder et vérifier

```bash
read -r -p "Identifiant complet de la version protégée (entries[].id) : " ID
nixflash_cache archive --id "$ID"
```

Sauvegarder la clé séparément. Utiliser le fichier indiqué par `created` ou celui d’une copie récupérée.

```bash
read -r -p "Chemin absolu de l’archive .nfc : " ARCHIVE
nixflash_cache verify --file "$ARCHIVE"
```

### Restaurer après vérification

Vérifier le profil et le commit dans `verified`, puis recopier la valeur complète du champ `fingerprint` de la vérification d’archive.

```bash
read -r -p "Empreinte de l’archive vérifiée : " PREUVE
nixflash_cache restore --file "$ARCHIVE" --confirm "$PREUVE"
```

### Import sur une installation multi-utilisateur

Si le démon Nix refuse la clé de signature temporaire, n’ajouter aucune clé permanente et ne désactiver aucun contrôle de signature. Pour une archive que vous avez produite et vérifiée vous-même, préparer une copie locale temporaire déchiffrée.

```bash
nixflash_cache unpack --file "$ARCHIVE" --confirm "$PREUVE"
```

Contrôler les trois valeurs renvoyées. `cache_uri` doit être une URI locale `file://` de votre dossier privé `verified-…`, `signing_key` la clé **publique** de cette archive qui commence par `nixflash-` et `path` le chemin Nix du système attendu. Ne jamais saisir la clé privée age. Si vous administrez ce poste et acceptez ces composants, l’autorisation ci-dessous ne s’applique qu’à la commande de copie.

```bash
read -r -p "cache_uri : " URI
read -r -p "signing_key : " PUB
read -r -p "path : " SYSTEME
if [[ "$URI" == file:///*/verified-* && "$PUB" == nixflash-*:* && "$SYSTEME" == /nix/store/* ]]; then
  sudo nix --extra-experimental-features 'nix-command flakes' --offline \
    --extra-trusted-public-keys "$PUB" copy --from "$URI" "$SYSTEME"
fi
```

Après une copie réussie, relancer `nixflash_cache restore --file "$ARCHIVE" --confirm "$PREUVE"` en utilisateur ordinaire. NixFlash vérifie l’inventaire et protège le système déjà présent. Confirmer l’état avec `nixflash_cache list`. Supprimer ensuite uniquement le dossier déchiffré `verified-…` indiqué par cette opération. Il reste sur disque tant que vous le conservez.

### Gérer une protection existante

Pour une version identifiée par son `ID` complet, `nixflash_cache pin --id "$ID"` réactive la protection si le système est encore présent. Pour retirer uniquement ce lien après vérification de la sauvegarde, utiliser `nixflash_cache release --id "$ID" --confirm "$PREFIXE"` avec les huit premiers caractères recopiés dans `PREFIXE`. Aucune désactivation n’est automatique.
