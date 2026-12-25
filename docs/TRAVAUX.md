# Travaux de NixFlash

Vue générée depuis la [carte du projet](../.method/map.json). Les critères décrivent des vérifications à effectuer. Voir le [plan](../ROADMAP.md) et le [protocole](VALIDATION.md).

<a id="m0"></a>

## M0 · Faisabilité

<a id="t-001"></a>

### T-001 · Construire deux images de référence à partir d’un exemple public

Étude · à traiter · R1 · R2 · P1 · P2

Établir la commande minimale sur un hôte Linux et relever les versions réellement essayées.

- Un exemple ARM64 verrouillé expose une cible avec TFT et une cible HDMI de secours, sans identifiant personnel.
- Pour chaque cible, une exécution reproductible note le résultat, la taille et la durée ou le premier blocage, sans support connecté.

<a id="t-002"></a>

### T-002 · Inventorier les chemins qui peuvent mener au mauvais disque

Étude · à traiter · R3 · P3

Dessiner les liens entre volume, partition, conteneur chiffré, RAID et disque physique.

- Une liste de cas couvre la racine, le magasin Nix, le projet, le fichier source, les volumes actifs, deux lecteurs identiques et la réinsertion.
- Chaque cas désigne le motif exact de refus et le moyen de vérifier que rien n’a été écrit.

<a id="t-003"></a>

### T-003 · Faire choisir entre carte prête à démarrer et clé d’installation

Maquette · à traiter · R1 · R3 · P1 · P3 · P6

Faire essayer une maquette sans accès aux disques en français et en anglais.

- Les participants identifient le système cible et le support à effacer dans les deux parcours.
- Un essai au clavier montre une sortie sans écriture sur chaque écran, avec des alertes qui se comprennent sans couleur.

<a id="t-004"></a>

### T-004 · Mesurer ce qu’un projet Nix local peut déclencher

Étude · à traiter · R1 · R7 · P1 · P7

Distinguer lecture de fichiers, évaluation, téléchargement, construction et exécution de code fourni.

- Un projet de test montre qu’ouvrir le sélecteur ne lance aucune commande Nix.
- La note liste les interactions réseau et les choix de confiance avant le premier appel à Nix, y compris les configurations additionnelles proposées par le projet.

<a id="m1"></a>

## M1 · Export

<a id="t-005"></a>

### T-005 · Ouvrir un projet local sans l’exécuter

Livraison · à traiter · risque normal · R1 · P1

Livrer une première fenêtre et une commande de diagnostic qui reconnaissent le dossier choisi.

Dépend de [T-003](#t-003), [T-004](#t-004).

- La fenêtre identifie flake.nix, flake.lock et la révision locale ou signale les fichiers manquants.
- Une annulation, un chemin avec espaces et un dossier incomplet ne déclenchent aucune évaluation.

<a id="t-006"></a>

### T-006 · Lister les profils compatibles après accord explicite

Livraison · à traiter · risque élevé · R1 · P1

Proposer uniquement des sorties d’image prises en charge pour une source de confiance.

Dépend de [T-001](#t-001), [T-005](#t-005).

- La personne distingue ARM64 et x86_64 ainsi que TFT et HDMI sans faire défiler les autres paquets.
- Une sortie inconnue, un verrou à modifier, une révision changée ou un constructeur indisponible bloquent le lancement avec une explication.

<a id="t-007"></a>

### T-007 · Construire une cible dans un espace de travail privé

Livraison · à traiter · risque élevé · R2 · P2

Démarrer un calcul sans privilèges depuis la fenêtre et la ligne de commande.

Dépend de [T-006](#t-006).

- La construction ne change ni les sources ni le verrou et garde sa sortie disponible jusqu’à la fin de l’export.
- Une annulation ou un manque de place empêche toute annonce de fichier prêt. Le programme peut relancer une nouvelle tâche.

<a id="t-008"></a>

### T-008 · Exporter une image brute et son manifeste vérifiable

Livraison · à traiter · risque élevé · R2 · P2

Traiter une sortie .img ou .img.zst. Produire un fichier complet avant toute ouverture d’un périphérique.

Dépend de [T-007](#t-007).

- L’empreinte indépendante et la longueur correspondent aux octets décompressés. Le manifeste désigne correctement la cible et la révision.
- Un flux tronqué, une sortie ambiguë ou un fichier de destination existant ne produisent aucun écrasement silencieux.

<a id="t-009"></a>

### T-009 · Prévisualiser un diagnostic que l’on peut partager

Livraison · à traiter · risque élevé · R7 · P7

Créer un rapport local par liste de champs admis. Le texte brut des outils reste hors du rapport.

Dépend de [T-005](#t-005).

- Le test injecte de faux identifiants, adresses privées, chemins personnels et numéros de série. Aucun ne figure dans l’export.
- Le rapport indique la phase, le code d’échec et une action utile. Aucun envoi réseau ne se produit.

<a id="t-010"></a>

### T-010 · Rejouer le parcours d’export sans lecteur connecté

Livraison · à traiter · risque normal · R1 · R2 · R7 · P1 · P2 · P7

Faire exécuter le parcours complet par une personne ou un testeur indépendant sur Linux.

Dépend de [T-008](#t-008), [T-009](#t-009).

- Le scénario automatisé construit une petite image témoin et contrôle son manifeste sur une copie propre.
- Un second essai avec erreur provoquée identifie une action de reprise, sans accès aux périphériques.

<a id="m2"></a>

## M2 · Simulation

<a id="t-011"></a>

### T-011 · Expliquer pourquoi chaque support est éligible ou protégé

Livraison · à traiter · risque élevé · R3 · P3

Afficher un inventaire Linux en lecture seule et la décision sur chaque disque entier.

Dépend de [T-002](#t-002), [T-005](#t-005).

- Les disques hôtes et leurs dépendances, les supports actifs, internes, ambigus ou en lecture seule restent indisponibles.
- La simulation et l’interface expliquent la même raison pour chaque cas de la matrice.

<a id="t-012"></a>

### T-012 · Simuler un plan d’écriture lié à une destination précise

Livraison · à traiter · risque élevé · R2 · R3 · P2 · P3

Comparer la capacité aux octets décompressés et lier l’image vérifiée à une seule sélection.

Dépend de [T-008](#t-008), [T-011](#t-011).

- Les tests distinguent deux lecteurs de même taille et refusent un support trop petit ou une image modifiée.
- Aucun support n’est sélectionné par défaut et la simulation ne demande aucun droit d’écriture.

<a id="t-013"></a>

### T-013 · Invalider la confirmation quand le support change

Livraison · à traiter · risque élevé · R3 · P3

Lier une confirmation unique au plan, à la connexion physique et au contenu de l’image.

Dépend de [T-012](#t-012).

- Un échange de carte, le retour du même chemin système, un nouveau montage ou une variation de taille invalident la confirmation.
- Chaque tentative refusée se termine sans écriture. Une nouvelle sélection et un nouvel accord sont nécessaires.

<a id="t-014"></a>

### T-014 · Copier et relire dans un fichier de test isolé

Livraison · à traiter · risque élevé · R4 · P4

Faire passer le moteur de copie à travers un support factice borné de taille connue.

Dépend de [T-008](#t-008).

- Les lectures et écritures partielles, l’erreur de synchronisation, le retrait simulé et l’annulation sont distingués.
- Un seul octet altéré fait échouer la relecture. Le témoin situé après la plage utile demeure intact.

<a id="t-015"></a>

### T-015 · Répéter le parcours complet dans une machine jetable

Livraison · à traiter · risque élevé · R3 · R4 · P3 · P4

Tester le parcours sans aucun disque physique attaché à l’environnement d’essai.

Dépend de [T-010](#t-010), [T-013](#t-013), [T-014](#t-014).

- L’image correcte, la corruption, l’annulation avant et après le premier octet ainsi que le remplacement de cible sont rejoués.
- Sur chaque scénario, le disque témoin reste identique et seul un succès relu peut être annoncé.

<a id="m3"></a>

## M3 · Carte microSD

<a id="t-016"></a>

### T-016 · Ouvrir une cible exclusive avec autorisation système

Livraison · à traiter · risque élevé · R3 · P3

Tester le chemin UDisks2 dans une machine virtuelle isolée, interface sans droits administrateur.

Dépend de [T-015](#t-015).

- L’autorisation refusée, un verrou concurrent et une identité différente après ouverture interdisent toute écriture.
- Le descripteur est fermé à chaque sortie. Aucun chemin arbitraire ni commande générique ne peut être transmis avec des privilèges.

<a id="t-017"></a>

### T-017 · Écrire et vérifier un support USB virtuel de bout en bout

Livraison · à traiter · risque élevé · R3 · R4 · P3 · P4

Câbler le moteur à la cible exclusive, synchroniser puis relire la plage écrite avant personnalisation.

Dépend de [T-016](#t-016).

- Une trace expurgée distingue validation, écriture, synchronisation, vérification et retrait sûr.
- Le programme ne rouvre jamais la cible par son seul nom après une erreur. La relecture détecte une altération contrôlée.

<a id="t-018"></a>

### T-018 · Préparer le premier accès hors du magasin Nix

Livraison · à traiter · risque élevé · R5 · R7 · P5 · P7

Définir un profil d’initialisation explicitement pris en charge après relecture de l’image.

Dépend de [T-017](#t-017).

- Un support de test fraîchement créé permet une première connexion sans mot de passe commun. Aucun secret ne transite par Git, le magasin Nix, les arguments ou le rapport.
- Un montage inattendu, un chemin symbolique ou une personnalisation interrompue bloquent le statut prêt. Les profils non gérés donnent une instruction manuelle claire.

<a id="t-019"></a>

### T-019 · Faire relire le parcours destructif avant tout essai matériel

Opération · à traiter · R3 · R4 · R7 · P3 · P4 · P7

Confier la revue de conception et une contre-épreuve indépendante à des personnes qui n’ont pas écrit le moteur.

Dépend de [T-018](#t-018).

- Les cas de substitution et de supports actifs sont rejoués en machine jetable avec preuve de non-écriture.
- Les anomalies critiques ou élevées sont traitées et revérifiées avant de proposer un essai sur carte.

<a id="t-020"></a>

### T-020 · Qualifier la carte sur Raspberry Pi 5 avec et sans HDMI

Opération · à traiter · R4 · R5 · P4 · P5

Utiliser exclusivement une carte de test identifiée et autorisée par la personne présente. Préserver la carte d’origine.

Dépend de [T-019](#t-019).

- Le test consigne l’image exacte, le résultat de la copie et le démarrage après retrait et réinsertion.
- Connexion, Plasma, Labwc, écran seul, double écran, toucher des neuf zones et redémarrage sont notés séparément. Tout résultat inconnu le reste.

<a id="m4"></a>

## M4 · Clé d’installation

<a id="t-021"></a>

### T-021 · Définir les prérequis d’une installation PC sans réseau

Étude · à traiter · R1 · R6 · P1 · P6

Décrire le profil PC de référence et la séparation entre système temporaire et système final.

Dépend de [T-001](#t-001), [T-004](#t-004).

- Les composants de démarrage UEFI, la correspondance des partitions et la fermeture du système cible sont listés.
- La note rend explicites les limites de prise en charge du chiffrement, du double démarrage et du matériel non reconnu.

<a id="t-022"></a>

### T-022 · Produire une image d’installation autonome pour un PC UEFI

Livraison · à traiter · risque élevé · R2 · R6 · P2 · P6

Exporter un média hybride testable sur stockage USB virtuel avec le système final préconstruit.

Dépend de [T-008](#t-008), [T-021](#t-021).

- Le média démarre sans carte réseau dans une machine x86_64 UEFI vide et retrouve tous les éléments du profil.
- Une fermeture incomplète est détectée avant toute demande de partitionnement.

<a id="t-023"></a>

### T-023 · Faire choisir le disque final depuis le système temporaire

Livraison · à traiter · risque élevé · R3 · R6 · P3 · P6

Afficher de nouveau les supports sur la machine cible. Aucune sélection de la machine de préparation ne peut être réutilisée.

Dépend de [T-013](#t-013), [T-022](#t-022).

- La clé de démarrage et les disques protégés sont exclus. Un second accord identifie le disque entier qui sera remplacé.
- Sans choix clair ou en cas d’annulation, les deux disques de test gardent leurs empreintes.

<a id="t-024"></a>

### T-024 · Installer le profil et redémarrer sans clé ni réseau

Livraison · à traiter · risque élevé · R5 · R6 · R7 · P5 · P6 · P7

Limiter le premier cas à un disque virtuel entier dédié, avec plan de partitions explicite et premier accès documenté.

Dépend de [T-017](#t-017), [T-023](#t-023).

- La machine démarre sur le disque final seul et ouvre la session attendue. La révision concorde avec le manifeste.
- Le disque témoin garde son empreinte. Une interruption après partitionnement donne un état incomplet et une procédure de récupération.

<a id="t-025"></a>

### T-025 · Rejouer l’installation sur une seconde machine virtuelle vierge

Opération · à traiter · R3 · R6 · P3 · P6

Confier la qualification à un testeur indépendant. Archiver un compte rendu expurgé.

Dépend de [T-024](#t-024).

- Un essai sans réseau réussit avec la clé présentée comme disque USB. La clé retirée, le système démarre deux fois.
- Le testeur échange les ordres des disques et essaie une cible trop petite. Aucune écriture ne touche le témoin.

<a id="m5"></a>

## M5 · Candidat Linux

<a id="t-026"></a>

### T-026 · Préparer une distribution Linux et sa fiche de compatibilité

Livraison · à traiter · risque normal · R1 · R7 · P1 · P7

Rassembler un paquet de test, son empreinte, le guide de récupération et les limitations observées.

Dépend de [T-020](#t-020), [T-025](#t-025).

- Un poste Linux vierge peut ouvrir le paquet et passer le diagnostic de prérequis. Les variantes non qualifiées restent signalées.
- La publication reste une décision distincte du responsable du projet. Aucune diffusion automatique.
