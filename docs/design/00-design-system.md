# 00 - Design system MDP (charte IOM)

Ticket UX-01, révision « charte IOM ». Sources : `docx/mdp-v2.html` (structure, composants, comportements), `docs/design/iom-brand-tokens.md` (jetons relevés sur le site IOM, à confirmer par le client, question 17), logos dans `docs/design/brand/`. Exigences : R-NF-17, R-NF-18, R-NF-20, R-VW-1, R-DB-8, R-CT-4, R-CT-5.
Destinataires : `frontend-workflow-admin` (socle : layout, thème, i18n, composants communs), `frontend-dashboards`, `frontend-map`.

Convention : « maquette » = `docx/mdp-v2.html`. Toutes les valeurs de couleur de ce document sont définitives pour le développement, sous réserve de la confirmation de la charte (§13). Les couleurs marquées « dérivée » ne figurent pas dans la palette IOM relevée : elles sont calculées (teinte plus claire ou plus sombre d'une couleur de la palette) pour garantir un contraste que la palette seule ne donne pas.

---

## 1. Principes

1. Institutionnel et sobre : fond gris clair, cartes blanches, bleu IOM `#0033A0` pour l'action et les titres, orange pour le provisoire, rouge pour l'erreur ou le rejet.
2. L'état des données est toujours visible (R-VW-1) : étiquette d'état, bandeau provisoire, horodatage.
3. La couleur ne porte jamais seule une information (R-NF-20) : mot, signe, forme, motif ou icône en plus.
4. Aucune chaîne en dur : tout texte passe par next-intl (R-NF-17). Aucune valeur métier (projet, site, indicateur) en dur dans un composant.
5. Aucune ressource externe au runtime (R-CT-5, R-MP-9) : police, logo et fonds de carte auto-hébergés.
6. La palette est entièrement tokenisée : si le client fournit une charte différente (question 17), seuls les tokens changent.

## 2. Tokens de couleur

Variables CSS sur `:root`. Thème sombre : `:root[data-theme="dark"]`, ou `prefers-color-scheme: dark` si aucun `data-theme` n'est posé (comportement de la maquette, conservé).

### 2.1 Surfaces, encres, lignes

| Token | Clair | Sombre | Origine / usage |
|---|---|---|---|
| `--bg` | `#F2F2F2` | `#000D29` | Fond de page. Clair : charte. Sombre : bleu 950 |
| `--surface` | `#FFFFFF` | `#0F2450` | Cartes, champs. Sombre : bleu 850 |
| `--surface-2` | `#F5F6FA` | `#0A1D4A` (dérivée) | Survol de ligne, blocs secondaires. Clair : gris 30 |
| `--line` | `#D9D9D9` | `#304969` | Bordures de cartes, séparateurs (décoratif). Gris 200 ; sombre : gris 750 |
| `--line-2` | `#E9E9E9` | `#1B3166` (dérivée) | Séparateurs internes, pistes de barres. Gris 80 |
| `--field-border` | `#7E7E7E` | `#7E7E7E` | Bordure des champs et des contrôles (≥ 3:1 : 4,06 sur blanc, 3,73 sur `--surface` sombre). Gris 550 |
| `--ink` | `#444444` | `#F2F2F2` | Texte courant. Charte |
| `--ink-2` | `#555555` | `#CED4DA` | Texte secondaire. Gris 650 ; sombre : gris 150 |
| `--ink-3` | `#656565` | `#B5B3B3` | Texte tertiaire, axes, `th`. Gris 600 ; sombre : gris 400 |

### 2.2 Marque et actions

| Token | Clair | Sombre | Usage |
|---|---|---|---|
| `--brand` | `#0033A0` | `#7CB3E9` | Bleu IOM : titres h1/h3, liens, boutons primaires, focus, sélection, série 1. Sombre : bleu 100 |
| `--brand-deep` | `#00105B` | `#AEC3E5` | Structure foncée, fin de rampe, texte sur surbrillance. Bleu 900 ; sombre : bleu 50 |
| `--brand-soft` | `#D9E0F1` | `#1A2F66` (dérivée) | Fond de sélection, état « En revue ». Bleu 40 |
| `--series-2` | `#2478CC` | `#759AD4` | Série 2 des graphiques (trait pointillé). Bleu 450 ; bleu 150 |
| `--on-solid` | `#FFFFFF` | `#000D29` | Texte posé sur un fond plein (`--brand`, `--danger`, `--ok`) |
| `--topbar-bg` | `#0033A0` | `#00105B` | Barre supérieure (voir §6) |
| `--on-topbar` | `#FFFFFF` | `#FFFFFF` | Texte et icônes sur la barre supérieure |

### 2.3 États sémantiques

La palette IOM relevée ne contient pas de vert. Les états « validé », « succès » et « hausse favorable » passent donc au **sarcelle** (`#00729E`, palette). Ce choix évite aussi la confusion rouge/vert chez les daltoniens.

| Rôle | Fond doux | Texte / trait | Plein | Clair | Sombre |
|---|---|---|---|---|---|
| Provisoire, avertissement (orange) | `--warn-soft` | `--warn-ink` | `--warn` | soft `#FFF1DC` (dérivée), ink `#8A4B00` (dérivée), plein `#FA9D27` (orange 500) | soft `#3A2A0F` (dérivée), ink `#FA9D27`, plein `#FA9D27` |
| Validé, succès (sarcelle) | `--ok-soft` | `--ok-ink` | `--ok` | soft `#DCEEF5` (dérivée), ink `#005F85` (dérivée), plein `#00729E` (sarcelle 600) | soft `#0B3A4F` (dérivée), ink `#5BC0E8` (dérivée), plein `#5BC0E8` |
| Rejeté, erreur, baisse (rouge) | `--danger-soft` | `--danger-ink` | `--danger` | soft `#F8DEE0` (rouge 150), ink `#850109` (rouge 950), plein `#C5293D` (rouge 700) | soft `#4A0F1A` (dérivée), ink `#F2BEC1` (rouge 200), plein `#F08A93` (dérivée) |

Orange 600 `#FF8D57` et rouges 600/800 de la palette sont réservés aux illustrations et graphiques secondaires ; les messages d'erreur utilisent `--danger`.

### 2.4 Carte (niveaux et rampe)

| Token | Clair | Sombre |
|---|---|---|
| `--sea` | `#E3F0F8` (dérivée) | `#00123A` (gris 900) |
| `--land` / « pas de donnée » | `#FFFFFF`, avec hachures `#B5B3B3` | `#0F2450`, avec hachures `#304969` |
| `--coast` | `#3B689A` (bleu 250) | `#3B689A` |
| Limite de district | `#FFFFFF` 0,8 px | `#00123A` 0,8 px |
| `--c1` | `#D9E0F1` (bleu 40) | `#1A3F8C` (dérivée) |
| `--c2` | `#AEC3E5` (bleu 50) | `#2F63B8` (dérivée) |
| `--c3` | `#759AD4` (bleu 150) | `#5B86CC` (dérivée) |
| `--c4` | `#3B689A` (bleu 250) | `#8FB0E0` (dérivée) |
| `--c5` | `#0033A0` (bleu 500) | `#C2D5F0` (dérivée) |
| `--c6` | `#00105B` (bleu 900) | `#EAF0FA` (dérivée) |

**Échelle choroplèthe (R-NF-20).** Rampe monoteinte bleue, 6 classes, monotone en luminosité. Mesures (CIE L*) :

| | c1 | c2 | c3 | c4 | c5 | c6 | Écart minimal entre classes |
|---|---|---|---|---|---|---|---|
| Clair, L* | 89,1 | 78,3 | 63,0 | 43,0 | 26,5 | 10,0 | 10,8 (niveaux de gris) |
| Clair, après simulation daltonisme (deutéranopie, protanopie, tritanopie) | | | | | | | 10,0 à 11,4 |
| Sombre, L* (plus clair = plus fort) | 28,6 | 42,7 | 55,7 | 71,1 | 84,7 | 94,6 | 10,0 (niveaux de gris) ; 9,2 à 10,5 daltonisme |

Interprétation : l'écart de luminosité entre classes voisines (≥ 9 points L*) est largement supérieur au seuil de discrimination habituel ; la rampe reste ordonnée en niveaux de gris (impression) et pour les trois types de daltonisme (simulation de Machado, sévérité 1,0). Elle ne s'appuie jamais sur l'opposition rouge/vert. Règles complémentaires :
- Légende **chiffrée** : bornes réelles de chaque classe sous chaque pastille ; la valeur est aussi dans l'infobulle et le panneau latéral. Les pas adjacents sont distinguables mais l'œil ne lit pas de valeur exacte sur une teinte.
- Nombre de classes : 3 à 6, configurable par indicateur ; défaut 6. Avec moins de 6 classes, on prend des pas espacés (3 classes : c1, c4, c6).
- « Pas de donnée » : hachures diagonales, jamais une teinte de la rampe.
- Texte sur cellule : couleur choisie automatiquement pour atteindre ≥ 4,5:1 (clair : texte `--brand-deep` sur c1 à c3, blanc sur c4 à c6 : blanc sur `#3B689A` donne 5,78 ; blanc sur `#759AD4` échoue à 2,87) et halo de la couleur de fond (`paint-order: stroke`).
- Surcharge d'alerte (R-MP-4) : contour `--danger` 3 px **avec liseré blanc extérieur 1,5 px** (le rouge `#C5293D` seul fait 4,23 sur c1 mais 3,07 sur c6 et 1,95 sur c3) et badge ; jamais la couleur seule. Les contours « région prioritaire » restent en `--brand-deep` pointillé.
- Cercles proportionnels : remplissage `--brand` à 25 %, contour `--brand` 1,5 px ; sur c5 et c6 (fond foncé), contour `--on-solid` additionnel 1 px pour rester visible.
- La couleur de rampe configurable par indicateur (R-MP-2) est un identifiant de palette dans une liste fermée (bleu par défaut ; orange pour un indicateur d'alerte avec la même discipline de luminosité). Une couleur libre est refusée.

### 2.5 Contrastes vérifiés (WCAG 2.1, texte normal ≥ 4,5:1 ; graphismes et gros texte ≥ 3:1)

| Paire | Clair | Sombre | Verdict |
|---|---|---|---|
| `--ink` / `--bg` | 8,70 (`#444444` sur `#F2F2F2`) | 17,22 | OK |
| `--ink` / `--surface` | 9,74 | 13,51 | OK |
| `--ink-2` / `--bg` | 6,66 | 10,12 sur surface | OK |
| `--ink-3` / `--bg` | 5,21 | 7,25 sur surface | OK |
| `--ink-3` / `--line-2` (en-tête de tableau grisé) | 4,80 | 6,13 | OK |
| `--brand` / `--bg` (liens, titres) | 9,47 | 8,70 sur `--bg`, 6,83 sur surface | OK |
| `--brand` / `--surface` | 10,60 | 6,83 | OK |
| `--brand` / `--brand-soft` | 8,02 | 5,77 | OK |
| `--on-solid` / `--brand` (bouton primaire) | 10,60 | 8,70 | OK |
| `--on-solid` / `--danger` plein | 5,59 | 8,04 | OK |
| `--on-solid` / `--ok` plein | 5,38 | 9,32 | OK |
| `--warn-ink` / `--warn-soft` | 6,11 | 6,53 | OK |
| `--warn-ink` / `--surface` | 6,80 | 7,14 | OK |
| `--ok-ink` / `--ok-soft` | 5,91 | 5,86 | OK |
| `--danger-ink` / `--danger-soft` | 8,24 | 9,39 | OK |
| `--danger` / `--surface` | 5,59 | 6,31 | OK |
| `--danger` / `--danger-soft` | 4,39 | - | Échec léger : texte sur fond doux = `--danger-ink` |
| `--ok` (`#00729E`) / `--ok-soft` | 4,51 | - | Limite : texte sur fond doux = `--ok-ink` |
| Texte `#444444` sur `--warn` plein | 4,60 | 9,10 (`#000D29`) | OK ; pas de blanc sur orange (2,12) |
| `--warn` / `--topbar-bg` (pastille d'alerte) | 5,01 | - | OK, texte `#000D29` sur l'orange : 9,10 |
| `--danger` / `--topbar-bg` | **1,90** | - | Échec : pastille rouge interdite sur la barre bleue ; pastille orange |
| `--field-border` / `--surface` | 4,06 | 3,73 | OK (≥ 3:1, 1.4.11) |
| `--line` / `--surface` | 1,29 (gris 200) | 1,64 | Décoratif seulement |
| `--series-2` `#2478CC` / `--surface` | 4,53 | 5,28 | OK ; série 1 `#0033A0` vs série 2 : 2,34 (donc pointillés + marqueurs) |
| `--series-1` sombre `#D9E0F1` / `--surface` | - | 11,44 | OK |
| Chip pressé : `--on-solid` sur `--brand` | 10,60 | 8,70 | OK |
| Infobulle : `--bg` sur `--ink` | 8,70 | 17,22 | OK |
| Logo blanc sur `--topbar-bg` | 10,60 | 17,14 | OK |
| Pas adjacents de la rampe | voir §2.4 | voir §2.4 | OK (≥ 9 points L*) |

Gris 450/500/550/600 non listés ci-dessus : `#AAAAAA` et `#999999` échouent en texte sur fond clair ; ne pas les utiliser pour du texte.

### 2.6 Correspondance avec les tokens de la maquette

| Maquette | Nouveau token |
|---|---|
| `--ink`, `--ink-2`, `--ink-3` | idem, valeurs charte |
| `--navy` | `--brand-deep` (structure) ; la couleur des boutons, liens et titres devient `--brand` |
| `--cobalt`, `--cobalt-soft` | `--brand`, `--brand-soft` |
| `--sky` | `--series-2` (trait) ou `--line` selon l'usage |
| `--amber`, `--amber-soft` | `--warn`, `--warn-soft` (+ `--warn-ink` pour le texte) |
| `--green`, `--green-soft` | `--ok`, `--ok-soft` (sarcelle ; + `--ok-ink`) |
| `--red`, `--red-soft` | `--danger`, `--danger-soft` (+ `--danger-ink`) |
| `--c0` à `--c6` | `--c1` à `--c6` (6 classes) ; `--c0` supprimé : « pas de donnée » = hachures |
| `--sea`, `--land`, `--coast` | idem, valeurs §2.4 |

## 3. Typographie

Police unique : **Noto Sans** (400, 500, 600, 700). Pile : `"Noto Sans", Arial, Verdana, sans-serif` (repli de la charte). Plus de police à chiffres serif : la maquette utilisait Source Serif 4 pour `.num` ; les chiffres des KPI sont désormais en Noto Sans 600 avec `font-variant-numeric: tabular-nums`.
Vérification à faire à l'intégration : certaines versions de Noto Sans exposent des chiffres tabulaires par défaut, d'autres via la fonction OpenType `tnum`. Contrôler visuellement sur une colonne de nombres ; si la fonction est absente du fichier auto-hébergé, choisir un fichier qui la contient.
Auto-hébergement obligatoire (`next/font/local`, woff2 dans `apps/web`) : le site IOM charge la police depuis Google Fonts, ce qui est incompatible avec R-CT-5 et les installations hors ligne (R-MP-9, R-NF-2). Noto Sans est sous licence SIL OFL, hors de la liste « MIT, Apache 2.0, BSD » de R-CT-4 : décision à confirmer (§14).

### 3.1 Échelle

L'échelle du site institutionnel (corps 16 px, h1 40 px, h2 32 px) est pensée pour des pages éditoriales. Pour des écrans de données denses, on garde les rôles de la charte (couleurs, graisses) et on adapte les tailles.

| Rôle | Taille / interligne | Graisse | Couleur | Charte ou adaptation |
|---|---|---|---|---|
| Corps | 15 px / 1,5 | 400 | `--ink` | Charte 16 px ; 15 px en application dense (16 px sur écrans < 720 px) |
| h1 (titre d'écran) | 26 px / 1,25 | 700 | `--brand` | Charte : 40 px, 700, bleu |
| h2 (titre de section) | 20 px / 1,3 | 600 | `--ink` | Charte : 32 px, 500, `#444444`. Titre de carte : 16 px, 600 |
| h3 (titre de bloc) | 16 px / 1,35 | 700 | `--brand` | Charte : 20 px, 700, bleu |
| Lien, bouton texte | 15 px | 700 | `--brand` | Charte |
| Petit texte (`.small`) | 13 px | 400-600 | `--ink-2` | |
| Très petit (`.tiny`) | 12 px | 400-600 | `--ink-3` | Minimum de la plateforme |
| Libellé de champ | 12,5 px | 600 | `--ink-2` | |
| Étiquette de groupe (majuscules) | 12 px, interlettre 0,06 em | 700 | `--ink-3` | |
| Nombre KPI | 28 px, tabulaire | 600 | `--ink` | Remplace Source Serif 4 |
| Nombre de détail | 20 px, tabulaire | 600 | `--ink` | |
| Code | monospace 13 px | 400 | `--ink` | |

Aucun texte lisible sous 12 px (la maquette a 10 à 10,5 px dans la barre basse, le badge et les repères du curseur). Nombres : `Intl.NumberFormat(locale)` (FR : `2 709`, `97,8 %` avec espace avant `%` ; EN : `2,709`, `97.8%`), R-NF-18. Dates : `Intl.DateTimeFormat`, ordre jour-mois dans les deux langues (`en-GB`). Fuseau d'affichage Indian/Antananarivo, UTC en base.

## 4. Espacements, formes, ombres

| Token | px | Usage |
|---|---|---|
| `--sp-1` | 4 | Icône / libellé serrés |
| `--sp-2` | 8 | Gap de chips, entre champs liés |
| `--sp-3` | 12 | Barre d'outils, padding compact |
| `--sp-4` | 14 | Gap de grille de cartes |
| `--sp-5` | 16 | Padding de carte, marge mobile |
| `--sp-6` | 24 | Marge de page bureau |
| `--sp-7` | 32 | Marge de page document |

Rayons : `--r: 10px` (cartes, menus), 8 px (champs, boutons), 999 px (chips, tags), 4 px (barres, pistes, page de rapport). Ombres : `--shadow` clair `0 1px 2px rgba(0,0,0,.06), 0 4px 14px rgba(0,0,0,.06)` ; sombre `0 1px 2px rgba(0,0,0,.4), 0 4px 14px rgba(0,0,0,.35)` ; menus : `0 12px 32px rgba(0,0,0,.18)`. Pas d'ombre sur les contrôles.

Champ : bordure 1 px `--field-border`, rayon 8, hauteur 40 (la maquette utilisait `--line` à 1,29:1, insuffisant).

Mise en page (inchangée par rapport à la maquette) : topbar sticky min. 56 px ; sidenav 232 px dès 1024 px ; `main` max 1480 px ; colonne latérale carte 360 px ; colonne sections de rapport 300 px ; page de rapport 720 px ; points de rupture 720, 900, 1024, 1180 px ; safe areas `env(safe-area-inset-*)`.

## 5. Composants communs

### 5.1 Coquille (`Shell`) - `frontend-workflow-admin`
Voir §6 pour le logo, la barre supérieure et la barre latérale.
- **Topbar bleue** (`--topbar-bg`) : logo IOM blanc, nom du produit (« Mobility Data Platform », « OIM Madagascar · DTM » masqué < 720 px), cloche d'alertes, bascule de thème, langue FR/EN, menu utilisateur (avatar).
- **Barre de contexte** (blanche, sous la topbar, collante) : sélecteurs Projet, Round, pays (lecture seule) ; en mode démonstration, sélecteur de rôle. Sous 720 px : repliée dans un panneau « Contexte » (la maquette masquait ces sélecteurs, rendant le changement de round impossible sur téléphone).
- **Sidenav** (≥ 1024 px, blanche) : groupes « Suivi », « Flux de travail », « Système ». Élément actif : `aria-current="page"`, fond `--brand-soft`, texte `--brand`, barre verticale de 3 px `--brand` à gauche (forme en plus de la couleur). Compteur de validation : pastille orange avec texte `#000D29`.
- **Bottomnav** (< 1024 px) : 6 entrées, libellés courts, 12 px minimum.
- Lien d'évitement « Aller au contenu » en premier élément focalisable.
- Rôle : en production issu de la session ; sélecteur de rôle uniquement en mode démonstration (variable d'environnement), jamais en production.

### 5.2 Cloche d'alertes
Bouton 40×40 sur la barre bleue : bordure `rgba(255,255,255,.55)`, survol `rgba(255,255,255,.14)`, focus : anneau blanc 2 px, décalage 2 px. Compteur : pastille **orange** (`--warn`) avec texte `#000D29` et liseré blanc 2 px (la pastille rouge de la maquette donne 1,90 sur le bleu). Menu : popover blanc, éléments focalisables au clavier, Échap ferme, `aria-live="polite"` sur le compteur ; bouton « Prendre en compte » et « Historique des alertes » (R-AL-5).

### 5.3 Boutons
| Variante | Style |
|---|---|
| Primaire | fond `--brand`, texte `--on-solid` 600, survol `--brand` à 90 % de luminosité (`filter: brightness(.92)` en clair, `1.1` en sombre). **Une seule action pleine par groupe.** |
| Succès (`success`) | fond `--ok`, texte `--on-solid` : l'action qui valide ou approuve |
| Secondaire (défaut) | fond `--surface`, bordure `--field-border` 1 px, texte `--ink` 600 ; survol : bordure et texte `--brand`, fond `--brand-soft`. Neutre depuis le 24 nov. 2026 (décision de Fabrice : hiérarchie des boutons trop faible quand tout est bleu) ; le bleu IOM reste celui de l'action principale |
| Danger | texte `--danger-ink`, bordure `--danger`, survol `--danger-soft` ; **plein** (`--danger`, texte `--on-solid`) dans le pied d'une boîte de dialogue, où il est la décision demandée. Confirmation obligatoire |
| Discret (`ghost`) | sans bordure ni fond, texte `--brand` |
| `sm` | 32 px de haut, 13 px |
| Désactivé | opacité 0,5 ; la raison est donnée en texte adjacent |
| Sur topbar | contour blanc, texte blanc (voir §5.2) |
Hauteur 40 px, rayon 8, icône + texte avec gap 8.

### 5.3 bis Champs et formulaires
Libellé 13 px, 600, `--ink` ; astérisque `--danger-ink` ajouté par la feuille de style quand le champ porte `required`. Champ 40 px, bordure `--field-border` ; survol `--ink-2` ; focus : contour `--brand` 2 px et halo de 4 px (`--brand` à 22 %). Zone de texte : hauteur libre (96 px au moins), redimensionnable en hauteur. Largeur : un champ ne dépasse pas 560 px (720 px pour une zone de texte) et un formulaire en carte 760 px, pour qu'un formulaire ne s'étire pas sur toute la page ; dans une boîte de dialogue le champ prend toute la largeur. Boîte de dialogue : bandeau de titre séparé par un filet `--line`, pied d'actions séparé de même.

Groupes : `fieldset.ui-field` a un cadre `--line` (plus le relief du navigateur) ; `.ui-form-grid` place côte à côte des champs courts (heures, codes) ; `.ui-details` replie les réglages rarement utiles sous « Réglages avancés ». Icônes de bouton : `ui/Glyph.tsx` (`PlusGlyph`, `EditGlyph`, `TrashGlyph`, `SendGlyph`, `CheckGlyph`…), avec le texte dans les formulaires et les en-têtes.

Actions de ligne d'un tableau : `IconButton` (`ui/Button.tsx`), bouton carré de 32 px qui ne montre que l'icône (crayon, corbeille, clé, bouclier, pause, lecture). Le libellé complet (« Supprimer le canal X ») est obligatoire : il sert de nom accessible (`aria-label`) et d'infobulle (`title`), l'icône ne porte jamais seule le sens (R-NF-20). Une suppression passe toujours par `ConfirmDialog`. Listes de cases à cocher : `.ui-check-grid` (plusieurs colonnes).

### 5.4 Chip
Pilule 34 px, `aria-pressed`. Normal : fond `--surface`, bordure `--field-border`, texte `--ink-2`. Pressé : fond `--brand`, texte `--on-solid`. Groupe exclusif : `role="group"` avec libellé. Au-delà de 6 éléments : liste déroulante.

### 5.5 Tag d'état (`StateTag`) - central
Mot + puce ; **icône distincte par état** (pour l'impression en niveaux de gris, R-NF-20) : cercle vide (Reçu), demi-cercle (Provisoire), losange (En revue), coche (Validé), coche pleine (Publié), croix (Rejeté).

| État SRS | Clé | Fond / texte (clair) | Fond / texte (sombre) |
|---|---|---|---|
| Ingested | `state.ingested` | `--line-2` / `--ink-2` | `--line-2` / `--ink-2` |
| Provisional | `state.provisional` | `--warn-soft` / `--warn-ink` | idem tokens sombres |
| Under review | `state.underReview` | `--brand-soft` / `--brand` | idem |
| Validated | `state.validated` | `--ok-soft` / `--ok-ink` | idem |
| Published | `state.published` | `--brand` / `--on-solid` | `--brand` / `--on-solid` |
| Rejected / Quarantined | `state.rejected` | `--danger-soft` / `--danger-ink` | idem |

Les états viennent de `packages/shared`, jamais redéfinis côté front. Pour d'autres statuts (« Connecté », « 11 à résoudre », « Généré ») : `StatusTag tone="success|warning|info|neutral|danger"`.

### 5.6 Bandeau de données provisoires (`DataStateBanner`) - R-VW-1
Voir §7 pour le placement. Style : fond `--warn-soft`, liseré gauche 4 px `--warn`, **icône triangle d'avertissement** (pas une simple puce), mot « Provisoire » en gras `--warn-ink`, reste du texte `--ink`. Le texte est paramétrable (`admin.settings.disclaimerText`, une valeur par langue) ; il suit l'**état des données de la vue** et non le rôle (maquette) : visible si au moins un enregistrement non validé entre dans la vue, avec la part provisoire. Si tout est validé ou publié, il est remplacé par un tag « Validé » dans l'en-tête de page. Le message de rôle (vue siège, mode administration) est un bandeau d'information distinct, fond `--brand-soft`.

### 5.7 Carte de contenu (`Card`) et `WidgetFrame`
Fond `--surface`, bordure `--line`, rayon 10, ombre. En-tête : titre 16 px 600, métadonnée `--ink-3` alignée à droite, bordure basse `--line-2`. `WidgetFrame` (R-DB-1/5/6) : titre, tag d'état dominant, menu « … » (drill-to-data, CSV, XLSX, copier le lien), pied « Données au jj/mm/aaaa hh:mm · x % provisoires ». Propriété de `frontend-dashboards`.

### 5.8 KPI
Libellé 13 px 600 `--ink-2` ; valeur 28 px 600 tabulaire `--ink` ; sous-ligne 12 px `--ink-3`. Grille : 2 colonnes < 720, 3 ≥ 720, 6 ≥ 1180 ; variante à 4. Delta toujours signé, avec flèche (▲ ▼) et couleur : hausse favorable `--ok-ink`, défavorable `--danger-ink`, neutre `--ink-3`. Le sens « favorable » est une configuration de l'indicateur (une hausse des entrées n'est pas « bonne » par nature : sans configuration, delta neutre).

### 5.9 Barres (`BarRow`)
Grille 3 colonnes (libellé min. 90 px, piste, valeur). Piste `--line-2` 8 px, remplissage `--brand` (variante `--warn`, `--ok`). Mode `share` (piste = 0-100 %) ou `count` (piste = relative au maximum, valeur absolue affichée) ; la maquette mélangeait les deux (barre relative au maximum avec un pourcentage affiché).

### 5.10 Répartition (`SplitBar`) et anneau (`Donut`)
- `SplitBar` : 22 px, deux segments : « Femmes » `--series-2` `#2478CC` (texte `--on-solid`, 4,53) et « Hommes » `--brand-deep` `#00105B`. Sombre : `#759AD4` et `#AEC3E5` avec texte `#000D29`. Libellé complet par barre et `aria-label`. (La maquette utilisait un sarcelle `#4FA3A0` à 2,97 avec texte blanc.)
- `Donut` : 84 px, trait 12 px ; segments `--brand` / `--series-2` (flux), `--brand` / `--line` (oui/non). Pourcentages au plus grand reste (total 100), alternative textuelle.

### 5.11 `LineChart` (ECharts)
Série 1 `--brand` continue 2 px avec marqueurs ronds ; série 2 `--series-2` **pointillée** `6 3` avec marqueurs carrés (lisible en niveaux de gris et en daltonisme). Curseur vertical `--warn` pointillé (ou `--danger-ink` si alerte), point plein à la date. Repères `--line-2`, axes 12 px `--ink-3`. Infobulle au survol et au focus ; tableau de données alternatif.

### 5.12 `DataTable`
`th` 12 px majuscules `--ink-3` ; cellules 9×10 px ; survol `--surface-2` ; sélection `--brand-soft` (+ barre gauche 3 px) ; colonnes numériques à droite. `caption`, `scope="col"`, `aria-sort`, `aria-selected`, activation Entrée et Espace.

### 5.13 Autres
Liste clé-valeur (`.kv`, 140 px / 1fr), commentaire (avatar 30 px : initiales sur `--brand-soft` ; siège : fond `--brand-deep` avec texte `--on-solid`), infobulle de carte (`--ink` fond, `--bg` texte, aussi au focus), toast (`role="status"`, `aria-live="polite"`, ≥ 5 s pour les erreurs), curseur temporel (voir 01), barres de progression (`--ok` ; `--warn` si dégradé), page de rapport (`DocumentPreview` : police et mise en page du modèle DOCX, aperçu indicatif en Noto Sans / Arial, filets `--brand`), boîte de dialogue (focus piégé, Échap), champ de formulaire (libellé, aide, erreur `--danger-ink` avec icône, `aria-invalid`), squelette, état vide, état d'erreur.

## 6. Logo et en-tête

Fichiers : `docs/design/brand/iom-logo-75-white.svg` et `iom-logo-75-blue.svg` (viewBox 190 × 47, version « 75 ans, 1951-2026 »). À copier dans `apps/web/public/brand/` à l'intégration ; chargés localement (aucune requête externe).

| Contexte | Fichier | Taille |
|---|---|---|
| Barre supérieure (`--topbar-bg` bleu `#0033A0` clair, `#00105B` sombre) | `iom-logo-75-white.svg` | hauteur 32 px (largeur ≈ 129 px) ≥ 1024 px ; 28 px < 1024 px |
| Page de connexion, impression, rapport exporté, export PNG de la carte (fonds clairs) | `iom-logo-75-blue.svg` | hauteur 40 px |
| Fond sombre non bleu | `iom-logo-75-white.svg` | idem |

Placement :
- **En-tête.** Le logo occupe l'extrémité gauche de la barre supérieure bleue ; à partir de 1024 px, il est contenu dans la zone de 232 px alignée sur la barre latérale (marge gauche 16 px), puis vient une séparation verticale fine (`rgba(255,255,255,.35)`) et le nom « Mobility Data Platform » en blanc 600 (« OIM Madagascar · DTM » en 12 px, masqué < 720 px). Le logo est un lien vers le tableau de bord, avec texte alternatif « OIM - Organisation internationale pour les migrations, accueil » (`alt` en FR / EN).
- **Barre latérale.** Pas de second logo : la marque n'est pas répétée (règle d'usage courante des marques, à confirmer avec le client, question 17). La barre latérale blanche est alignée sous la zone logo ; son pied porte le nom du produit, la version de l'application et la dernière synchronisation (texte `--ink-3`, 12 px). Si le client exige le logo dans la barre latérale, utiliser `iom-logo-75-blue.svg` en tête de barre (fond blanc) et retirer le logo de la zone gauche de la topbar sur ≥ 1024 px.
- **Mobile.** Logo 28 px dans la topbar ; nom du produit masqué ; le menu de contexte et l'avatar à droite.
- Zone de protection : au moins la hauteur de la lettre « I » du logo (≈ 16 px à 32 px) autour de la marque ; taille minimale 24 px de hauteur. Valeurs prudentes à confirmer avec les règles de marque IOM.
- Le logo anniversaire « 75 ans » devra être remplacé par la version courante à la demande du client ; prévoir un unique point de substitution (`BrandLogo`).
- Aucune déformation, aucun filtre, aucune ombre portée sur le logo.

## 7. Bandeau Provisoire : placement

1. Position : en tête de `main`, juste sous la barre de contexte, pleine largeur du contenu, au-dessus du titre de page. Présent sur tous les écrans de données (tableau de bord, points de suivi, enquête, validation, rapports).
2. Non fermable tant que la vue contient des données non validées (R-VW-1). Hauteur 48 à 64 px, 2 lignes au maximum sur mobile ; texte complet accessible via « En savoir plus » (règle d'export, R-VW-4).
3. Quand le bandeau sort du champ en défilement, une pastille compacte « Données provisoires · 12 % » (fond `--warn-soft`, texte `--warn-ink`, icône triangle) reste visible dans la barre de contexte (IntersectionObserver).
4. Ne pas le placer dans la barre bleue (l'orange sur bleu `#0033A0` fait 5,01 : correct pour un petit pictogramme, insuffisant pour un bandeau textuel).
5. Chaque widget affiche en plus son propre `StateTag` et la part provisoire dans son pied.
6. Thème sombre : fond `--warn-soft` `#3A2A0F`, liseré et icône `#FA9D27`, texte `#F2F2F2`.

## 8. Thème sombre dérivé de la palette IOM

Principe : on part du bleu le plus profond de la palette (`#000D29`, bleu 950) pour le fond, `#0F2450` (bleu 850) pour les surfaces, et on utilise les bleus clairs de la palette (bleu 100 `#7CB3E9`, bleu 50 `#AEC3E5`, bleu 40 `#D9E0F1`) à la place du bleu principal, qui n'est pas lisible sur fond sombre (`#0033A0` sur `#0F2450` : 1,3). Les orange et rouge sont éclaircis. Les tokens sont en §2 ; les points d'attention :
- Boutons primaires : fond `#7CB3E9`, texte `#000D29` (8,70).
- Barre supérieure `#00105B` avec logo blanc (17,14) ; le fond de page reste `#000D29`, la barre se distingue par le bleu un cran plus clair et une bordure basse `#304969`.
- Surfaces et lignes : `--line` `#304969` est décoratif (1,64) ; les champs utilisent `--field-border` (3,73).
- Carte : voir §2.4 (rampe sombre inversée : « plus clair = plus fort »), sea `#00123A`, terre `#0F2450`.
- Cartes de données et graphiques lisent les variables CSS à la bascule.
- Les teintes dérivées sont documentées dans le tableau 2.3 ; elles seront à valider avec le client avec la charte (question 17), la charte web IOM ne définit pas de thème sombre.

Persistance : le choix clair/sombre est enregistré par utilisateur et appliqué avant le premier rendu (la maquette le perd au rechargement). La bascule alterne clair/sombre ; le défaut suit `prefers-color-scheme`. Impression et export PNG : toujours en thème clair.

## 9. Responsive

| Largeur | Comportement |
|---|---|
| < 720 | 1 colonne ; barre basse ; KPI 2 par ligne ; sélecteurs dans un panneau « Contexte » ; corps 16 px |
| 720-1023 | KPI 3 par ligne ; grilles `two-eq` en 1 colonne jusqu'à 900 ; barre basse |
| 1024-1179 | Sidenav 232 px ; carte + colonne 360 px ; KPI 3 par ligne |
| ≥ 1180 | KPI 6 par ligne ; cible de conception 1366 × 768 (R-DB-8) |

Téléphone « au mieux » en phase 1 (R-DB-8). Pas de défilement horizontal de page (tableaux : défilement interne). Cibles tactiles ≥ 44 px pour la navigation, ≥ 40 px pour les boutons principaux.

## 10. Accessibilité (socle)

- WCAG 2.2 AA. Focus : `outline: 2px solid var(--brand); outline-offset: 2px` ; sur la barre bleue : outline `#FFFFFF`.
- Repères ARIA (`banner`, `navigation`, `main`, `complementary`), lien d'évitement, ordre du DOM = ordre visuel.
- `prefers-reduced-motion` : la lecture animée de la carte est désactivée (pas de lecture automatique), le pas manuel reste.
- Couleur jamais seule porteuse : états en mot + icône, deltas signés + flèches, alertes en badge + contour, séries continues / pointillées.
- Infobulles aussi au focus ; contenu jamais exclusivement en infobulle.
- `lang` de `<html>` suit la locale ; zoom 200 % sans perte.
- Tests automatisés de contraste (axe) sur les deux thèmes en CI ; vérification manuelle sur l'ensemble des paires de §2.5 lors de la validation visuelle.

## 11. i18n : conventions et clés communes

next-intl, `apps/web/messages/fr.json` (défaut) et `en.json`. Nommage `espace.zone.nom` ; espaces : `common`, `shell`, `state`, `dash`, `fmp`, `fms`, `val`, `rep`, `adm`. Pluriels en ICU. Valeurs métier (projets, sites, indicateurs, libellés KoBo) : en base, avec traduction.

| Clé | FR | EN |
|---|---|---|
| `common.loading` | Chargement… | Loading… |
| `common.retry` | Réessayer | Retry |
| `common.cancel` | Annuler | Cancel |
| `common.save` | Enregistrer | Save |
| `common.close` | Fermer | Close |
| `common.reset` | Réinitialiser | Reset |
| `common.empty` | Aucune donnée pour cette sélection | No data for this selection |
| `common.error` | Impossible de charger ces données | Unable to load this data |
| `common.accessDenied` | Accès non autorisé à ce projet | You do not have access to this project |
| `common.lastUpdate` | Données au {date} | Data as of {date} |
| `common.provisionalShare` | {percent} de données provisoires | {percent} provisional data |
| `common.exportCsv` / `common.exportXlsx` | Exporter en CSV / Exporter en XLSX | Export as CSV / Export as XLSX |
| `common.drillToData` | Voir les données sous-jacentes | View underlying records |
| `common.skipToContent` | Aller au contenu | Skip to content |
| `common.low` / `common.high` | faible / fort | low / high |
| `shell.brand.alt` | OIM - Organisation internationale pour les migrations, accueil | IOM - International Organization for Migration, home |
| `shell.product` | Mobility Data Platform | Mobility Data Platform |
| `shell.productSub` | OIM Madagascar · DTM | IOM Madagascar · DTM |
| `shell.project` / `shell.round` / `shell.role` / `shell.country` / `shell.language` | Projet / Round / Rôle / Pays / Langue | Project / Round / Role / Country / Language |
| `shell.context` | Contexte | Context |
| `shell.theme.toggle` | Basculer le thème | Toggle theme |
| `shell.alerts.title` / `shell.alerts.aria` | Alertes récentes / Alertes | Recent alerts / Alerts |
| `shell.alerts.acknowledge` / `shell.alerts.history` | Prendre en compte / Historique des alertes | Acknowledge / Alert history |
| `shell.nav.label` | Navigation principale | Main navigation |
| `shell.nav.group.monitoring` / `.workflow` / `.system` | Suivi / Flux de travail / Système | Monitoring / Workflow / System |
| `shell.nav.dashboard` / `.fmp` / `.fms` / `.validation` / `.reports` / `.admin` | Tableau de bord / Points de suivi / Enquête santé / Validation / Rapports / Administration | Dashboard / Monitoring points / Health survey / Validation / Reports / Administration |
| `shell.navShort.dashboard` / `.fmp` / `.fms` / `.admin` | Tableau / Points / Enquête / Admin | Dashboard / Points / Survey / Admin |
| `shell.footer` | Version {version} · dernière synchronisation {datetime} | Version {version} · last sync {datetime} |
| `state.ingested` / `.provisional` / `.underReview` / `.validated` / `.published` / `.rejected` | Reçu / Provisoire / En revue / Validé / Publié / Rejeté | Ingested / Provisional / Under review / Validated / Published / Rejected |
| `state.banner.provisional` | **Provisoire.** Les chiffres proviennent directement de la collecte terrain et restent soumis à révision. | **Provisional.** Figures come directly from field collection and are subject to revision. |
| `state.banner.hq` | **Vue siège.** Vous consultez les données provisoires de la mission. Vos annotations sont visibles par l'équipe pays en temps réel. | **HQ view.** You are viewing the mission's provisional data. Your comments are visible to the country team in real time. |
| `state.banner.sync` | Dernière synchronisation KoBo : il y a {minutes} min. | Last KoBo sync: {minutes} min ago. |
| `state.banner.chip` | Données provisoires · {percent} | Provisional data · {percent} |

`state.banner.provisional` est la valeur par défaut seulement ; le texte est paramétrable (R-VW-1).

## 12. Exigences SRS couvertes

R-NF-17 (i18n), R-NF-18 (formats), R-NF-20 (contrastes, rampe daltoniens et niveaux de gris, doubles codages), R-VW-1 (bandeau et état partout), R-DB-5/R-DB-6 (`WidgetFrame`), R-DB-8 (largeurs), R-MP-8 (impression PNG en thème clair), R-MP-2/R-MP-4 (rampe et alerte), R-CT-4/R-CT-5 (police et logo locaux).

## 13. Écarts maquette / SRS (design system)

| # | Écart | Recommandation |
|---|---|---|
| 1 | Polices chargées depuis un CDN : appel sortant non déclaré (R-CT-5), inopérant hors ligne. | Auto-héberger Noto Sans. |
| 2 | Licence SIL OFL de Noto Sans hors de la liste fermée de R-CT-4 (MIT, Apache 2.0, BSD). | Décision de l'utilisateur ; consigner dans l'inventaire des dépendances. |
| 3 | Contrastes de la maquette : voir §14. | Adopter les tokens corrigés ; contrôle axe en CI. |
| 4 | Sélecteur de rôle de démonstration dans la barre. | Mode démonstration uniquement ; rôle de la session en production. |
| 5 | Pas de sélecteur de langue (R-NF-17) ni de pays (§2.3). | Ajouter (§5.1). |
| 6 | Sélecteurs masqués < 720 px. | Panneau « Contexte ». |
| 7 | Bandeau provisoire lié au rôle, pas à l'état des données (R-VW-1). | Piloter par l'état ; texte configurable. |
| 8 | Pas d'horodatage ni de part provisoire par widget (R-DB-6), ni d'export par widget (R-DB-5). | `WidgetFrame`. |
| 9 | Thème non mémorisé ; lecture animée sans respect de `prefers-reduced-motion`. | §8 et §10. |
| 10 | Infobulles à la souris seulement ; toast non annoncé. | §5.13. |
| 11 | Barres : largeur relative au maximum alors que la valeur est un pourcentage. | Modes `share` / `count`. |

## 14. Écarts maquette / charte IOM

| # | Maquette | Charte IOM | Décision |
|---|---|---|---|
| 1 | Manrope + Source Serif 4 (chiffres). | Noto Sans, repli Arial / Verdana. | Noto Sans partout ; chiffres KPI en Noto Sans 600 tabulaire. |
| 2 | Bleu `#1F4FD8` et marine `#0B2B5B`. | Bleu principal `#0033A0` (titres, liens, boutons). | `--brand` `#0033A0` ; marine remplacé par `--brand-deep` `#00105B` (bleu 900). |
| 3 | Fond `#F3F5F8`, texte `#0E1B2E`. | Fond `#F2F2F2`, texte `#444444`. | Adoptés. Le texte `#444444` donne 8,70 sur le fond : conforme. |
| 4 | Topbar blanche, logo « MDP » dessiné (pastille dégradée marine/cobalt). | Logo IOM officiel (version 75 ans), blanc sur fond bleu. | Topbar bleue, logo IOM en SVG, nom de produit à côté. Pastille « MDP » supprimée. |
| 5 | Ambre `#B8751A` pour le provisoire ; texte ambre sur ambre pâle : 3,35. | Orange 500 `#FA9D27`, orange 600 `#FF8D57`. | Orange 500 pour traits et fonds, texte `#8A4B00` (dérivée, 6,11) ; blanc interdit sur orange (2,12). |
| 6 | Vert `#1E7A4A` pour Validé, succès. | Aucun vert dans la palette. | Sarcelle `#00729E` ; avantage : plus de confusion rouge/vert. Icône distincte par état. |
| 7 | Rouge `#B3382B`. | Rouge 700 `#C5293D`, rouge 950, rouge 150. | Rouge 700 pour le plein ; rouge 950 pour le texte sur fond doux (8,24 contre 4,39). |
| 8 | Rampe de carte `#D5DFF4` → `#1F4FD8` (pas adjacents peu distincts, c0 pour « pas de donnée »). | Bleus de la palette. | Rampe de 6 classes issue de la palette, ΔL* ≥ 10, testée daltonisme et niveaux de gris ; hachures pour « pas de donnée ». |
| 9 | Série 2 `#9FB6EA` : 2,03 sur blanc. | Bleu 450 `#2478CC`. | `--series-2` `#2478CC` (4,53), pointillés, marqueurs distincts. |
| 10 | Pastille de compteur rouge sur topbar blanche. | Topbar bleue. | Pastille orange à texte foncé (le rouge sur bleu donne 1,90). |
| 11 | Texte tertiaire `#7A8A9E` (3,53). | Gris 600 `#656565`. | `--ink-3` `#656565` (5,21 sur le fond). |
| 12 | Bordures de champ `#DDE3EA` (1,29). | Gris 550 `#7E7E7E`. | `--field-border` `#7E7E7E` (4,06). |
| 13 | Thème sombre `#0B1420` / `#13203A`, cobalt clair. | Pas de thème sombre publié ; palette bleu 950 / 850 / 100. | Sombre dérivé de la palette (§8) ; à valider avec le client (question 17). |
| 14 | Taille de corps 14,5 px, h1 22 px ; h2 17 px. | Corps 16 px, h1 40 px, h2 32 px. | Rôles et couleurs de la charte, tailles adaptées à une interface dense : corps 15 px (16 px sur mobile), h1 26 px, h3 16 px bleu. Le client peut demander l'échelle complète ; elle est réglable par tokens typographiques. |
| 15 | Titres h1 en `#0E1B2E`. | Titres h1 et h3 bleus `#0033A0` ; h2 en `#444444`. | Appliqué. |
| 16 | Boutons secondaires gris sur blanc. | Liens et boutons en bleu 700. | Boutons secondaires bordés et texte `--brand` 700. |
| 17 | Aucune règle d'usage du logo. | Règles de marque IOM non fournies. | Taille, zone de protection et usage du logo « 75 ans » à confirmer (question 17). |
| 18 | Thème clair uniquement en démonstration pour les documents. | - | Exports PNG, PDF, rapports : version bleue du logo sur fond clair. |

La charte relevée vient du site web IOM, non d'un document de marque officiel. Les teintes dérivées (§2) et le thème sombre sont des propositions techniquement justifiées, à faire valider.
