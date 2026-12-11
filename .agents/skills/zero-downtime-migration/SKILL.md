---
name: zero-downtime-migration
description: Use this skill whenever the Prisma schema (backend/prisma/schema.prisma) or SQL migrations of FleetUpdate-Hub must change. Enforces expand/migrate/contract on PostgreSQL 16, additive idempotent SQL, N-1 image compatibility, mandatory backup and a written SQL rollback, given that docker-entrypoint.sh auto-applies migrations at startup.
---

# Migration Sans Interruption — Prisma 5 / PostgreSQL 16

## Contexte spécifique au dépôt

- Schéma : `backend/prisma/schema.prisma` ; migrations : `backend/prisma/migrations/<horodatage>_<nom>/migration.sql`.
- **Application automatique** : `backend/docker-entrypoint.sh` lance `npx prisma migrate deploy` à chaque démarrage
  du conteneur backend, avec repli `prisma migrate resolve` puis `prisma db push --skip-generate`. Une migration
  mergée sur `main` part donc en production au prochain déploiement de l'image `latest`.
- Prisma ne génère **pas** de migration descendante : le retour arrière est à écrire à la main.
- Convention existante : SQL idempotent (`ADD COLUMN IF NOT EXISTS`, `ALTER TYPE … ADD VALUE IF NOT EXISTS`).
- Données critiques : `credentials.encryptedPayload` et `system_settings.encryptedPayload` (chiffrés AES-256-GCM —
  ne jamais les transformer en SQL), `audit_logs` (piste d'audit, append-only), `update_tasks.logs` (JSON).

## Interdits (cf. règle 00 §8 et AGENTS.md §7)

`prisma migrate reset`, `db push --accept-data-loss`, `migrate dev` hors base locale jetable, édition d'une migration
existante, `DROP`/`RENAME`/changement de type/`SET NOT NULL` sans défaut dans la même release que le code qui en dépend.

## Méthode Expand → Migrate → Contract

Chaque étape = **une micro-PR distincte**, déployée et observée avant la suivante.

1. **Expand** (additif uniquement)
   - Nouvelle colonne **nullable** ou avec `DEFAULT` ; nouvelle table ; nouvel index ; nouvelle valeur d'enum.
   - Index sur table volumineuse (`audit_logs`, `update_tasks`) : `CREATE INDEX CONCURRENTLY IF NOT EXISTS` dans une
     migration **contenant uniquement cette instruction** (pas de transaction possible) — à valider avec un humain.
   - L'image N-1 doit continuer à fonctionner sur ce schéma (elle ignore la nouvelle colonne).
2. **Migrate** (code)
   - Le code écrit dans l'ancien **et** le nouveau champ (double écriture), lit l'ancien.
   - Backfill par lots bornés (ex. 500 lignes, idempotent, relançable) via script revu — jamais dans `migration.sql`
     s'il peut verrouiller longtemps.
   - Basculer la lecture sur le nouveau champ une fois le backfill vérifié.
3. **Contract** (destructif — approbation humaine explicite obligatoire)
   - Après au moins une release stable sans lecture de l'ancien champ : suppression / `NOT NULL`.
   - PR dédiée, `pg_dump` vérifié avant, fenêtre annoncée.

### Cas fréquents

| Changement | Approche |
| --- | --- |
| Renommer une colonne | Ajouter la nouvelle → double écriture → backfill → lecture nouvelle → supprimer l'ancienne (3 PR min.) |
| Rendre une colonne obligatoire | Ajouter `DEFAULT` → backfill → `SET NOT NULL` en phase Contract |
| Ajouter une valeur d'enum (`HostType`, `TaskStatus`) | `ADD VALUE IF NOT EXISTS` ; ne jamais retirer une valeur sans phase Contract ; vérifier les `switch` exhaustifs et le frontend |
| Changer un type | Nouvelle colonne typée + backfill, jamais `ALTER COLUMN TYPE` sur table peuplée |

## Procédure de génération (base locale jetable uniquement)

```bash
docker compose -f docker-compose.dev.yml up -d db            # PostgreSQL 16 local de dev
cd backend
# DATABASE_URL doit pointer vers la base locale de dev, jamais vers la production
npx prisma validate
npx prisma migrate dev --create-only --name <nom_explicite>   # génère sans appliquer
# Relire et rendre le SQL idempotent / additif, puis :
npx prisma migrate deploy && npx prisma generate
npm run typecheck && npm test && npm run build
```

Contrôle du SQL généré avant commit :

```bash
rg -n -i "drop |rename |alter column .* type|set not null|truncate|delete from" backend/prisma/migrations/<dossier>/migration.sql \
  && echo "STOP: instruction destructive — phase Contract + approbation humaine requise"
```

## Contenu obligatoire de la PR

- Phase (Expand / Migrate / Contract) et lien vers les PR des autres phases.
- SQL appliqué + **SQL de rollback** écrit à la main (dans la description de PR, pas dans `migrations/`).
- Preuve de compatibilité N-1 (raisonnement + tests).
- Estimation des verrous (tables touchées, volumétrie supposée) ; commande `pg_dump` à exécuter avant déploiement.
- Impact sur le repli `db push` de `docker-entrypoint.sh` (ne doit jamais être nécessaire).
