# Plan de développement de NixFlash

**Décision de séquencement proposée** — prouver que l’image est la bonne avant d’ouvrir un support. Le premier cas réel vise un Raspberry Pi 5 depuis un poste Linux. Le parcours d’installation sur PC réutilise la préparation du média et ajoute une seconde décision d’effacement sur la machine cible.

[Vision](Vision.md) · [Détail des travaux](docs/TRAVAUX.md) · [Scénarios d’essai](docs/VALIDATION.md)

Les numéros de version désignent des objectifs. Aucun jalon n’est livré et aucune date de sortie n’est engagée. Les critères de passage s’appliquent séparément à chaque architecture et à chaque profil testé.

| Jalon | Ce qu’on peut montrer à la fin | Condition de passage |
| --- | --- | --- |
| [M0 · Faisabilité](docs/TRAVAUX.md#m0) | Deux sorties Nix publiques, une maquette, un inventaire des risques | La construction ARM64 est documentée et les blocages sont reproductibles. Les essais suivants exigent au moins une image construite. |
| [M1 · 0.1 · Export](docs/TRAVAUX.md#m1) | Sélection d’un profil, image brute, manifeste et rapport expurgé | Un autre testeur exporte sans lecteur, vérifie le fichier et reproduit une erreur sans altérer la source. |
| [M2 · 0.2 · Simulation](docs/TRAVAUX.md#m2) | Inventaire en lecture seule et copie sur support fictif | Tous les cas de refus prévus bloquent l’écriture. Une altération d’un octet est détectée. |
| [M3 · 0.3 · Carte microSD](docs/TRAVAUX.md#m3) | Écriture vérifiée, premier accès et démarrage sur Pi 5 | La revue indépendante précède l’essai sur carte dédiée. Les résultats écran, tactile et redémarrage sont publiés séparément. |
| [M4 · 0.4 · Clé d’installation](docs/TRAVAUX.md#m4) | Installation UEFI x86_64 sans réseau depuis une clé virtuelle | Deux machines virtuelles vierges redémarrent sans la clé, leur disque témoin reste identique. Le PC physique reste à qualifier. |
| [M5 · Candidat Linux](docs/TRAVAUX.md#m5) | Paquet de test, guide de reprise, liste des compatibilités effectivement mesurées | Une installation vierge reproduit le diagnostic. La licence, le périmètre et la publication font l’objet d’une décision explicite. |

## Première itération

Quatre travaux peuvent démarrer en parallèle, sans accès à un disque physique.

1. **Construire les images témoins.** Partir d’un exemple public minimal, verrouillé, avec un profil Pi 5 tactile et un profil HDMI seul. Donner les commandes, les versions, les sorties et les écarts entre constructeur natif et émulation. Ne dépendre d’aucun dépôt personnel.
2. **Tracer les cas de refus.** Dessiner le chemin entre le fichier source et ses disques physiques. Produire des inventaires fictifs de machines avec RAID, volumes chiffrés et deux lecteurs similaires.
3. **Faire essayer le choix du support.** Présenter deux intentions distinctes, « utiliser cette carte dans la machine » et « installer sur un autre disque ». Relever sur quelle destination les testeurs pensent que leurs données seront effacées.
4. **Délimiter la confiance.** Lister ce que le logiciel peut déduire avant toute évaluation Nix, quels accès sont nécessaires ensuite et quels éléments doivent être exclus des rapports.

La maquette et l’étude de confiance débloquent le premier sélecteur. L’inventaire et les essais de construction alimentent ensuite deux branches indépendantes du développement. La [carte des travaux](docs/TRAVAUX.md) contient les dépendances exactes.

## Choix proposés pour le premier périmètre

| Choix | Pourquoi commencer ainsi | Ce qui ferait revoir le choix |
| --- | --- | --- |
| Linux, interface de bureau et commande locale | Tester le même diagnostic en usage interactif et en automatisation | Le prototype exige des droits administrateur pour la fenêtre ou rend les refus difficiles à comprendre. |
| Projet Git local propre avec `flake.lock` et cible d’image explicite | Identifier la source exacte et préserver le verrou | Une configuration classique peut être importée dans une copie isolée avec des choix explicites et réversibles. |
| Raspberry Pi 5 ARM64 puis PC UEFI x86_64 | Vérifier indépendamment démarrage direct et installation sur disque | Les pilotes ou le démarrage échouent sur une variante. Limiter alors la compatibilité au profil démontré. |
| Disque entier dédié pour la première installation | Éviter la complexité d’un partitionnement partagé | Une procédure distincte de conservation des données est testée et approuvée. |

## À reporter après les parcours locaux

- Import distant public ou privé avec accès temporaire, sans inscription d’identifiant dans le projet.
- Conversion assistée d’une configuration NixOS classique et inspection des dépendances matérielles.
- Disques chiffrés, récupération, installation à côté d’un autre système et déploiement distant.
- Hôte Windows avec constructeur Linux, puis autres architectures après étude des droits et des pilotes.

## Ce qui constitue une livraison

La révision évaluée doit être celle qui a passé les contrôles. Une modification du comportement demande une revue et un essai indépendants. Toute régression d’un test doit être expliquée. Les critères d’un jalon non observés restent signalés comme inconnus. La mise en ligne d’une version est une opération séparée.
