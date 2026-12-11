---
trigger: always_on
description: Standards d'architecture, gestion d'erreurs, timeouts, idempotence et observabilité de FleetUpdate-Hub.
---

# 01 — Standards Projet FleetUpdate-Hub

Standards déduits du code existant. Le code nouveau s'y conforme ; la dette existante est signalée, pas propagée.

## 1. Architecture backend (`backend/src/`)

- Flux en couches, sans court-circuit :
  `routes/*.routes.ts` → `middlewares/` (`authMiddleware` → `requireRole` → `validateBody` (Zod) → `audit`) →
  `controllers/` (HTTP uniquement) → `services/` (logique métier, transactions Prisma) →
  `core/` (pipeline, chiffrement, scheduler, notifications, registry) et `adapters/<cible>/` → `core/prisma.client.ts`.
- **ESM NodeNext** : imports relatifs suffixés `.js` (`'../core/logger.js'`).
- **Adaptateurs** : `adapters/<cible>/<cible>.adapter.ts` (étend `BaseServiceAdapter`) + `<cible>.client.ts`
  (transport HTTP/SSH). Enregistrement uniquement via `core/service.registry.ts`. L'orchestrateur ne connaît que
  l'interface abstraite ; aucun cas spécifique fournisseur dans `pipeline.engine.ts` (cf. `CONTRIBUTING.md`).
- Types partagés dans `types/` (`adapter.types.ts`, `pipeline.types.ts`, `auth.types.ts`) ; pas de type inline dupliqué.
- Singletons existants (`SchedulerService.getInstance()`, `HomeAssistantSyncService.getInstance()`) : ne pas en créer de nouveaux sans besoin.
- Frontend : appels HTTP uniquement via `frontend/src/services/*.ts` (instance axios de `services/api.ts`) ; types
  dans `src/types/index.ts` ; toute chaîne UI ajoutée dans **les deux** locales `i18n/locales/en.ts` et `fr.ts`.

## 2. Typage et validation

- TypeScript `strict`, **aucun `any` nouveau**. Utiliser `unknown` + narrowing (`err instanceof Error`).
  Dette connue à ne pas propager : `Logger` (`Record<string, any>`), `errorHandler(err: any)`, `catch (e: any)`.
- Chaque endpoint qui accepte des données passe par un schéma Zod. Pour tout nouveau schéma : `z.object({...}).strict()`.
  Constat : `middlewares/validation.middleware.ts` n'utilise pas encore `.strict()` (écart avec la règle historique, à traiter en PR dédiée).
- Valider aussi les sorties d'API tierces non fiables (réponses Proxmox/OPNsense/HA) avant usage métier.

## 3. Gestion d'erreurs

- Adaptateurs : retourner les résultats structurés de `adapter.types.ts` (`{ success, message, ... }`) pour les échecs
  métier attendus ; lever une `Error` explicite pour une capacité non supportée ; ne jamais faire crasher le processus.
- HTTP : propager les erreurs vers `middlewares/error.middleware.ts` (`statusCode`, `code`). En production, aucun
  message interne ni stack ne sort pour les 5xx (comportement existant à préserver).
- **Interdit** : `catch {}` vide ou `.catch(() => {})` silencieux dans du code nouveau — au minimum `logger.warn` avec
  contexte non sensible. (Dette existante : `syncAllHosts().catch(() => {})` dans `server.ts`.)
- Erreurs utilisateur en français, cohérentes avec l'existant ; codes machine en `UPPER_SNAKE_CASE`
  (`TASK_ALREADY_RUNNING`, `HOST_NOT_FOUND`).
- Ne jamais inclure credentials, commande complète avec secrets ou `endpointUrl` complète dans un message d'erreur
  renvoyé au client (tronquer comme `ssh.client.ts` : `command.slice(0, 80)`).

## 4. Timeouts (aucune I/O sans borne)

Valeurs de référence observées — tout nouvel appel réseau doit avoir un timeout **explicite** du même ordre :

| I/O | Référence actuelle |
| --- | --- |
| Connexion SSH (`readyTimeout`) | 15 s (`ssh.client.ts`) |
| Commande SSH | 300 s max par commande |
| API Docker / pull d'image | 15 s / 180 s (`docker.client.ts`) |
| API Proxmox / OPNsense | 30 s ; `waitForTask` 60 s avec deadline |
| Home Assistant / `safeFetch` | 8 s (`AbortController`) |
| Verrou `apt`/`dpkg` | `DPkg::Lock::Timeout=60…120` |

- HTTP sortant : `AbortController` + `clearTimeout` dans `finally`. SSH : timer + fermeture de connexion sur expiration.
- Boucles de polling : toujours une **deadline** et un intervalle (pattern `waitForTask`) ; jamais de `while (true)`.
- Retries : uniquement sur opérations idempotentes, nombre borné, backoff exponentiel avec jitter.
- Requêtes Prisma longues : pas de transaction interactive englobant un appel réseau vers une cible.

## 5. Idempotence et concurrence

- Une seule tâche active par hôte : verrou `SELECT … FOR UPDATE` + contrôle des statuts actifs dans une transaction
  (`services/updates.service.ts`). Toute nouvelle voie de déclenchement (scheduler, webhook, bulk, HA) passe par ce service.
- Noms de sauvegarde déterministes (`pre-update-<taskId[0..8]>`) ; `rollback()` doit pouvoir être rejoué sans aggraver l'état.
- Commandes cibles non interactives et rejouables (`DEBIAN_FRONTEND=noninteractive`, `--force-confold`).
- Au démarrage, les tâches orphelines sont marquées `FAILED` (`server.ts`) : ne pas supposer qu'une tâche interrompue
  a été annulée proprement côté cible.
- Webhooks entrants : comparaison du secret en temps constant (`timingSafeEqual`) ; traitement rejouable sans double effet.
- SQL de migration additif et idempotent (`ADD COLUMN IF NOT EXISTS`, `ADD VALUE IF NOT EXISTS`), comme les migrations existantes.

## 6. Observabilité

- Utiliser `core/logger.ts` (`rootLogger.child('<Module>')`), **pas `console.*`** dans du code nouveau
  (≈ 47 occurrences existantes hors tests = dette).
- En production, logs JSON sur stdout : `timestamp`, `level`, `module`, `message`, `requestId`, `context`.
  Le `requestId` provient de `AsyncLocalStorage` (en-tête `X-Request-Id`) : le conserver dans les traitements asynchrones.
- Champs de contexte autorisés : `hostId`, `taskId`, `adapterType`, `phase`, `durationMs`, `statusCode`, `attempt`.
  Interdits : voir règle 00 §2.
- Actions sensibles (connexion, 2FA, création/rotation de credential, déclenchement/rollback de mise à jour,
  changement de rôle) tracées dans `audit_logs` avec `details` masqués.
- Logs de pipeline : `UpdateTask.logs` (`PipelineLogEntry` : `timestamp`, `level`, `step`, `message`) + diffusion WebSocket.
- Santé : `GET /api/health` est une sonde de **liveness** (ne vérifie ni la DB ni le scheduler). Ne pas la rendre
  coûteuse ; une sonde de readiness éventuelle doit être un endpoint distinct.

## 7. Zones critiques (revue humaine obligatoire)

`core/pipeline.engine.ts`, `core/encryption.service.ts`, `services/vault.service.ts`, `config/index.ts`,
`services/auth.service.ts`, `middlewares/{auth,rbac,rate-limiter,validation}.middleware.ts`,
`controllers/webhook.controller.ts`, `services/updates.service.ts`, `adapters/**`, `services/ha-sync.service.ts`,
`core/notification.service.ts` (requêtes sortantes vers URLs configurables), `backend/prisma/**`,
`backend/docker-entrypoint.sh`, `scripts/setup-target-*`.

## 8. Tests

- `node:test` + `node:assert/strict`, fichiers `backend/src/tests/<sujet>.test.ts`, lancés par `npm test` (`tsx --test`).
- Mocks pour SSH2, API Docker, Prisma, HTTP ; aucune dépendance réseau ou base réelle.
- Toute correction de bug inclut un test de non-régression qui échoue sans le correctif.
