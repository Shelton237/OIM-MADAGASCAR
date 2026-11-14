# Documentation de MDP — index

Point d'entrée pour tout lecteur. Les agents de développement commencent par `../CLAUDE.md`.

| Dossier / fichier | Contenu | Quand le lire |
|---|---|---|
| `../CLAUDE.md` | Consignes : stack, règles, interdits, commandes, agents, décisions réservées | Toujours en premier |
| `../CHANGELOG.md` | Ce qui a changé, version par version, et ce que l'exploitant doit faire | Avant de déployer, avant de reprendre le travail |
| `architecture.md` | Modules, flux de données, tâches du worker, modèle de données, sécurité, environnements | Avant toute modification non triviale |
| `design-system.md` | Jetons, maquette de référence, règle anti-dérive, dette visuelle | Avant de toucher une interface |
| `roadmap.md` | Contre-analyse, priorités P1/P2/P3, risques, dépendances OIM | Pour choisir quoi faire ensuite |
| `decisions/` | ADR : pourquoi chaque choix structurant | Avant de remettre un choix en cause |
| `runbooks/` | Procédures : publier, déploiement continu et retour arrière, KoBo jour J, référentiel géo, contexte et symboles de la carte, reprise après sinistre (sauvegarde et test de restauration), supervision, test de charge, configuration du fournisseur d'IA, PDF et rapports programmés, notifications, qualité des données et lots rouverts, suppression et droit d'accès, dépendances et vulnérabilités (audit bloquant de la CI, `security/audit-exceptions.json`), connexion Power BI au flux de données validées, préparation DHIS2 | Exploitation |
| `powerbi/` | Modèle de rapport Power BI minimal pour les partenaires : requêtes M prêtes à coller, modèle sémantique documenté (tables, relations, mesures DAX), pages conseillées (ADR-0029) | Partenaires, administrateur |
| `api/` | Contrats des API par domaine (ingestion, workflow, analytics, integrations, users, settings) | Avant de changer une route ou un écran qui l'appelle |
| `design/` | Fiches d'écran 00 à 07, charte IOM relevée, captures de la maquette | Avant de construire ou modifier un écran |
| `ops/` | Développement local, jeu de démonstration, pipeline de déploiement (référence technique de Saturin) | Mise en route, démo, exploitation |
| `transfert/` | Dossier de reprise par une autre équipe : guide de reprise (installation en 30 min, carte du code, configuration plutôt que code), recettes de modification, inventaire des accès à transférer (sans valeurs), exercice de reprise à froid | Avant de remettre le code à l'OIM ou à un prestataire ; première lecture d'une équipe qui reprend |
| `../CONTRIBUTING.md` | Règles de contribution pour toute équipe : méthode en 6 étapes, branches, PR, règles du code, versions | Avant la première modification |
| `qa/` | Index `qa/README.md` : matrice de couverture du SRS (`matrice-srs.md`, statut et preuve par exigence), modèle de procès-verbal de recette OIM (`pv-recette-modele.md`), campagne de bout en bout automatisée (`recette-e2e.md`, job CI `e2e`), recettes datées par version (`recettes/`), recettes et tests manuels datés | Avant une séance de recette avec l'OIM, après un déploiement, avant de figer une version |
| `backlog/MDP_Backlog.xlsx` | Backlog historique (sprints 1-2) ; le suivi courant est dans ClickUp | Historique |
| `TEAM.md`, `SPRINT2.md` | Règles d'équipe historiques (remplacées par `CLAUDE.md`, ADR-0013) | Historique |
| `../docx/` | Cahier des charges SRS (PDF), maquette `mdp-v2.html` | Référence fonctionnelle et visuelle |
