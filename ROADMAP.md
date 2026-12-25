# Feuille de route de NixFlash

Le premier parcours vise une microSD pour Raspberry Pi 5 préparée depuis Linux. Le deuxième vise une clé USB capable d’installer NixOS sur un PC UEFI sans connexion réseau. Les versions ci-dessous sont des objectifs de développement. Aucune date de sortie n’est fixée.

## Faisabilité

- Construire depuis un exemple public verrouillé deux images ARM64, l’une avec écran tactile SPI, l’autre avec HDMI seul. Mesurer la durée et les besoins en espace sur un constructeur natif et sous émulation.
- Faire tester une maquette où l’utilisateur choisit entre démarrer sur le support et installer sur un autre disque. Vérifier qu’il sait quel support sera effacé.
- Inventorier les disques à exclure, y compris les périphériques sous-jacents aux volumes chiffrés ou aux ensembles RAID.
- Déterminer ce qui peut être affiché sans exécuter le projet Nix et préciser quand la construction nécessite un accès au réseau.

## 0.1 · Exporter une image

Le sélecteur ouvre un dossier Git local avec `flake.nix`, un verrou et une cible d’image explicite. Après accord, l’application distingue architecture de construction et architecture de destination, puis conserve l’image brute avec son manifeste.

**Essai attendu** — exporter sans lecteur connecté, comparer les octets et reproduire une panne d’espace disque sans altérer un fichier existant. Le diagnostic partageable doit rester exempt d’identifiants personnels.

## 0.2 · Simuler l’écriture

Présenter les supports en lecture seule et expliquer les refus. Tester le moteur de copie sur des fichiers bornés puis des disques virtuels jetables. Une réinsertion, un montage ou une substitution doit annuler la confirmation.

**Essai attendu** — aucun octet écrit sur une cible refusée. Une erreur de synchronisation ou la modification d’un seul octet est détectée. Un volume témoin garde son contenu.

## 0.3 · Préparer la microSD

Tester l’accès exclusif via UDisks2 sur un périphérique USB virtuel. Synchroniser puis relire l’intégralité de la plage copiée. Pour un profil reconnu, préparer le premier accès séparément. Passer au matériel uniquement après les essais de refus et d’interruption.

**Essai attendu** — démarrer sur une microSD dédiée, ouvrir une session et vérifier la persistance du bureau et du tactile avec et sans HDMI. Consigner séparément les résultats des deux profils.

## 0.4 · Installer un PC hors ligne

Construire un média USB contenant l’installateur et le système final préconstruit. Choisir sur le PC un disque entier dédié et vérifier sa disponibilité avant de demander une nouvelle confirmation.

**Essai attendu** — deux machines virtuelles x86_64 vierges, sans réseau, démarrent sur leur disque final après retrait de la clé. La clé et le disque témoin restent intacts. La qualification d’un PC physique demande un essai supplémentaire.

## Distribution Linux

Préparer un paquet de test, son empreinte, une procédure de récupération et un tableau des matériels essayés. Vérifier le diagnostic sur une installation Linux vierge. Le premier périmètre laisse de côté le partitionnement partagé, le chiffrement à l’installation et la conversion automatique de configurations existantes.

L’import de dépôts distants, une interface Windows avec constructeur Linux et le déploiement à distance feront l’objet d’études séparées.

[Choix techniques](docs/ARCHITECTURE.md) · [Matrice des essais](docs/VALIDATION.md)
