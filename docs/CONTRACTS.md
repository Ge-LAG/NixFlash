# Contrats du MVP

Les types Rust partagés dans `nixflash-core` et `nixflash-device` et leurs équivalents TypeScript dans `ui/contracts.ts` forment la frontière entre les phases. Les chemins racine et les journaux bruts ne sont jamais sérialisés dans un rapport partageable.

## Responsabilités

- `crates/core` : inspection sans évaluation, consentement, profils déclarés, construction Nix ou synthétique, export atomique, manifeste SHA-256 et diagnostic par liste de champs admis.
- `crates/device` : inventaire en lecture seule, protections, plan lié à l’image et à l’identité, confirmation révocable, copie bornée sur fichier régulier, synchronisation et relecture.
- `crates/installer` : bundle hors ligne, seconde confirmation, exclusion de la clé et des témoins, installation virtuelle et récupération après interruption.
- `crates/cli` et `src-tauri` : adaptateurs sans logique de sécurité propre ; ils appellent les mêmes moteurs.
- `ui` : parcours français/anglais, accessibilité clavier, alertes explicites et service d’interface remplaçable par un adaptateur de démonstration.

## Interdits

Aucun chemin de périphérique bloc n’est accepté par les fonctions virtuelles. Les liens symboliques, fichiers non réguliers, cibles montées ou identités changeantes sont refusés. Aucune commande ne passe par un interpréteur de commandes et aucun secret n’est transmis dans l’environnement Nix.

## Preuves

Chaque affirmation distingue image synthétique ou construite, copie simulée ou réelle, relecture et démarrage observé. Une fonctionnalité non exécutable dans le sandbox est documentée comme non vérifiée.
