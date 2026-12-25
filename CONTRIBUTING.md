# Contribuer à NixFlash

Le projet est en phase de conception. Les contributions utiles aujourd’hui comprennent les exemples NixOS minimaux, les retours sur le choix du support et les scénarios matériels difficiles à distinguer.

## Proposer une modification

Consulter la [feuille de route](ROADMAP.md) et les [scénarios de validation](docs/VALIDATION.md). Décrire le matériel ou la simulation, les étapes de reproduction, le résultat attendu et le résultat observé. Préciser les limites de l’essai.

Utiliser des données fictives et des images jetables pour les tests. Ne jamais donner accès aux disques de l’hôte à une machine virtuelle de test. Vérifier l’absence de modifications sur le disque témoin après chaque essai.

Éviter de joindre des images de supports, des configurations personnelles, des numéros de série ou des journaux bruts. Vérifier les captures d’écran avant de les publier.

## Contrôler la documentation

Depuis la racine du dépôt avec Python 3.10 ou plus récent et Git, exécuter ces commandes.

```bash
python -m unittest discover -s tests -p test_documentation.py -v
git diff --check
```

Selon la distribution, utiliser `python3` si nécessaire. Ces contrôles vérifient les liens et la structure des scénarios. Ils ne nécessitent ni matériel ni privilèges particuliers.
