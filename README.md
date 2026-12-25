# NixFlash

**Préparer un support de démarrage à partir de sa configuration NixOS.** NixFlash est un projet d’application de bureau pour Linux. Il vise trois usages.

| Objectif | Résultat souhaité |
| --- | --- |
| Réutiliser une configuration | Une image vérifiable accompagnée de sa taille, de sa révision et de son empreinte |
| Équiper un Raspberry Pi 5 | Une microSD contenant le système complet, prête à démarrer |
| Réinstaller un PC UEFI | Une clé USB autonome pour installer le système sur un disque choisi sur place |

> **Phase de conception.** Le premier prototype doit permettre d’exporter une image sans brancher de lecteur. Aucune commande d’écriture sur disque ni application installable n’est disponible pour l’instant.

## Comment ça marchera

1. Choisir un projet Nix local et vérifier la machine cible.
2. Examiner les prérequis, autoriser la construction et exporter l’image.
3. Pour créer un support, identifier la destination et confirmer l’effacement.
4. Relire les données copiées et signaler toute erreur avant le premier démarrage.

L’installation sur PC demandera une seconde confirmation devant la machine qui recevra le système. La vérification de la copie et le démarrage effectif seront deux résultats distincts.

## Découvrir le projet

- [Feuille de route](ROADMAP.md) — ordre des versions proposées et limites de compatibilité.
- [Architecture](docs/ARCHITECTURE.md) — construction Nix, choix de la cible et installation hors ligne.
- [Protocole d’essais](docs/VALIDATION.md) — scénarios d’erreur et qualification matérielle.
- [Contribuer](CONTRIBUTING.md) — reproduire les contrôles de documentation et proposer un changement.
