# 07 - Page de connexion (fidélité à la maquette)

Référence : `docs/design/mockups/login.png` (1600 x 918). Sur cet écran, la fidélité à la maquette prime sur `00-design-system.md` (demande explicite). La page est toujours claire (pas de thème sombre) et n'utilise pas les jetons de thème.

Code : `apps/web/app/login/*`, `apps/web/features/shell/auth/{LoginFrame,LoginForm,LoginLanguage,LoginIcons}.tsx`, `apps/web/features/shell/styles/login.css`. Textes : `auth.login`, `auth.hero`, `auth.footer`, `auth.info` (FR et EN, `messages/parts/shell.*.json`).

## Mesures relevées (px à 1600 x 918)

Colonnes : panneau gauche 0-868 (54,25 %), panneau droit 868-1600. Fond droit quasi blanc (#fdfefd).

Panneau gauche : fond #002856 (marine), photo teintée bleu avec dégradé cuit dans l'image, courbes pointillées blanches, points : blanc (748,189), orange #f5a623 (748,357), bleu clair (834,506), petits (311,287) et (787,597). Marge gauche 106. Logo MDP blanc x 107-300, y 45-140 ; séparateur vertical x 338, y 67-137, 2 px ; logo IOM x 374-508, y 73-123. Titre 48 px / interligne 52, graisse 600, blanc, lignes de base 396, 448, 500 ; « plus sûre » #6dbffe. Trait #7cc5fa, 58 x 3, y 537. Paragraphe 19 px / 26, #c2e3ff, largeur de colonne 336, première ligne de base 581. Pictogrammes #93d1ff, hauteur 38, y 738-775 ; libellés 13 px, 700, majuscules, interlettrage 0,07 em, #eefcff, y 791-800 ; séparateurs x 214 et 322, y 744-786.

Sélecteur de langue : globe 22 px x 1382-1404 ; FR x 1429-1487 et EN x 1491-1549, 58 x 46, y 22-68, rayon 8 ; FR fond #0044c3 texte blanc ; EN fond blanc, bordure #e0e3e8, texte #132e75 ; 15 px / 700.

Carte : x 969-1496 (527), y 133-828 (695), fond blanc, rayon 12, ombre bleutée large (environ 0 10 40 rgba(37,99,200,.12)). Marges internes 48 (gauche/droite), 41 en haut. Logo MDP bleu 184 x 92 (dots y 176). Titre « Connexion » 40 px / 700, #08183f, sommet des capitales y 301. Sous-titre 17 px / 22, #7d85a0, largeur max 412. Libellés 15 px / 700 #17213e. Champs : x 1017-1448 (432), hauteur 50 (y 435-485 et 530-580), bordure 2 px #e6e8ec, rayon 9, icône 24 px à 17 px du bord, texte à 59 px, placeholder 15 px #a4a8b4 ; œil à 17 px du bord droit. Lien « oublié » 15 px, aligné à droite, souligné, y 594-609. Bouton 432 x 53 (y 629-682), #0048d2, rayon 8, texte 17 px blanc centré, flèche à 20 px du bord droit, ombre bleue légère. Séparateur y 705, 2 px #f4f5f8. Mention de confidentialité 13 px / 17, #64697b, icône bouclier x 1019-1041 ; lien d'accès 13 px / 700 souligné, icône réseau.

Pied de page : 10,5 px, #717785, centré (x 1007-1456), ligne y 867-878 ; séparateurs « | » à 15 px ; liens #173a8c soulignés.

## Police

Figtree (variable, SIL OFL 1.1), identifiée à partir des largeurs de texte mesurées (tailles 40/17/15/13/19/48 px obtenues par calcul de chasse). Auto-hébergée via `@fontsource-variable/figtree` (licence OFL, à signaler dans l'inventaire des licences), importée dans `app/login/layout.tsx` uniquement ; aucun appel externe. Repli : Noto Sans (déjà auto-hébergée), Segoe UI, Arial.

## Éléments de marque

- `public/brand/mdp-logo-blue.svg` et `mdp-logo-white.svg` : recréés en SVG (monogramme, D, P en courbes ; texte « Mobility Data Platform » converti en tracés depuis Figtree 500). Le monogramme M est une approximation (quatre traits arrondis).
- Logo IOM : fichier fourni `iom-logo-75-white.svg`, recadré par CSS (la partie « 75 ans » est masquée, comme dans la maquette). L'emblème fourni diffère de celui dessiné dans la maquette.
- `public/brand/auth-hero.webp` : **substitut provisoire basse résolution** (866 x 918, 30 Ko) recadré depuis la maquette, texte, logos, pictogrammes et courbes retirés par reconstruction (inpainting) ; le dégradé sombre à gauche est cuit dans l'image. À remplacer par la photo d'origine (à demander à l'utilisateur) ; avec la vraie photo, il faudra ajouter un dégradé CSS bleu marine à gauche et la teinte bleue.

## Liens sans flux

Il n'existe pas de réinitialisation de mot de passe ni de formulaire de demande d'accès. Les liens pointent vers des pages d'information publiques `/login/info/{forgot-password, request-access, privacy, terms, help}` : les deux premières invitent à contacter l'administrateur DTM Madagascar (aucune adresse inventée) ; Confidentialité, Conditions et Aide affichent « Contenu à fournir par l'OIM Madagascar ». Le proxy autorise déjà `/login/*`.

## Comportement conservé

Connexion via `/api/core/auth/login`, message d'erreur générique (compte inconnu, verrouillé ou désactivé), 429 avec délai, `mustChangePassword`, `next` filtré par `safeNextPath`, bannières de motif (expirée, déconnecté, MFA), validation des champs avec `aria-invalid` et `aria-describedby`, `role="alert"` pour les erreurs, bouton œil avec `aria-pressed`, FR/EN par cookie. Le bouton de thème a été retiré de cette page.

## Responsive

>= 1280 px : maquette à l'échelle de la grille. 1024-1279 : titre 40 px, marge 56. < 1024 px : panneau gauche masqué, la carte (avec son logo) est centrée ; < 520 px : marges et titre réduits. Aucun défilement horizontal prévu.

## Vérification

Rendu Edge headless à 1600 x 918 comparé à la maquette : RMSE global 0,093 (`magick compare -metric RMSE`) ; positions des blocs de texte à 0-2 px près. Écarts connus : rendu des polices (anti-crénelage) ; courbes décoratives très pâles du fond droit non reproduites ; monogramme et icônes approximatifs ; photo provisoire.
