# Décisions structurantes

## Arbitrages du 25 décembre 2026

Le responsable produit a validé les fondations de la partie A de [Vision](../Vision.md), y compris D1 à D3. Le premier MVP couvre M1 à M4 sur supports exclusivement virtuels avec la stack Rust, Tauri 2, React et TypeScript.

Les images synthétiques sont acceptées pour les preuves initiales. La construction Nix réelle, le démarrage Raspberry Pi 5 et le démarrage UEFI x86_64 restent des résultats séparés et non vérifiés tant que Nix, QEMU et le matériel requis ne sont pas disponibles.

Aucune écriture sur un support physique, aucun processus desktop élevé, aucun identifiant réel et aucun disque hôte ne sont autorisés dans les essais. Les statuts de simulation, construction, relecture et démarrage ne sont jamais confondus.

## Organisation

Trois agents logiques spécialisés au maximum travaillent en parallèle sur des chemins disjoints. L’environnement ne fournit pas de vrais sous-agents : le parallélisme utilise des appels d’outils groupés, suivis d’une contre-vérification adverse et de tests réellement exécutés.

Method_dev 9.1.0 est référencé par le dépôt, mais son moteur privé n’est pas installé localement. Les fichiers publics de suivi ne sont pas réécrits à la main ; ce document conserve les arbitrages en attendant le rattachement du kit privé.

## Preuves de la première passe

Les résultats exécutés et les limites du MVP virtuel sont consignés dans [MVP.md](MVP.md). Ils ne modifient pas les statuts du plan sans l’outil officiel.
