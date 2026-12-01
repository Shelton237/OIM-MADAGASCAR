# 05 - Rapports (`s-rep`)

Ticket UX-06. Source : `docx/mdp-v2.html`, section `#s-rep`, JS `SECS`, `renderSecs`, `renderPreview`, gestionnaires `#ai`, `#exp-docx`, `#exp-pdf`, `#rep-round`. Exigences : §10 (R-RP-1 à R-RP-8), §16, R-VW-1, R-NF-13. Design system : `00-design-system.md` (§5.13 `DocumentPreview`).
Implémentation : `frontend-workflow-admin` (écran) ; génération : `backend-integrations`.

---

## 1. Objectif et rôles

**Objectif.** Produire le premier jet d'un rapport à partir du modèle OIM : la plateforme remplit les tableaux, graphiques et chiffres à partir des indicateurs ; le texte d'analyse reste humain, éventuellement assisté d'un premier jet de narration clairement marqué. Le classeur Excel d'annexe est remplacé par un export XLSX (§10.1).

| Rôle | Accès |
|---|---|
| Country Analyst | Crée, génère, édite les sections manuelles, exporte |
| HQ Reviewer | Lecture, commentaires |
| Project Manager | Génère, active l'assistance IA si le projet l'autorise (paramètre admin), valide la version à diffuser |
| Administrator | Dépose les modèles, configure le fournisseur IA (06) |

La plateforme n'élabore jamais de rapport final ni ne publie automatiquement (§16, R-RP-5).

## 2. Arbre des composants

> **Disposition en vigueur (maquette de référence 05 du 25 nov. 2026)** : en-tête ; barre de filtres (projet du cadre, round, période du round, état des données) ; rangée d'actions (Aperçu complet, Word, PDF, Historique) ; trois colonnes dès 1280 px (sections | aperçu | préparation et assistance), deux colonnes dès 900 px ; bandeau Diffusion. L'arbre ci-dessous décrit les mêmes composants dans la disposition d'origine ; les écarts sont tenus dans `docs/qa/ecarts-maquettes-20261125.md`.

```
ReportsPage
├─ DataStateBanner
├─ PageHeader
│  ├─ h1 « Rapports » + sous-titre
│  └─ ExportActions : Exporter en Word (DOCX) · Exporter en Excel (XLSX) · Historique des versions
├─ ReportLayout (300 px | 1fr dès 1024 px)
│  ├─ SetupColumn
│  │  ├─ ParametersCard : Modèle · Projet · Round/période · Langue du rapport (FR/EN/MG, ADR-0030) · Géographie · États inclus
│  │  ├─ AiAssistCard : bascule IA (visible si autorisée par le projet) + « Voir ce qui sera envoyé »
│  │  └─ SectionList : SectionRow × N (n°, titre, tag Généré / Modèle / À rédiger, tag Brouillon IA)
│  └─ PreviewColumn
│     ├─ PreviewToolbar : section précédente/suivante, mode « avec valeurs » / « avec textes », zoom
│     └─ DocumentPreview (page de rapport)
│        ├─ en-tête de page (titre, n / total)
│        ├─ texte avec valeurs calculées surlignées
│        ├─ figures (graphique, tableau)
│        ├─ bloc narratif brouillon IA (si activé) avec marquage
│        └─ éditeur de section (zone de texte pour sections « À rédiger »)
├─ VersionHistoryDrawer (R-RP-8)
└─ AiPayloadDialog (R-RP-7)
```

## 3. Données affichées (champ → source API)

À figer par `backend-integrations` (rapports) ; paramètres dans `packages/shared`.

| Élément | Champ | Source proposée |
|---|---|---|
| Modèles | `templates[]` : `id`, `name`, `format` (docx/xlsx), `version`, `placeholders[]` | `GET /api/integrations/report-templates?projectId=` |
| Rounds / périodes | `periods[]` | `GET /api/core/periods?projectId=` |
| Sections | `sectionId`, `title`, `kind` (`generated`, `template`, `manual`), `status`, `placeholderBindings[]` | `GET /api/integrations/reports/{id}/sections` (dérivées des placeholders du modèle, R-RP-1) |
| Aperçu | `html`, `figures[]`, `highlightedValues[]` | `GET /api/integrations/reports/{id}/preview?section=` |
| Texte manuel | `body` | `PUT /api/integrations/reports/{id}/sections/{sectionId}` |
| Brouillon IA | `aiDraft.text`, `model`, `generatedAt`, `payloadRef` | `POST .../ai-draft` ; payload consultable (R-RP-7) |
| Données incluses | `states[]`, `provisionalShare`, `asOf` | paramètres de génération |
| Versions | `versionId`, `createdAt`, `author`, `parameters`, `dataStates`, `fileRefs` | `GET /api/integrations/reports/{id}/versions` (R-RP-8) |
| Export | fichier DOCX ou XLSX | `POST .../export?format=docx|xlsx` (tâche asynchrone du worker) |

## 4. États

| État | Comportement |
|---|---|
| Chargement | Squelette des sections et d'une page blanche. Le calcul des valeurs est asynchrone : barre de progression d'aperçu. |
| Aucun modèle | « Aucun modèle de rapport n'est disponible. Un administrateur doit en déposer un. » |
| Vide (aucune donnée sur la période) | Sections marquées « Aucune donnée » ; export désactivé avec raison. |
| Génération en cours | Bouton d'export remplacé par un indicateur ; toast à la fin ; le fichier apparaît dans l'historique. |
| Erreur de génération | Message en ligne avec détail utile (placeholder introuvable, indicateur absent) ; version précédente restée disponible. |
| Provisoire | Si des données non validées sont incluses : bandeau orange (`--warn-soft`), filigrane « Brouillon : données provisoires » dans l'aperçu **et** dans le fichier exporté, avec la part provisoire (R-VW-1). Le choix « Données validées uniquement » (défaut) / « Inclure les données provisoires » est explicite. |
| IA désactivée | Carte IA : « Désactivée pour ce projet ». IA active : « Brouillon IA » sur le texte généré, inclus dans l'export avec le même marquage. |
| Erreur IA | « Le fournisseur n'a pas répondu. Le rapport reste généré sans narration. » ; aucune donnée perdue. |

## 5. Interactions

- **Langue du rapport** (ADR-0030) : sélecteur « Français / Anglais / Malagasy », initialisé à la langue de l'interface ; il change la langue des fichiers, des brouillons IA, du catalogue des champs et des modèles d'exemple, jamais celle de l'interface. Une autre langue est un autre rapport (ses propres brouillons et versions).
- **Choix du round** : changement relance la génération des sections ; les chiffres viennent de l'API pour la période choisie. Par défaut seuls les lots validés sont inclus (comportement de la maquette : « sections régénérées sur les lots validés uniquement ») ; l'inclusion de données provisoires est un choix explicite avec filigrane.
- **Liste des sections** : clic ou Entrée/Espace sélectionne et affiche la section dans l'aperçu ; navigation clavier flèches ; tag à droite (Généré en sarcelle, Modèle en bleu pâle, À rédiger en orange pâle ; avec mot et icône, pas la couleur seule). Le Brouillon IA a un tag distinct.
- **Aperçu** : valeurs calculées en surbrillance (`mark`) ; une légende (« Valeurs calculées par la plateforme ; le reste vient du modèle ou de la rédaction ») ; survol d'une valeur : infobulle « {indicateur}, {période}, source : lots validés, calculé le … » ; clic : ouvre l'indicateur (drill-to-data). Graphiques via ECharts rendus aussi en image pour le fichier (R-RP-2).
- **Aperçu approximatif** : le texte est une prévisualisation HTML, le fichier DOCX utilise la police et la mise en page du modèle (R-RP-1). Mention discrète « Aperçu indicatif : la mise en page finale suit le modèle OIM ».
- **Sections « À rédiger »** : zone de texte enrichie minimale (gras, italique, listes) ; enregistrement automatique en brouillon, indicateur « Enregistré à 14:32 » ; verrouillage en cas de modification concurrente.
- **Assistance IA (R-RP-4 à R-RP-7)** : bascule désactivée par défaut, activable seulement si l'administrateur l'a autorisée pour le projet. Au clic, dialogue de confirmation qui affiche **ce qui sera envoyé** : uniquement des agrégats (liste des indicateurs et valeurs), le fournisseur et le modèle configurés, aucune donnée individuelle ; bouton « Voir la charge utile » (JSON lisible) ; l'envoi est journalisé. Résultat : un brouillon par section, étiqueté « Brouillon IA - à relire », qui doit être accepté, modifié ou rejeté par l'utilisateur avant d'entrer dans l'export (jamais d'insertion automatique finale). L'export contient la mention de brouillon tant que la section n'a pas été validée par un humain.
- **Export** : « Exporter en Word » : génère le DOCX depuis le modèle (déterministe, R-RP-3) ; « Exporter en Excel » : XLSX depuis un modèle Excel (annexes de données). L'export est asynchrone (worker) ; notification à la fin ; téléchargement depuis l'historique. L'export DOCX ne publie rien : la publication reste l'action de la validation (04).
- **Historique des versions (R-RP-8)** : tiroir listant version, date, auteur, paramètres (round, états inclus, modèle), part provisoire, liens de téléchargement ; bouton « Comparer les paramètres ».
- **Tous les rapports générés** (1er déc. 2026) : même tiroir, ouvert par un second bouton, listant les versions de tous les projets lisibles par l'utilisateur (projet et rapport en tête de chaque ligne), les 100 plus récentes.
- **PDF** : la maquette propose « Exporter en PDF ». Le SRS ne le demande pas (voir écarts). Mis en œuvre comme conversion du DOCX par un service optionnel (ADR-0020, `docs/runbooks/configurer-pdf.md`) ; sans ce service, le bouton imprime l'aperçu.
- **Graphiques** : les courbes et barres de l'aperçu sont écrites dans le fichier Word comme de vrais graphiques Word, modifiables (« Modifier les données ») ; si un graphique ne peut pas être construit, ses valeurs sont écrites sous forme de petit tableau (R-RP-2).
- **Programmer / Diffuser** (bulletins, ADR-0020) : dialogue avec calendrier (jour, semaine, mois, heure UTC) et/ou envoi à la publication d'un lot, formats (Word, Excel, PDF si disponible), destinataires, case « Autoriser la diffusion de données provisoires » avec avertissement (visible seulement si le rapport en inclut), historique des envois avec statut et motif. Droit `report:publish`. Rien n'est envoyé si un brouillon IA de la période attend sa relecture.
- **Champs disponibles** : catalogue des champs copiables, modèle d'exemple téléchargeable, vérification d'un modèle avant dépôt (champs inconnus ou mal écrits).

## 6. Responsive et accessibilité

**Responsive.**
- ≥ 1024 : deux colonnes (300 px / 1fr) ; liste de sections collante.
- < 1024 : colonne unique ; la liste de sections devient un sélecteur déroulant au-dessus de l'aperçu ; la page de rapport s'adapte (padding 16 px, texte 13,5 px) ; zoom en pincement.
- La page de rapport est limitée à 720 px de large (comme la maquette) ; centrée au-delà.

**Accessibilité.**
- Liste de sections : `role="listbox"` ou liste de boutons avec `aria-current`, pas de `div` cliquables sans rôle (la maquette utilise des `div tabindex=0`).
- Aperçu : zone `region` avec libellé « Aperçu de la section {title} » ; mise à jour annoncée en `aria-live="polite"`.
- Surlignage des valeurs calculées : la surbrillance orange pâle (`--warn-soft`) n'est pas la seule marque ; ajouter un soulignement pointillé ou un style gras pour R-NF-20.
- Éléments `mark` : sémantique native ; texte alternatif des figures (résumé chiffré).
- Bascule IA : bouton avec `aria-pressed` et libellé d'état (« Désactivée / Activée ») ; contrôle avec `aria-describedby` vers la note « agrégats uniquement ».
- Dialogue « charge utile » : focus piégé, contenu en texte sélectionnable.
- Contrastes : tag « À rédiger » : fond `--warn-soft`, texte `--warn-ink` (6,11, 00 §2.3).
- Zone de texte : libellé, compteur optionnel, hauteur extensible.

## 7. Textes FR / EN (clés i18n)

Espace `rep`. Les titres de sections viennent des placeholders et titres du modèle, pas des messages (ceux de la maquette sont des exemples).

| Clé | FR | EN |
|---|---|---|
| `rep.title` | Rapports | Reports |
| `rep.subtitle` | Préparez et exportez vos rapports de mobilité. | Prepare and export your mobility reports. |
| `rep.export.docx` | Exporter en Word | Export to Word |
| `rep.export.xlsx` | Exporter en Excel | Export to Excel |
| `rep.export.running` | Génération du fichier en cours… | Generating file… |
| `rep.export.done` | Fichier prêt : {name} | File ready: {name} |
| `rep.export.error` | La génération a échoué : {reason} | Generation failed: {reason} |
| `rep.versions.open` | Historique des versions | Version history |
| `rep.versions.all` | Tous les rapports générés | All generated reports |
| `rep.versions.title` | Versions générées | Generated versions |
| `rep.versions.params` | Paramètres : {template} · {period} · {states} | Parameters: {template} · {period} · {states} |
| `rep.params.template` | Modèle | Template |
| `rep.params.round` | Round | Round |
| `rep.params.states` | Données incluses | Data included |
| `rep.params.validatedOnly` | Données validées uniquement | Validated data only |
| `rep.params.includeProvisional` | Inclure les données provisoires | Include provisional data |
| `rep.params.provisionalWarning` | Le rapport portera la mention « Brouillon : données provisoires » ({percent} de données provisoires). | The report will carry the mention "Draft: provisional data" ({percent} provisional data). |
| `rep.ai.label` | Génération assistée par IA | AI-assisted drafting |
| `rep.ai.off` | Désactivée | Off |
| `rep.ai.on` | Activée | On |
| `rep.ai.note` | Fournisseur paramétrable · agrégats uniquement | Configurable provider · aggregated figures only |
| `rep.ai.disabledProject` | Désactivée pour ce projet | Disabled for this project |
| `rep.ai.confirm.title` | Envoyer des agrégats au fournisseur IA ? | Send aggregated figures to the AI provider? |
| `rep.ai.confirm.body` | Seules des valeurs agrégées d'indicateurs seront transmises à {provider} ({model}). Aucune donnée personnelle ne quitte la plateforme. L'envoi est journalisé. | Only aggregated indicator values will be sent to {provider} ({model}). No personal data leaves the platform. The transfer is logged. |
| `rep.ai.viewPayload` | Voir la charge utile | View payload |
| `rep.ai.draftTag` | Brouillon IA - à relire | AI draft - to be reviewed |
| `rep.ai.accept` | Accepter | Accept |
| `rep.ai.edit` | Modifier | Edit |
| `rep.ai.reject` | Rejeter | Discard |
| `rep.ai.error` | Le fournisseur n'a pas répondu. Le rapport reste généré sans narration. | The provider did not respond. The report remains generated without narrative. |
| `rep.sections.title` | Sections | Sections |
| `rep.section.generated` | Généré | Generated |
| `rep.section.template` | Modèle | Template |
| `rep.section.manual` | À rédiger | To be written |
| `rep.section.noData` | Aucune donnée | No data |
| `rep.preview.aria` | Aperçu de la section {title} | Preview of section {title} |
| `rep.preview.page` | {current} / {total} | {current} / {total} |
| `rep.preview.legend` | Les passages surlignés sont calculés par la plateforme à partir des données ; le reste provient du modèle ou de la rédaction. | Highlighted passages are computed by the platform from the data; the rest comes from the template or from authors. |
| `rep.preview.approx` | Aperçu indicatif : la mise en page finale suit le modèle OIM. | Indicative preview: final layout follows the IOM template. |
| `rep.preview.watermark` | Brouillon : données provisoires | Draft: provisional data |
| `rep.manual.placeholder` | Rédiger cette section… | Write this section… |
| `rep.manual.saved` | Enregistré à {time} | Saved at {time} |
| `rep.empty.noTemplate` | Aucun modèle de rapport n'est disponible. Un administrateur doit en déposer un. | No report template is available. An administrator must upload one. |
| `rep.empty.noData` | Aucune donnée pour cette période. | No data for this period. |

## 8. Exigences SRS couvertes

| Exigence | Couverture |
|---|---|
| R-RP-1 | Modèles DOCX/XLSX déposés en administration, placeholders listés ; sections dérivées |
| R-RP-2 | Valeurs, tableaux, graphiques générés pour la période, le projet, la géographie |
| R-RP-3 | Génération déterministe par l'application ; aperçu clairement indicatif |
| R-RP-4 | Brouillon IA inséré, marqué comme brouillon |
| R-RP-5 | Désactivé par défaut, activé par projet, jamais de publication automatique, relecture humaine obligatoire |
| R-RP-6 | Fournisseur et modèle affichés (paramétrés en administration) |
| R-RP-7 | Charge utile limitée aux agrégats, inspectable, journalisée |
| R-RP-8 | Historique des versions avec paramètres et états de données |
| R-VW-1 | Filigrane et mention de provisoire |
| §16 | Rapport = brouillon ; pas de publication depuis cet écran |
| R-NF-13 | Aucune donnée individuelle dans les rapports ni les charges utiles |

## 9. Écarts maquette / SRS et recommandations

| # | Maquette | SRS | Recommandation |
|---|---|---|---|
| 1 | Bouton « Exporter en PDF » (« prêt pour dtm.iom.int/madagascar »). | R-RP-1 : DOCX et XLSX ; §16 : pas de publication publique sans action humaine explicite ; pas de portail public (§2.2). | Retirer le PDF de la phase 1 ou le garder comme conversion locale d'un DOCX (demande à poser au client). Aucune mention de publication sur un site depuis cet écran. |
| 2 | Aucun export Excel. | §10.1 : l'annexe Excel est remplacée par la plateforme ; R-RP-1 : modèles XLSX. | Ajouter « Exporter en Excel ». |
| 3 | Les sections sont figées (Aperçu, un profil par FMP, socio-démographique, santé, méthodologie, remerciements), avec noms de sites codés. | R-RP-1 : placeholders du modèle déposé ; aucun contenu en dur. | Sections dérivées du modèle ; les sections répétées par site se dupliquent selon les sites du projet. Modèle IOM réel à recevoir (question 6). |
| 4 | Bascule IA globale à l'écran, sans fournisseur, sans charge utile. | R-RP-5 : désactivé par défaut, activé par projet ; R-RP-6 : fournisseur paramétré en administration ; R-RP-7 : charge utile inspectable et journalisée. | Voir §5. La bascule n'est visible que si le projet l'autorise. Question 14 : position du client sur l'IA externe. |
| 5 | Pas de marquage des passages générés par IA. | R-RP-4 : brouillon clairement marqué. | Étiquette, style distinct, mention dans l'export. |
| 6 | L'aperçu s'en tient aux « lots validés uniquement » sans le dire sur la page ; pas d'option provisoire. | R-VW-1 : toute vue contenant des données non validées porte l'avertissement. | Choix explicite, filigrane et mention dans le fichier. |
| 7 | Pas d'historique de versions ni de paramètres conservés. | R-RP-8. | Tiroir de versions. |
| 8 | Aperçu rendu en HTML avec Georgia (police serif propre à la maquette). | R-RP-1 : la police est celle du modèle ; charte IOM : Noto Sans / Arial. | Aperçu en Noto Sans (ou la police du modèle si connue) ; indicatif, sans promesse de fidélité ; en-tête de page avec filet `--brand`. Le logo bleu IOM figure en en-tête de l'export, pas de l'aperçu. |
| 9 | « 11 pages » dans le toast d'export ; chiffres du texte (62,21 %, 30,71 %, etc.) saisis à la main. | R-RP-2 : valeurs issues des indicateurs. | Toute valeur provient de l'API ; tout nombre saisi en dur est interdit. |
| 10 | Pas de gestion des conflits lors d'une édition à plusieurs. | Pas exigé. | Verrouillage de section simple (dernier enregistrement, avertissement). |
| 11 | Texte descriptif « Le classeur Excel est remplacé par la plateforme… » : phrase de positionnement, pas de texte d'interface. | - | Conserver si l'utilisateur le souhaite ; sinon sous-titre plus neutre (« Génération du rapport à partir du modèle »). |
| 12 | Le menu de round du rapport (liste propre) doublonne le sélecteur de round de la barre haute. | Cohérence. | Un seul sélecteur de contexte ; le rapport lit le round courant, avec possibilité de le changer localement. |

## 10. Points de coordination

- `backend-integrations` : modèles et placeholders, génération DOCX/XLSX déterministe (docxtemplater cœur MIT, exceljs), versions, journal des charges utiles IA.
- `backend-analytics` : indicateurs et figures par période.
- `backend-core` : paramètre projet « IA autorisée », rôles.
- `frontend-workflow-admin` : écran ; l'éditeur de section reste minimal.

## 11. Écarts maquette / charte IOM

| # | Maquette | Charte IOM | Décision |
|---|---|---|---|
| 1 | Page de rapport en Georgia, titres Manrope marine. | Noto Sans ; titres bleus. | Aperçu en Noto Sans, titres `--brand` ; la mise en page finale est celle du modèle DOCX (R-RP-1). |
| 2 | Surbrillance ambre des valeurs calculées. | Orange. | `--warn-soft` + soulignement pointillé (pas la couleur seule). |
| 3 | Tag « Généré » vert. | Pas de vert. | Sarcelle `--ok-soft` / `--ok-ink` (5,91). |
| 4 | Pas de logo dans l'aperçu. | Logo IOM. | Logo bleu en en-tête des fichiers exportés (modèle IOM du client, question 6) ; l'aperçu ne l'affiche pas. |
