---
name: security-owasp-audit
description: Use this skill to run a read-only OWASP Top 10 / OWASP API Security Top 10 audit of FleetUpdate-Hub (Express + Prisma + React), covering the AES-256-GCM vault, JWT/2FA/RBAC, SSH command injection in adapters, SSRF via notifications and target URLs, webhooks, and dependency/secret hygiene.
---

# Audit Sécurité OWASP — FleetUpdate-Hub

Audit **en lecture seule**. Aucun correctif dans ce skill : chaque constat devient une entrée classée P0→P3
avec preuve (`fichier:ligne`) et recommandation. Ne jamais recopier un secret trouvé : citer l'emplacement et masquer.

## Préparation

```bash
cd backend && npm ci && npx prisma generate      # nécessaire pour typecheck/tests
git ls-files | wc -l && git log --oneline -n 5
```

## Grille de contrôle (mappée sur le code réel)

| OWASP | Où regarder | Questions à trancher |
| --- | --- | --- |
| A01 / API1/API5 — Contrôle d'accès | `routes/*.routes.ts`, `middlewares/rbac.middleware.ts`, `middlewares/auth.middleware.ts` | Chaque route mutante est-elle couverte par `authMiddleware` + `requireRole(...)` adapté (ADMIN/OPERATOR/VIEWER) ? Accès objet par `id` vérifié ? WebSocket (`server.ts`, `wss`) authentifié ? |
| A02 — Crypto | `core/encryption.service.ts`, `services/vault.service.ts`, `config/index.ts` | IV `randomBytes(12)` par chiffrement, auth tag 16 octets vérifié, format `iv:authTag:ciphertext`, clé 32 octets, refus des clés par défaut en prod, aucune réutilisation d'IV, `timingSafeEqual` pour comparaisons. |
| A03 — Injection | `adapters/**` (construction de commandes `executeCommand`), `prisma.$queryRaw` | Interpolation de champs utilisateur (`host.metadata`, nom de conteneur, VMID, dataset ZFS, nom de backup) dans une commande shell ? `$queryRaw` paramétré (template tag) et non `$queryRawUnsafe` ? |
| A04 — Conception | `core/pipeline.engine.ts`, `services/updates.service.ts` | Backup obligatoire avant update, rollback auto, verrou par hôte, réconciliation au redémarrage. |
| A05 — Configuration | `server.ts` (helmet, CORS, cookies), `frontend/nginx.conf`, `docker-compose.yml`, Dockerfiles | CORS restrictif, cookies `httpOnly`/`secure`/`sameSite`, CSP, utilisateur non-root, ports exposés, réseau `internal-net`. |
| A06 — Composants | `package-lock.json` (back/front) | `npm audit --audit-level=high` (non bloquant en CI : `|| true`). |
| A07 — Authentification | `services/auth.service.ts`, `middlewares/rate-limiter.middleware.ts` | bcrypt (coût), JWT : algorithme fixé, expiration, révocation via `tokenVersion`, 2FA TOTP (fenêtre, secret chiffré ?), rate limit login/2FA, énumération d'utilisateurs. |
| A08 — Intégrité | `controllers/webhook.controller.ts`, `.github/workflows/*` | Secret webhook comparé en temps constant, longueur vérifiée avant `timingSafeEqual`, actions GitHub épinglées. |
| A09 — Journalisation | `core/logger.ts`, `middlewares/error.middleware.ts`, `middlewares/audit.middleware.ts`, `console.*` | Fuite de secrets/PII (`console.error(err)` complet dans `errorHandler`), actions sensibles auditées, masquage `***`. |
| A10 — SSRF | `core/notification.service.ts`, `services/ha-sync.service.ts`, `Host.endpointUrl`, clients d'adaptateurs | URL de webhook/cible contrôlée par un utilisateur → accès au réseau interne / métadonnées ? Restriction de schéma, redirections, `rejectUnauthorized`. |
| API4 — Ressources | rate limiter, taille de body Express, bulk update | Limites de payload, pagination des logs d'audit, bulk sans plafond ? |

## Commandes de collecte (lecture seule)

```bash
rg -n "executeCommand\(" backend/src/adapters | head -50
rg -n "\$\{[^}]*(host|meta|metadata|name|container|vmid|dataset|backup)[^}]*\}" backend/src/adapters
rg -n "queryRawUnsafe|executeRawUnsafe|\$queryRaw|\$executeRaw" backend/src
rg -n "router\.(post|put|patch|delete)\(" backend/src/routes
rg -n "requireRole|authMiddleware|validateBody" backend/src/routes backend/src/server.ts
rg -n "rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED" backend/src
rg -n "console\.(log|error|warn)" backend/src --glob '!**/tests/**'
rg -n "randomBytes\(|createCipheriv|getAuthTag|setAuthTag|timingSafeEqual" backend/src
cd backend && npm audit --audit-level=high; cd ../frontend && npm audit --audit-level=high
gitleaks detect --config .gitleaks.toml --no-banner   # si disponible ; sinon NON VÉRIFIÉ
```

## Classification

- **P0** : exploitation directe → compromission du vault, RCE sur une cible, contournement d'auth/RBAC, secret en clair committé.
- **P1** : exploitation plausible avec prérequis (SSRF interne, injection via champ admin, fuite de secret dans les logs).
- **P2** : défense en profondeur manquante (CSP, `.strict()` Zod absent, audit npm non bloquant).
- **P3** : hygiène / dette (typage `any`, `console.*`).

## Format de constat

```markdown
### [P1] SEC-003 — Titre court
- **OWASP** : A10 SSRF
- **Preuve** : `backend/src/core/notification.service.ts:123` (extrait ≤ 5 lignes, secrets masqués)
- **Impact** : …
- **Recommandation** : … (micro-PR proposée, test de non-régression attendu)
- **Confiance** : Élevée / Moyenne / Faible (justifier)
```

Ne jamais marquer un constat « confirmé » sans preuve dans le code ; les hypothèses sont étiquetées « à vérifier ».
