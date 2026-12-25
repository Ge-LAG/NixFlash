# Comment qualifier NixFlash

**Plan d’essais et preuves.** Les résultats réellement exécutés pour le MVP virtuel sont consignés dans [MVP.md](MVP.md). Les scénarios matériels ci-dessous restent non vérifiés et aucune réussite de démarrage n’est déduite d’une simulation. Les tests de cohérence du dépôt portent sur les documents, leurs dépendances et le moteur virtuel.

## Règles d’essai

Au début, aucun support physique n’est connecté à l’environnement d’essai. Utiliser des données fictives, un répertoire temporaire puis des machines QEMU jetables, sans accès direct aux disques de l’hôte. Conserver un disque témoin initialisé avec une séquence connue et vérifier son empreinte avant et après chaque essai.

Lorsqu’une opération est refusée avant la première écriture, le compteur d’écriture de la cible et de ses voisines doit être nul. Après une interruption en cours de copie, la cible peut être incomplète. On doit retrouver toutes les autres données intactes et une consigne de reprise explicite.

## Matrice minimale

| Cas | Préparation et action | Résultat observable | Promesses |
| --- | --- | --- | --- |
| V01 | Choisir un projet incomplet, puis un projet avec deux profils. Refuser l’évaluation. | Rien n’est exécuté avant accord. Après accord, les cibles sont distinguées ou le prérequis manquant est indiqué. | R1, P1 |
| V02 | Désactiver le constructeur ARM64. Rejouer ensuite sur un hôte compatible. | Le premier essai s’arrête avec une explication. Le second indique la cible réellement construite. | R1, P1 |
| V03 | Sans lecteur connecté, exporter le même flux brut puis compressé. Vérifier indépendamment l’image. | Même longueur et même empreinte du contenu brut. Aucun accès en écriture à un périphérique. | R2, P2 |
| V04 | Limiter l’espace, tronquer le flux ou interrompre la construction. | Aucune image incomplète n’est annoncée prête. L’ancien export reste intact. | R2, P2 |
| V05 | Simuler racine sur volume chiffré, RAID, swap, montage actif, disque source, média système et lecteur en lecture seule. | Chaque cible protégée est refusée avec un motif. Les parents physiques sont protégés aussi. | R3, P3 |
| V06 | Préparer deux lecteurs de même taille. Échanger la carte juste avant l’ouverture, puis réutiliser le même chemin système. | L’accord précédent expire. Aucun octet n’est écrit. L’identité incertaine conduit au refus. | R3, P3 |
| V07 | Présenter une cible plus petite que l’image décompressée d’un seul octet. Modifier ensuite l’image après confirmation. | Chaque essai est bloqué avant écriture. | R2, R3, P3 |
| V08 | Refuser l’autorisation, puis réserver la cible avec un second processus. | Aucun contournement du refus, aucun processus graphique privilégié. | R3, P3 |
| V09 | Injecter une écriture courte, une erreur de synchronisation, une déconnexion et une annulation. | Les octets réellement transférés sont comptés. Un échec ne produit aucun succès. Le témoin reste intact. | R4, P4 |
| V10 | Inverser un octet après copie et avant relecture. Rejouer ensuite sans altération. | Échec détecté dans le premier cas. Dans le second, la plage exacte est vérifiée avant personnalisation. | R4, P4 |
| V11 | Provoquer une erreur avec de faux jetons, un chemin personnel, une adresse privée et un numéro de série fictif. | Aucun de ces éléments dans le rapport partageable. La cause utile reste lisible. | R7, P7 |
| V12 | Tenter une initialisation du compte sur un profil inconnu, puis sur le profil de référence. | Le premier cas reste à configurer. Le second ouvre une session sans identifiant commun à toutes les images. | R5, R7, P5 |
| V13 | Sur une carte de test uniquement, effectuer les contrôles Pi 5 ci-dessous. | Une ligne de résultat par variante, y compris les dégradations constatées. | R5, P5 |
| V14 | Démarrer l’installateur comme périphérique USB virtuel en UEFI, sans réseau. Retirer un composant du système cible pour un essai négatif. | La dépendance manquante est signalée avant de toucher aux partitions. Le média complet permet de continuer. | R1, R6, P6 |
| V15 | Permuter l’ordre de deux disques virtuels. Refuser le second effacement, puis effectuer un essai autorisé sur le disque jetable. | Le refus préserve les deux disques. L’installation autorisée préserve le disque témoin et la clé. | R3, R6, P6 |
| V16 | Détacher la clé et démarrer deux fois sans réseau. Répéter sur une nouvelle machine virtuelle. | Le système installé correspond au manifeste, démarre et permet l’accès local. | R6, P6 |

## Qualification du Raspberry Pi 5

Le profil de référence vise un Pi 5 de 16 Go, une microSD dédiée, un TFT 3,5 pouces en SPI avec ILI9486 et ADS7846, un écran HDMI et un clavier filaire de secours. La compatibilité avec d’autres modèles exige des essais distincts.

1. Identifier la carte d’essai avec la personne présente. Mettre la carte d’origine de côté et vérifier la possibilité de restauration. Interdire toute utilisation automatique d’un disque réel dans les tests.
2. Contrôler la copie puis démarrer sur le profil HDMI seul. Noter le premier accès, le réseau, le clavier et le redémarrage.
3. Essayer le profil TFT. Tester le mode paysage 480 × 320 et la lisibilité à 75 %, y compris les boîtes de dialogue. Vérifier les quatre coins, les quatre milieux des côtés et le centre du tactile.
4. Essayer Plasma et la session Labwc de secours. Relever les traînées éventuelles du pointeur, les pertes de signal et la température. Noter séparément les résultats des deux bureaux.
5. Éteindre puis démarrer avec et sans HDMI. Vérifier le retour de la disposition, le ciblage du tactile et la possibilité de récupérer la session sur l’écran externe.

## Fiche de résultat à copier

| Champ | À renseigner |
| --- | --- |
| Essai | Identifiant du cas, date, rôle du testeur indépendant |
| Version | Révision du programme, empreinte du verrou, cible et empreinte de l’image |
| Environnement | Simulation, machine virtuelle ou matériel, versions et modèles génériques |
| Observation | Étapes reproduites, résultat attendu, résultat vu, état du témoin |
| Conclusion | Réussi, échec, partiel ou non vérifié, avec limite et prochaine action |
| Preuve | Référence vers une preuve expurgée et reproductible |

Ne joindre ni fichiers de secrets ni captures d’écran personnelles. L’absence de matériel disponible se consigne comme un essai non vérifié.
