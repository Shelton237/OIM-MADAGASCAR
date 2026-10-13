# ADR-0003 — Licences permissives uniquement

- Statut : accepté
- Date : 2026-10-07

## Contexte
Exigence R-CT-4 du SRS : le client doit pouvoir réutiliser et héberger le code sans contrainte de copyleft.

## Décision
Seules les licences MIT, Apache-2.0, BSD, ISC (et OFL pour les polices) sont admises en dépendance de production. Exclus nommément : **Grafana** (AGPL), **MinIO** (AGPL), TimescaleDB (licence TSL), Redis récent (licences RSAL/SSPL). La CI (`.github/scripts/check-licenses.mjs`) échoue sur GPL, AGPL, SSPL ; LGPL, MPL et inconnues sont signalées.

## Conséquences
- Toute nouvelle dépendance se vérifie avant ajout. Pour la supervision, voir ADR-0015 (Prometheus oui, Grafana non).
- Les modules payants de docxtemplater ne sont pas utilisés (cœur MIT seulement).
