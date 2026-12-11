---
description: Règles globales de gouvernance agentique de FleetUpdate-Hub (niveau production critique).
---

# FleetUpdate-Hub — Gouvernance Agentique

> FleetUpdate-Hub exécute des mises à jour **avec privilèges élevés** sur de l'infrastructure de production
> (Proxmox VE, PBS, TrueNAS, OPNsense, Docker, Linux SSH, Home Assistant) et détient un coffre de
> credentials chiffrés. Une erreur d'agent peut casser un pare-feu, un hyperviseur ou un NAS, ou exposer
> toutes les clés du parc. Niveau d'exigence : **production critique**.

## 0. Hiérarchie des règles

1. [.agents/rules/00-critical-prod-safety.md](.agents/rules/00-critical-prod-safety.md) — interdits **bloquants** (priment sur tout).
2. [.agents/rules/01-project-standards.md](.agents/rules/01-project-standards.md) — standards d'architecture, erreurs, timeouts, idempotence, observabilité.
3. [.agents/rules/fleetupdate-rules.md](.agents/rules/fleetupdate-rules.md) — règles d'or sécurité / crypto / pipeline historiques.
4. Ce fichier.

En cas de conflit, la règle **la plus restrictive** s'applique. En cas de doute : **s'arrêter et demander**.

## 1. Directives Clés pour l'Assistant (historiques, inchangées)

- **Sécurité** : Ne divulguez jamais de secrets ou clés privées dans les logs ou le chat.
- **Cryptographie** : Vérifiez toujours l'implémentation AES-256-GCM (IV aléatoire 96 bits, Auth Tag 128 bits, timingSafeEqual).
- **Adaptateurs** : Respectez scrupuleusement le contrat `BaseServiceAdapter`.
- **Pipeline** : Aucune mise à jour sans sauvegarde/snapshot préalable réussie. Rollback automatique immédiat si le healthcheck échoue.
- **Typage** : TypeScript strict sans `any`. Validation Zod sur chaque endpoint.

## 2. Stack de référence (déduite du dépôt)

| Couche | Technologie |
| --- | --- |
| Backend | Node.js 20, TypeScript 5.5 `strict` (ESM `NodeNext`, imports suffixés `.js`), Express 4, `ws`, `ssh2`, Zod 3, JWT + bcrypt + otplib (2FA), helmet, express-rate-limit |
| Données | PostgreSQL 16, Prisma 5 (`backend/prisma/schema.prisma`, migrations SQL versionnées) |
| Frontend | React 18, Vite 5, Tailwind 3, axios, react-router 6, servi par nginx (alpine) |
| Tests | `node:test` + `node:assert/strict` exécutés via `tsx` (`backend/src/tests/*.test.ts`) — aucun test frontend |
| Infra | Docker multi-stage (utilisateur non-root), `docker-compose.yml` (réseaux `web-net` / `internal-net` / `mgmt-net`), images multi-arch sur GHCR |
| CI/CD | GitHub Actions : `ci.yml` (typecheck, tests, build, npm audit, Gitleaks), `codeql.yml`, `docker-publish.yml` (publie `latest` à chaque push sur `main` et sur tags `v*`), Dependabot |

## 3. Commandes de vérification obligatoires

Avant de déclarer une tâche terminée, exécuter **réellement** les commandes ci-dessous (miroir de `ci.yml`)
et rapporter la commande, le code de sortie et le résumé de sortie (ex. `# pass 42 / # fail 0`).

```bash
# Backend (obligatoire si backend/ est modifié)
cd backend && npm ci && npx prisma generate && npm run typecheck && npm test && npm run build

# Frontend (obligatoire si frontend/ est modifié)
cd frontend && npm ci && npm run typecheck && npm run build

# Schéma Prisma (obligatoire si backend/prisma/ est modifié)
cd backend && npx prisma validate

# Hygiène sécurité (obligatoire avant toute PR)
git diff --cached | grep -nE "(PRIVATE KEY|MASTER_ENCRYPTION_KEY=|JWT_SECRET=|password\s*[:=])" && echo "STOP: secret potentiel" || true
gitleaks detect --config .gitleaks.toml --no-banner   # si gitleaks est installé, sinon le signaler
cd backend && npm audit --audit-level=high ; cd ../frontend && npm audit --audit-level=high
```

- **Aucun linter n'est configuré** (pas d'ESLint ; `.prettierrc` existe mais Prettier n'est pas une dépendance) :
  ne pas inventer de `npm run lint`, ne pas reformater des fichiers entiers (bruit de diff).
- Une commande impossible à exécuter (pas de réseau, pas de DB) doit être marquée **`NON VÉRIFIÉ`** avec la raison.

## 4. Politique de micro-PR

- **1 PR = 1 intention**, branche dédiée depuis `main` : `feat/…`, `fix/…`, `docs/…`, `refactor/…` (cf. `CONTRIBUTING.md`).
- Commits **Conventional Commits** : `feat`, `fix`, `security`, `perf`, `docs`, `test`, `refactor` avec scope (`fix(proxmox): …`).
- Taille cible : **≤ 300 lignes modifiées et ≤ 10 fichiers** (hors lockfiles et tests). Au-delà : découper.
- Ne **jamais** mélanger dans une même PR : refactor + changement de comportement, migration DB + code applicatif
  dépendant, montée de dépendances + fonctionnalité, formatage + logique.
- Remplir `.github/pull_request_template.md` **et** ajouter deux sections : `## Preuves d'exécution` et `## Plan de rollback`.
- L'agent ne merge jamais sa propre PR ; la revue humaine est obligatoire pour toute zone critique (§7 de la règle 01).

## 5. Plan de rollback obligatoire (dans chaque PR)

1. **Code** : `git revert <sha>` puis CI verte → `docker-publish.yml` republie l'image ; ou redéploiement immédiat de
   l'image précédente : `TAG=sha-<sha7> docker compose up -d backend frontend` (tags `sha-*` produits par `metadata-action`).
2. **Base de données** : l'image N-1 doit fonctionner sur le schéma N (expand/contract). Prisma n'a pas de migration
   descendante : fournir le **SQL de retour arrière** dans la description de PR et exiger un `pg_dump` avant déploiement.
3. **Configuration** : lister toute variable d'environnement ajoutée/modifiée avec une valeur par défaut sûre.
4. **Signaux de détection** : `GET /api/health`, healthcheck Docker du backend, logs JSON `level=ERROR`,
   tâches `UpdateTask` en `FAILED` / `ROLLED_BACK`.
5. **Pipeline cible** : si la PR touche un adaptateur, décrire comment `rollback()` restaure la cible et comment cela a été testé (mocks).

## 6. Secrets — intouchables

- Ne jamais lire, afficher, copier, modifier ou committer : `.env*` (sauf `.env.example`), `secrets/*`, `*.secret`, `keys/`,
  le volume `ssh_keys`, `/run/secrets/*`, ni les valeurs de `MASTER_ENCRYPTION_KEY`, `JWT_SECRET`, `DATABASE_URL`,
  `TELEGRAM_BOT_TOKEN`, `DISCORD_WEBHOOK_URL`, tokens d'API cibles, clés SSH.
- Ne jamais élargir l'allowlist de `.gitleaks.toml` pour faire passer un scan.
- Ne jamais changer / régénérer `MASTER_ENCRYPTION_KEY` : toutes les lignes `credentials.encryptedPayload` et
  `system_settings.encryptedPayload` deviendraient indéchiffrables.
- Dans les tests, utiliser uniquement les valeurs factices déjà allowlistées (ex. `MOCK_TEST_KEY_DO_NOT_USE_IN_PROD`).

## 7. Migrations destructrices — interdites

- `docker-entrypoint.sh` exécute `prisma migrate deploy` **automatiquement au démarrage** du backend (avec repli
  `prisma db push`) : toute migration mergée est appliquée en production au déploiement suivant.
- Interdits sans approbation humaine explicite et PR dédiée : `DROP TABLE|COLUMN|TYPE`, `RENAME`, `ALTER COLUMN … TYPE`,
  `SET NOT NULL` sans défaut sur une colonne existante, suppression de valeur d'enum, `TRUNCATE`, `DELETE` de masse.
- Interdits **toujours** pour l'agent : `prisma migrate reset`, `prisma db push --accept-data-loss`, `prisma migrate dev`
  hors base locale jetable, modification d'une migration déjà présente dans `backend/prisma/migrations/`.
- Toute évolution de schéma suit le skill `zero-downtime-migration` (expand → migrate → contract, SQL idempotent `IF NOT EXISTS`).

## 8. Skills et workflows

| Type | Nom | Usage |
| --- | --- | --- |
| Skill | `security-owasp-audit` | Audit OWASP Top 10 / API Top 10 adapté (vault, JWT, RBAC, injection SSH, SSRF) |
| Skill | `sre-resilience-check` | Timeouts, retries, healthchecks, arrêt gracieux, WebSocket, pipeline |
| Skill | `zero-downtime-migration` | Évolution de schéma Prisma/PostgreSQL sans interruption |
| Skill | `characterization-testing` | Figer le comportement existant avant tout refactor |
| Workflow | `/audit-repo` | Audit multi-angles en lecture seule → `AUDIT_REPORT.md` (P0→P3) |
| Workflow | `/safe-refactor` | Caractérisation → refactor minimal → vérifications → auto-revue adversariale |
| Workflow | `/harden-service` | Durcissement résilience, timeouts, healthchecks, logs structurés |

Skills historiques toujours applicables : `fleetupdate-adapter-builder`, `fleetupdate-pipeline-reliability`,
`fleetupdate-security-auditor`, `fleetupdate-tdd-tester`, `fullstack-typescript-quality`, `github-readiness-sanitizer`.

## 9. Définition de « Terminé »

- [ ] Commandes du §3 exécutées, sorties réelles rapportées (ou `NON VÉRIFIÉ` justifié).
- [ ] Aucun secret / PII ajouté au code, aux logs, aux tests ou au chat.
- [ ] Tests ajoutés ou mis à jour ; aucun test désactivé, supprimé ou affaibli.
- [ ] PR micro, branche dédiée, plan de rollback rédigé.
- [ ] Aucune modification de `.github/workflows/`, `.gitleaks.toml`, `Dockerfile`, `docker-compose*.yml`,
      `docker-entrypoint.sh` ou `backend/prisma/migrations/` sans demande explicite.
