# Revue du parcours Raspberry Pi 5 — 26 décembre 2026

Point de départ de la revue, PR nº 1 à la révision `968a058`. Les résultats du [premier MVP](MVP.md) concernent la simulation. La [procédure Raspberry Pi](PI.md) documente la construction depuis un clone local.

| Constat | Correction | Contrôle associé |
| --- | --- | --- |
| Les fichiers locaux ignorés pouvaient entrer dans la source de construction. | Extraction des objets du commit approuvé, contrôle du verrou, du profil et de la propreté du clone avant et après construction. Refus des filtres Git locaux, liens et sous-modules. | Tests Git avec fichiers ignorés, modifications masquées et changement de révision. |
| La sortie habituelle de NixOS contient un dossier `sd-image`. | Lecture de la réponse JSON de Nix, choix d’une sortie unique, refus des ambiguïtés et contrôle de l’extension. | Tests avec sorties simulées et flake hors ligne qui importe un module versionné. |
| Un journal volumineux pouvait bloquer le constructeur. | Lecture concurrente des sorties, taille bornée et diagnostics filtrés. | Tests de construction et d’annulation. |
| L’interface confondait les exemples et les projets locaux. | Parcours natif asynchrone, réinitialisation du consentement, icône de compilation et autorisation IPC locale. | Tests React et vérification de compilation Tauri avec interface intégrée. |
| Une image et son manifeste pouvaient être remplacés ensemble après export. | Comparaison au manifeste initial de la session et relecture SHA-256 avant la création du catalogue. | Tests de remplacement de l’image, du manifeste et de la paire. |
| L’inventaire pouvait classer un disque physique comme admissible à un moteur virtuel. | Refus de tous les périphériques physiques par le plan interne et des cibles virtuelles multiliées sous Unix. | Tests de refus sur fichiers et machines simulées. |
| Aucun parcours vers une vraie microSD. | Le relais optionnel ouvre le catalogue local dans Imager après action de l’utilisateur. Le catalogue ne contient qu’une image Nix ARM64 et aucune cible d’écriture. | Tests du catalogue sur des octets fictifs. L’interface Imager et la carte réelle restent à qualifier. |

## Périmètre des preuves

- `verify` vérifie le formatage, les alertes Clippy, les tests Rust, le typage, les tests React, la construction du frontend et la cohérence du plan.
- `linux` vérifie le code Tauri avec les bibliothèques Linux puis lance une dérivation Nix locale minimale sur une machine jetable. Cette dérivation lit un module et produit un fichier non amorçable sans dépendance distante. La configuration de Nix de ce test est réservée à cette machine jetable.
- Les contrôles de partitionnement du relais couvrent une table MBR avec une partition FAT suivie d’une partition Linux. Ils ne certifient ni le firmware ni le démarrage du Pi. Les autres dispositions restent exportables.
- L’empreinte protège la cohérence entre la construction et le passage à Imager. Le logiciel externe ouvre ensuite le fichier par son chemin. Conserver celui-ci dans un dossier privé et éviter toute modification pendant la copie. Le relais ne remplace ni la vérification d’Imager ni une sauvegarde indépendante.
- La validation complète sur le matériel demande une construction de la vraie cible ARM64, un essai d’Imager avec le catalogue, une relecture du support puis un démarrage et un essai des deux sessions.
