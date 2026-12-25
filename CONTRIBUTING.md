# Contribuer à NixFlash

## Depuis un clone public

Lire la [vision proposée](Vision.md), le [plan](ROADMAP.md) puis les [travaux détaillés](docs/TRAVAUX.md). Proposer une modification limitée à un résultat observable et expliquer comment la reproduire. En matière de stockage, utiliser des supports fictifs et documenter aussi le cas où l'opération doit être refusée.

Avec Python 3.10+ et Git 2.38+ dans un terminal ouvert à la racine du dépôt, exécuter les contrôles suivants.

```bash
python scripts/verifier_plan.py
python -m unittest discover -s tests -v
git diff --check
```

Selon la distribution, utiliser `python3` si nécessaire. Le contrôle vérifie les références de la vision, les liens locaux, les dépendances et la cohérence de l’index. Il ne demande ni connexion à un hébergeur ni droits élevés. Les tests de l’application seront ajoutés à mesure que le produit prendra forme.

Ne joindre aux contributions publiques ni configurations identifiantes ni secrets ni images de supports. Pour les rapports, décrire les symptômes et utiliser des valeurs fictives. Les commentaires, tickets et fichiers de ce dépôt sont publics, y compris [Retours-PO.md](Retours-PO.md).

## Pour la maintenance

Le projet a été initialisé avec **Method_dev 9.1.0**, édition pilote du 23 décembre 2026. L’état propre à NixFlash est versionné dans [project.json](.method/project.json), [map.json](.method/map.json) et [gates.json](.method/gates.json). Les outils, modèles et rapports de travail restent locaux. On peut consulter l’intégralité du plan sans installer ces outils.

Si le kit est déjà disponible sur le poste, indiquer son dossier contenant `START.md` et `tools/` à la commande ci-dessous. Le script contrôle l’empreinte des fichiers immuables de la version prévue, ne télécharge rien et préserve le suivi existant. Ne pas répéter `init`.

```bash
python scripts/installer_methode.py "/chemin/vers/le-kit-9.1.0"
python .method/tools/method.py next
python .method/tools/method.py validate
python .method/tools/method.py vision depth
```

Les changements de suivi se font avec la commande de la méthode. Régénérer ensuite la vue lisible avec `python scripts/verifier_plan.py --ecrire`, puis contrôler le diff et les fichiers indexés. La vue ne doit jamais être modifiée à la main. Le fichier `.method/STATUS.html` est une restitution locale.

La première étape de développement attend la validation explicite des fondations par le responsable produit. L’autonomie est limitée par défaut aux branches de travail. Aucune fusion, publication de version, dépense ou opération sur support réel n’est autorisée par la seule présence d’un ticket.

À la fin d’une passe, examiner les possibilités de réemploi, vérifier les nouvelles entrées pour éliminer toute donnée privée, puis enregistrer le point de reprise. Les preuves et journaux bruts restent hors du dépôt public.

## Contrôles de l’application MVP

Exécuter également `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, `npm ci`, `npm run check`, `npm test` et `npm run build`. Le parcours `cargo run -p nixflash-cli -- demo <répertoire-temporaire>` utilise uniquement des images synthétiques et des fichiers `.virtual`.

La compilation native `cargo check -p nixflash-desktop --features desktop` exige `pkg-config`, GLib, GTK et WebKit pour Tauri. Son échec dans un environnement qui ne les fournit pas doit être consigné comme limite d’environnement, jamais comme réussite. Aucun test ne doit ouvrir un périphérique physique en écriture ou utiliser de droits élevés.
