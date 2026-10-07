# Charte graphique IOM — jetons relevés

Source : feuilles de style du site https://ehsa.iom.int/countries/madagascar (relevé du 7 oct. 2026). À confirmer par le client (question Q17 du backlog : charte officielle, logo et modèles).

## Typographie
- Famille : **Noto Sans** (repli Arial, Verdana, sans-serif), via Google Fonts.
- Texte courant 16 px / 400, couleur `#444444`.
- H1 40 px / 700, H3 20 px / 700, couleur `#0033A0`. H2 32 px / 500, couleur `#444444`.
- Liens et boutons : 700, couleur `#0033A0`.

## Couleurs d'interface observées
| Usage | Valeur |
|---|---|
| Bleu IOM principal (titres, liens, boutons) | `#0033A0` |
| Fond de page | `#F2F2F2` |
| Surface (navigation, cartes) | `#FFFFFF` |
| Texte | `#444444` |
| Texte sur fond sombre (pied de page) | `#FFFFFF` |

## Palette complète du site (variables CSS)
- **Bleus** : 950 `#000D29`, 900 `#00105B`, 850 `#0F2450`, 800 `#001A52`, 750 `#052873`, 700 `#072870`, 650 `#002F94`, 600 `#0035AD`, 550 `#0052A4`, 500 `#0134A0`, 450 `#2478CC`, 400 `#0075DD`, 350 `#2066BB`, 300 `#4066B8`, 250 `#3B689A`, 200 `#00ADEF`, 150 `#759AD4`, 100 `#7CB3E9`, 80 `#8098D0`, 60 `#99ADD9`, 50 `#AEC3E5`, 40 `#D9E0F1`, 30 `#D7E1F2`.
- **Sarcelle** : 600 `#00729E`.
- **Gris** : 950 `#1F1F1F`, 900 `#00123A`, 850 `#273744`, 800 `#333333`, 750 `#304969`, 700 `#525A6D`, 650 `#555555`, 600 `#656565`, 550 `#7E7E7E`, 500 `#999999`, 450 `#AAAAAA`, 400 `#B5B3B3`, 350 `#BEBDBD`, 300 `#B3C2E3`, 250 `#CCCCCC`, 200 `#D9D9D9`, 150 `#CED4DA`, 100 `#DEE2E6`, 80 `#E9E9E9`, 60 `#EEEEEE`, 50 `#E5E5E5`, 30 `#F5F6FA`, 10 `#FDFDFD`.
- **Rouges** : 950 `#850109`, 900 `#8A1F43`, 800 `#BD1A65`, 700 `#C5293D`, 600 `#E4263B`, 200 `#F2BEC1`, 150 `#F8DEE0`, 100 `#FFCCCB`, 50 `#FFDCDC`.
- **Orange** : 600 `#FF8D57`, 500 `#FA9D27`.

## Écart avec la maquette
La maquette `mdp-v2.html` utilise Manrope et Source Serif 4, avec un bleu `#1F4FD8` / `#0B2B5B`. Pour s'aligner sur l'IOM : Noto Sans, bleu principal `#0033A0`. À arbitrer par l'`ux-designer`, avec contrôle du contraste (R-NF-20) et d'une échelle lisible par les daltoniens pour la carte.

## Logo
Fichiers fournis (SVG, viewBox 190×47, version « 75 ans, 1951–2026 » du site IOM) dans `docs/design/brand/` :
- `iom-logo-75-white.svg` : version blanche, pour fonds bleus ou sombres (en-tête et barre latérale).
- `iom-logo-75-blue.svg` : version bleue `#0033A0`, pour fonds clairs.

Le texte masqué du SVG d'origine (« East, Horn and Southern Africa », `display: none`) a été retiré. À copier dans `apps/web/public/brand/` au moment de l'intégration. Respecter les règles d'usage de la marque IOM ; le logo anniversaire devra être remplacé par la version courante si le client le demande (question Q17).
