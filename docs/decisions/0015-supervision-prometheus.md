# ADR-0015 — Supervision : Prometheus, sans Grafana

- Statut : proposé (à mettre en œuvre, priorité P1 avant la production OIM)
- Date : 2026-10-13

## Contexte
La supervision sert à l'exploitation (Saturin) et devient la source d'information de l'agent de développement pour savoir quoi corriger (ADR-0013). Le projet CantineTrack utilise Prometheus et Grafana ; Grafana est exclu ici (AGPL, ADR-0003).

## Décision proposée
- Exposer des métriques Prometheus (`/api/metrics` protégé, et sur le port de santé du worker) : requêtes et latences HTTP, erreurs, profondeur et échecs des files pg-boss, âge du dernier rattrapage par formulaire, taille de la quarantaine, durée des recalculs d'agrégats, connexions à la base.
- **Prometheus** (Apache-2.0) + **Alertmanager** (Apache-2.0) + `node_exporter` et `postgres_exporter` (Apache-2.0) ; alertes vers courriel.
- Tableaux de bord : interface de Prometheus, ou **Perses** (Apache-2.0, projet CNCF) en remplacement de Grafana.
- Journaux structurés JSON (niveau `LOG_LEVEL`) ; uptime externe sur `/api/health`.

## Conséquences
- Nouveau service à exploiter (mémoire de l'hôte partagé à surveiller). À trancher par Fabrice : hébergement de la supervision, destinataires des alertes.
