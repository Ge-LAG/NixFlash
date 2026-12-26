# Vision de NixFlash

**Fondations validées par le responsable produit le 25 décembre 2026.** Les fonctions restent des objectifs tant que leurs preuves ne sont pas publiées.

<!-- FONDATIONS:DEBUT -->
## Partie A · Fondations

### La promesse

Je choisis ma configuration NixOS et la machine à laquelle elle est destinée. NixFlash m'aide à préparer soit un support qui fera directement tourner mon système, soit une clé qui l'installera sur un autre disque. Je peux aussi repartir avec l'image seule.

### Pour qui

- La personne qui équipe un Raspberry Pi depuis son ordinateur veut retrouver son bureau et ses réglages dès le premier démarrage. Elle renonce si elle doit deviner quels pilotes ou fichiers lui manquent.
- La personne qui réinstalle un PC veut préparer la clé chez elle puis pouvoir travailler sur place sans connexion. Elle renonce si elle risque de perdre le contenu du mauvais disque.
- La personne qui maintient plusieurs configurations veut savoir quelle révision a produit chaque support et pouvoir refaire une image sans reprendre de réglages de mémoire.

### Ce qui n'est pas négociable

Le logiciel explique ce qu'il s'apprête à lire, à exécuter et à effacer. En cas de doute sur la destination, il bloque l'écriture. Une autorisation de construire une image n'autorise aucun effacement. Aucun secret personnel ne doit apparaître dans les fichiers partagés, les rapports ou les images génériques.

### Ce que le produit ne sera jamais

Un outil qui efface en arrière-plan, qui transforme silencieusement une configuration conçue pour un autre matériel ou qui promet qu'un ordinateur démarrera sur la seule foi d'une copie réussie.

### Comment saura-t-on que c'est réussi

R1. Avant la construction, je peux nommer la machine, la version choisie et le type de support obtenu. Si une information manque, je connais la prochaine action utile.

R2. Je peux exporter une image vérifiable sans connecter de support amovible. Je retrouve sa taille, son empreinte et la révision utilisée.

R3. Si je retire une carte, branche un autre support ou sélectionne un disque en cours d'utilisation, l'écriture ne commence pas ou s'arrête. Le logiciel me demande une nouvelle sélection.

R4. Une image différente à la relecture ou une opération interrompue donne un échec explicite. Je sais si je dois reprendre depuis le début.

R5. Avec le profil de référence, je peux ouvrir ma session sur le Raspberry Pi, utiliser le bureau prévu et retrouver mes réglages après redémarrage.

R6. Depuis une clé préparée à l'avance, je peux installer le système choisi sans réseau puis démarrer sans la clé. Le deuxième disque garde son contenu intact.

R7. Je peux transmettre le rapport de diagnostic expurgé sans exposer mes identifiants, le chemin de mon dossier personnel ou l'adresse d'un dépôt privé.

### Comment arbitrer

Protéger les données passe avant la rapidité. Établir le résultat réellement observé passe avant l'affichage d'une réussite. Une fonction limitée à un matériel testé est préférable à une compatibilité plus large supposée.

### Décisions déjà prises

Les trois orientations suivantes reprennent la demande initiale. Elles restent soumises à la validation de cette partie.

- D1. Pour le Raspberry Pi, préparer une carte qui contient directement le système final afin d'éviter une deuxième installation sur le petit écran.
- D2. Pour un PC à équiper, distinguer la clé qui démarre l'installateur du disque qui recevra le système. La destination finale ne sera choisie que sur ce PC.
- D3. Partir de la configuration complète fournie par la personne pour conserver ses choix et éviter une nouvelle saisie.

### Ce que le PO garde pour lui

Le responsable produit tranche les changements de promesse, les engagements financiers, le choix de licence et les publications de versions. Seule la personne présente devant la machine peut confirmer l'effacement du support qu'elle a identifié.

### Ce que seul un humain peut juger

La lisibilité des avertissements, la reconnaissance de deux lecteurs semblables et le confort réel du bureau sur le petit écran exigent des essais humains. Une simulation ne valide pas le tactile du Raspberry Pi.

<!-- FONDATIONS:FIN -->

## Partie B · Vision vivante

### Les parcours attendus

P1. Je choisis un projet local et vois deux machines possibles. Je reconnais le profil voulu et son architecture. Si mon ordinateur ne sait pas le construire, je lis ce qui manque avant de choisir une carte.

P2. Je construis une image sans lecteur de cartes. Je suis les étapes, je peux arrêter le calcul et je récupère un fichier complet accompagné de sa fiche. Un fichier incomplet reste signalé comme tel.

P3. Je choisis ma microSD parmi deux supports de même capacité. Le récapitulatif nomme la cible et rappelle la perte de son contenu. Si j'échange les cartes juste avant de confirmer, la sélection expire.

P4. La copie se termine, puis la relecture commence. Une différence, une déconnexion ou une annulation laisse une instruction de récupération claire. Je peux conserver l'image pour recommencer.

P5. Sur le Pi, j'ouvre ma session et je contrôle l'écran tactile. Si le bureau principal échoue, je peux sélectionner le bureau de secours. Je refais le test après un démarrage sans écran externe.

P6. Je démarre le PC sur la clé sans connexion Internet, je retrouve le profil prévu et je sélectionne le disque d'installation. Je dois confirmer ce second effacement. Je retire la clé et vérifie que le PC redémarre seul.

P7. Si la construction échoue, je consulte le détail local puis je prévisualise un rapport partageable. Les données privées restent sur ma machine et aucun envoi n'est automatique.

### Les grandes fonctions

Choisir une configuration de confiance, vérifier les prérequis, construire et conserver une image, identifier le support, écrire puis relire, préparer le premier accès et guider les essais. L'installation sur disque se déroule dans une étape distincte sur la machine cible.

### L'expérience et le ton

Le français est proposé en premier, avec une version anglaise. Les écrans différencient toujours la source, la machine de destination et le support à effacer. Chaque erreur nomme l'étape, ce qui a changé et ce qui peut être repris. La couleur ne porte jamais seule une alerte.

### Hypothèses de l'agent PO

Hypothèse 1. Commencer sur un poste Linux, avec un projet local dont les versions sont fixées. Cette limite permet de tester le parcours de bout en bout avant d'ajouter la connexion à des hébergeurs.

Hypothèse 2. Commencer par une image pour Raspberry Pi 5 et une clé pour PC 64 bits récent. Chacun aura son propre protocole de validation.

Hypothèse 3. Proposer d'abord une interface de bureau qui fonctionne avec un clavier ordinaire, puis évaluer la conduite depuis un petit écran tactile.

### Pistes retenues pour la suite

Évaluer l'import de dépôts distants, l'utilisation depuis Windows, les installations chiffrées et le déploiement à distance après les validations locales.

## Journal des évolutions

<!-- JOURNAL -->

- 2026-12-25 · Partie A et décisions D1–D3 validées. MVP M1–M4 virtuel, images synthétiques acceptées pour les preuves initiales, stack Rust/Tauri 2/React confirmée. Aucun essai sur support physique autorisé.
