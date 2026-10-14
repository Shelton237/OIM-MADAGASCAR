# Configurer la conversion PDF des rapports

**Qui** : Saturin (serveur, `.env`, Compose). La mise en service est décidée par Fabrice (ressources du serveur partagé).
**Référence** : ADR-0020, `docs/api/integrations.md` (« PDF copies »), `deploy/docker-compose.prod.yml` (service `gotenberg`).

## 1. Principe

- Le PDF d'un rapport est une **conversion du fichier Word (ou Excel) déjà généré**, faite par un service séparé compatible **Gotenberg** (LibreOffice dans son propre conteneur). La plateforme lui envoie le fichier en HTTP (`POST /forms/libreoffice/convert`) et reçoit le PDF.
- Le service est **optionnel** et **jamais démarré par défaut** : il est rangé dans le profil Compose `pdf`. Sans lui, `PDF_CONVERTER_URL` est vide, l'écran Rapports masque le format PDF de la diffusion et « Exporter en PDF » imprime l'aperçu du navigateur.
- Licences : Gotenberg est sous MIT ; LibreOffice (MPL-2.0) tourne **dans ce conteneur séparé** et n'est appelé que par HTTP. Ce n'est pas une dépendance npm : le contrôle de licences de la CI n'est pas concerné (ADR-0003, ADR-0020).
- Réseau : le conteneur est sur le réseau interne `backend` uniquement (aucun port publié, aucun accès Internet). La plateforme n'accepte en http qu'une adresse interne (nom de service Docker, boucle locale, adresse privée) ; toute autre adresse doit être en https.

## 2. Activer (serveur)

1. Dans `deploy/.env` :
   - `COMPOSE_PROFILES=pdf` (s'il y a déjà des profils : les séparer par des virgules, par exemple `COMPOSE_PROFILES=bootstrap,pdf`) ;
   - `PDF_CONVERTER_URL=http://gotenberg:3000` ;
   - optionnel : `GOTENBERG_MEM_LIMIT` (1g par défaut ; 1,5g si de gros classeurs Excel sont convertis), `PDF_CONVERTER_TIMEOUT_SECONDS` (120 par défaut, 5 à 600), `GOTENBERG_IMAGE` pour changer la version figée de l'image.
2. Déployer comme d'habitude (`docs/runbooks/deploiement.md`) : la variable est lue par le web et le worker.
3. Vérifier : `docker compose -f deploy/docker-compose.prod.yml ps gotenberg` → `healthy`. Depuis le worker : `docker compose -f deploy/docker-compose.prod.yml exec worker node -e "fetch('http://gotenberg:3000/health').then(r=>console.log(r.status))"` → `200`.
4. Contrôle fonctionnel : écran **Rapports** → « Exporter en PDF » télécharge un fichier PDF depuis l'historique des versions ; la case « PDF » apparaît dans « Programmer / Diffuser ».

## 3. Développement local

```bash
docker run --rm -p 127.0.0.1:3100:3000 gotenberg/gotenberg:8.20.1
# .env : PDF_CONVERTER_URL=http://127.0.0.1:3100
```

## 4. Incidents

| Symptôme | Cause probable | Action |
|---|---|---|
| Avertissement `pdf_unavailable` sur une version | `PDF_CONVERTER_URL` vide ou refusé (http vers une adresse publique, identifiants ou paramètres dans l'URL) | Corriger la variable, redéployer |
| Avertissement `pdf_failed` « unreachable » ou « timeout » | Service arrêté, saturé, ou délai trop court | `docker compose ... logs gotenberg` ; relancer le service ; augmenter `PDF_CONVERTER_TIMEOUT_SECONDS` ou `GOTENBERG_MEM_LIMIT` |
| `pdf_failed` « answered HTTP 5xx » | Conversion LibreOffice en échec (fichier inhabituel) | Ouvrir le fichier Word de la version : s'il s'ouvre, signaler le cas à l'agent de développement avec l'identifiant de la version |
| Envoi programmé « Échec » motif « la copie PDF n'a pas pu être produite » | Une des causes ci-dessus au moment de l'envoi | Corriger, puis « Envoyer maintenant » |

Le Word ou l'Excel d'une version reste toujours disponible : un échec de conversion n'empêche jamais la génération.

## 5. Désactiver

1. Vider `PDF_CONVERTER_URL` et retirer `pdf` de `COMPOSE_PROFILES`, redéployer, puis `docker compose -f deploy/docker-compose.prod.yml rm -sf gotenberg`.
2. Les versions déjà produites gardent leur PDF. Retirer le format PDF des diffusions programmées qui l'utilisent (sinon leurs envois échouent avec un motif explicite).
