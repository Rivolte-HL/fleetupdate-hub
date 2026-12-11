---
name: sre-resilience-check
description: Use this skill to assess or improve the runtime resilience of FleetUpdate-Hub - network timeouts, bounded retries, polling deadlines, health/readiness probes, graceful shutdown (SIGTERM, Prisma disconnect, WebSocket close), stale task reconciliation, Home Assistant WebSocket reconnection and the 5-phase update pipeline failure modes.
---

# Vérification de Résilience SRE — FleetUpdate-Hub

Objectif : garantir que chaque dépendance (PostgreSQL, cibles SSH/HTTP, Home Assistant, webhooks de
notification) peut être lente, absente ou incohérente **sans** bloquer le processus, corrompre une tâche ou
laisser une cible à moitié mise à jour.

## 1. Inventaire des dépendances et de leurs bornes

```bash
rg -n "timeout|Timeout|AbortController|readyTimeout|setTimeout|setInterval" backend/src --glob '!**/tests/**'
rg -n "while \(|for \(;;\)" backend/src --glob '!**/tests/**'
rg -n "retry|attempt|backoff" backend/src --glob '!**/tests/**'
```

Produire un tableau `dépendance | fichier | timeout | retry | comportement en échec`. Référence attendue :
règle `01-project-standards.md` §4. Toute I/O sans timeout = **P1** (P0 si elle bloque le pipeline sans rollback).

## 2. Points de contrôle

| Domaine | Contrôle | Emplacement |
| --- | --- | --- |
| Arrêt gracieux | Gestion `SIGTERM`/`SIGINT` : arrêt du scheduler, fermeture `wss`, `server.close()`, `prisma.$disconnect()`, délai max | `server.ts` (aucun handler détecté lors de la reconnaissance) |
| Tâches interrompues | Une tâche coupée pendant `UPDATING` est marquée `FAILED` au redémarrage — aucun rollback, aucune notification ? | `server.ts` (réconciliation au `listen`) |
| Pipeline | Chaque phase a-t-elle une borne de temps ? Échec du rollback lui-même → statut, notification, log ? | `core/pipeline.engine.ts` |
| Healthcheck cible | Fenêtre d'observation (défaut 60 s, `healthCheckTimeoutSeconds`), sondes multiples, pas de faux positif | adaptateurs `healthCheck()` |
| Concurrence | Verrou par hôte respecté par scheduler, webhook, bulk et HA sync | `services/updates.service.ts`, `core/scheduler.service.ts` |
| Scheduler | Pas de chevauchement d'exécutions horaires ; erreurs isolées par hôte | `core/scheduler.service.ts` |
| HA WebSocket | Reconnexion avec backoff borné + jitter, heartbeat, nettoyage des timers, pas de fuite d'écouteurs | `services/ha-sync.service.ts` |
| Notifications | Timeout + échec non bloquant pour le pipeline | `core/notification.service.ts` |
| Liveness / readiness | `/api/health` = liveness pur ; readiness (DB joignable) séparée si ajoutée | `server.ts`, `backend/Dockerfile`, `docker-compose.yml` |
| Démarrage | Migrations automatiques + repli `prisma db push` : risque de dérive de schéma silencieuse | `backend/docker-entrypoint.sh` |
| Exceptions globales | `unhandledRejection` / `uncaughtException` journalisés en JSON puis arrêt contrôlé | `server.ts` |

## 3. Scénarios de panne à raisonner (et à tester avec mocks)

1. Cible injoignable pendant `createBackup` → aucune mise à jour, tâche `FAILED`, notification.
2. Timeout SSH pendant `applyUpdate` → rollback déclenché, logs WebSocket complets.
3. Healthcheck KO après update → rollback ; rollback KO → statut explicite + alerte, jamais `SUCCESS`.
4. PostgreSQL indisponible 30 s → requêtes HTTP en 5xx propres, pas de crash, reprise automatique.
5. Redémarrage du backend en plein `UPDATING` → état final cohérent et visible par l'opérateur.
6. Home Assistant renvoie des déconnexions en boucle → backoff, pas de saturation CPU/log.
7. Deux déclenchements simultanés sur le même hôte → un seul passe (`TASK_ALREADY_RUNNING`).

## 4. Vérifications

```bash
cd backend && npx prisma generate && npm run typecheck && npm test && npm run build
```

Les tests de résilience utilisent des faux timers ou des mocks qui retardent/rejettent (`node:test` `mock.timers`,
stubs de clients) — jamais de vraie cible.

## 5. Sortie

Pour chaque constat : sévérité P0→P3, preuve `fichier:ligne`, scénario de panne, correctif minimal proposé
(une micro-PR par constat), test qui le prouve, plan de rollback.
