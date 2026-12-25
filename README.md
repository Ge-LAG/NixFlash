# NixFlash

**Préparer son système NixOS depuis une configuration existante.** NixFlash est un projet d’application de bureau pour produire une image, écrire une carte prête à démarrer ou créer une clé d’installation autonome.

> **État du projet • conception.** Le dépôt contient le plan, les critères d’acceptation et les contrôles du suivi. Il n’existe encore ni application installable ni commande de flash.

| Je veux… | Support préparé | Où fonctionnera NixOS ? |
| --- | --- | --- |
| Conserver une image pour plus tard | Fichier image et manifeste de vérification | Sur le support qui recevra l’image |
| Équiper un Raspberry Pi 5 | microSD avec le système complet | Directement sur la carte |
| Réinstaller un PC UEFI | Clé USB contenant l’installateur et le système choisi | Sur un autre disque, choisi depuis le PC |

Le premier jalon utilisable permettra de choisir une sortie dans un projet Nix local, de construire l’image et d’en vérifier les octets **sans brancher un disque**. L’accès en écriture viendra après les essais sur des supports virtuels.

## Se repérer

- [Vision du produit](Vision.md) — sept résultats attendus et sept parcours proposés.
- [Plan de développement](ROADMAP.md) — ordre des jalons, preuves attendues et première itération.
- [Travaux détaillés](docs/TRAVAUX.md) — tâches, dépendances, risques et critères d’acceptation.
- [Architecture proposée](docs/ARCHITECTURE.md) — construction Nix, choix de la cible et installation hors ligne.
- [Protocole de validation](docs/VALIDATION.md) — scénarios d’erreur et qualification matérielle.
- [Contribuer](CONTRIBUTING.md) — contrôles locaux et gestion du suivi.

## Vérifier le plan

Depuis la racine du dépôt avec Python 3.10 ou plus récent et Git installé, lancer `python scripts/verifier_plan.py`. Ce contrôle fonctionne sans réseau, sans Nix et sans droits administrateur. Il ne valide ni une image ni un support.

Les exemples et rapports publiés doivent rester anonymes. Ne jamais joindre à un ticket une configuration personnelle complète, une image de sa machine ou les journaux bruts d’une installation.
