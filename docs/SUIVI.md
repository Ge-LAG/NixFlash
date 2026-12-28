# Suivre une construction NixOS

Le suivi commence après l’accord sur le projet et sa révision. Il concerne la tâche lancée depuis cette version de NixFlash. Il ne rejoint pas une construction déjà lancée, ne modifie pas le système cible et ne demande aucun support.

## Depuis le bureau ou le terminal

Dans la fenêtre native, choisir le profil, puis les options souhaitées avant de cliquer sur **Construire et exporter**. Les deux cases sont désactivées par défaut. La démonstration du navigateur n’interroge aucun capteur.

Dans Konsole, pour une nouvelle construction sans ouverture d’Imager, utiliser par exemple la commande suivante avec un clone de confiance.

```bash
bash scripts/pi.sh "$HOME/DEV/mon-pi" --profile pi5 --eco --notify
```

| Choix | Effet |
| --- | --- |
| Sans option | Le suivi apparaît sur le terminal interactif. Le profil actif reste inchangé. |
| `--eco` | Demande au service de profils du poste de maintenir le mode économie pendant le calcul, l’export et la relecture. |
| `--notify` | Demande au bureau Linux une notification locale de réussite ou d’échec. |
| `--no-progress` | Désactive le tableau de bord en terminal. |
| `--progress` | Autorise les relevés sur la sortie d’erreur même si elle est redirigée. Un fichier ainsi créé peut contenir des noms de composants et des mesures locales. |

Les commandes `pi` et `export` acceptent ces options pour une construction réelle. La sortie standard conserve son JSON. L’inspection et la simulation refusent les options de suivi. Une opération courte peut se terminer avant le premier relevé.

## Interpréter le tableau

1. **Préparation**. NixFlash contrôle les conditions de lancement et, si demandé, vérifie le mode Éco.
2. **Construction Nix**. Un composant actif, les constructions simultanées et les substitutions en cours apparaissent selon les événements reçus. Le compteur terminé / prévu concerne les constructions Nix. Le total peut évoluer. La substitution d’un paquet depuis un cache, la durée d’une compilation et la taille de l’image ne se déduisent pas de ce compteur.
3. **Export**. NixFlash écrit les octets bruts en calculant leur SHA-256, avec décompression si nécessaire.
4. **Relecture**. Le logiciel relit l’image et compare sa taille et son empreinte au manifeste. Une réussite concerne ces fichiers uniquement. L’ouverture éventuelle d’Imager intervient ensuite.

Le suivi utilise les événements `internal-json` émis sur la sortie d’erreur de Nix. Ce format interne peut évoluer. Des événements absents ou inconnus, un cache déjà rempli ou une longue étape sans nouveau message peuvent laisser le détail vide. Le temps écoulé reste visible. Aucun pourcentage global ou délai de fin n’est extrapolé.

La charge CPU et la RAM concernent l’ensemble de la machine locale, y compris si le calcul est délégué à un constructeur distant. Le premier calcul CPU nécessite deux relevés. La température provient d’une sonde processeur ou SoC reconnue, notamment Tctl sur certains processeurs AMD. Les watts AMDGPU correspondent au capteur GPU ou APU disponible. Ils ne mesurent pas la consommation à la prise. Une mesure inconnue reste indisponible. Le suivi ne règle aucun seuil thermique.

## Mode Éco et notification

Le profil est lu avec `powerprofilesctl get`. L’option Éco utilise un maintien temporaire par `powerprofilesctl launch --profile power-saver`. Le profil concerne tout l’ordinateur. NixFlash contrôle le profil actif avant de lancer Nix. Si le service ou le profil manque, la tâche est refusée. Vérifier le service ou relancer sans cette option. Une intervention manuelle ou un redémarrage du service peut interrompre le maintien. Le suivi le signale si la lecture ne confirme plus le mode Éco. Aucune réactivation forcée n’a lieu.

À la fin du calcul et de la vérification, NixFlash ferme le canal du programme de maintien, y compris en cas d’erreur. Le service décide ensuite du profil selon les autres demandes encore actives. NixFlash ne lance jamais `powerprofilesctl set`. Le maintien ne bloque pas la mise en veille. Pour contrôler le comportement depuis un second terminal Linux, utiliser `powerprofilesctl get` et `powerprofilesctl list-holds` avant, pendant et après l’essai.

La notification passe par `notify-send` si le bureau l’autorise. Elle ne contient ni chemin, ni profil de projet, ni journal Nix. L’annulation dans la fenêtre native peut aussi générer une notification. Une interruption brutale du processus ou Ctrl+C dans le terminal ne garantit ni notification ni nettoyage des fichiers temporaires.

## Vérifier sans carte

- Lancer les [contrôles du projet](../README.md#contrôles) sur Linux. Les tests emploient de faux événements Nix, des capteurs simulés, des fichiers temporaires et un faux service de profils. Le test de construction Nix hors ligne est réservé à la machine jetable de la CI.
- Avec une image de test, vérifier les états sans métriques et sans total, puis l’annulation, la relance et la relecture. Ne pas sélectionner de périphérique.
- Vérifier le profil et l’absence de maintien résiduel après une réussite et un échec. Contrôler la réception de la notification sur le bureau utilisé.
- Comparer le JSON exporté au manifeste. Les mesures de la machine, journaux et noms de composants actifs ne sont ajoutés ni au manifeste ni au rapport de diagnostic.
