# Profils de référence — gabarits non qualifiés

Ces fichiers déclarent les trois cibles du MVP : Pi 5 HDMI, Pi 5 TFT et installateur PC UEFI. Ils ne constituent pas une compatibilité affirmée. Le module TFT/tactile ILI9486/ADS7846, Plasma/Labwc et le contenu hors ligne de l’installateur restent à implémenter et à qualifier.

Nix est absent de l’environnement de développement : aucun `flake.lock` valide n’a été fabriqué et aucune construction n’est revendiquée. Sur un poste Linux autorisé, examiner le code puis générer le verrou avec `nix flake lock` avant toute utilisation. Les parcours automatisés utilisent exclusivement les images synthétiques des tests, explicitement marquées `NOT BOOTABLE`.
