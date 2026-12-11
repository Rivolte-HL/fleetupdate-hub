---
description: Durcissement d'un service ou module de FleetUpdate-Hub — timeouts, retries bornés, healthchecks, arrêt gracieux, logs structurés.
---

# /harden-service — Durcissement de résilience

Entrée attendue : le service ou module ciblé (ex. `core/notification.service.ts`, `adapters/opnsense`,
`server.ts` arrêt gracieux). Un durcissement = **un problème = une micro-PR**. Toute modification de
`Dockerfile`, `docker-compose*.yml`, `docker-entrypoint.sh` ou `.github/workflows/` exige une demande explicite.

## Étape 0 — Cadrage

1. Lire `AGENTS.md`, règles `00` / `01`, skill `sre-resilience-check` (et `fleetupdate-pipeline-reliability` si le
   pipeline est concerné).
2. Branche : `git switch -c fix/<module>-hardening-<sujet>`.
3. Ligne de base : `cd backend && npm ci && npx prisma generate && npm run typecheck && npm test`.

## Étape 1 — Diagnostic (lecture seule)

Dresser pour le module le tableau `I/O | timeout | retry | comportement en échec | log | test existant` :

```bash
rg -n "https?\.request|fetch\(|axios|executeCommand|new WebSocket|\$transaction|setInterval|setTimeout" <chemin-du-module>
rg -n "catch\s*\(|\.catch\(" <chemin-du-module>
rg -n "console\.(log|error|warn)" <chemin-du-module>
```

Classer chaque manque P0→P3 et choisir **un seul** sujet pour cette PR.

## Étape 2 — Tests d'abord

- Si le comportement actuel n'est pas couvert : tests de caractérisation (skill `characterization-testing`).
- Écrire le test du comportement durci **qui échoue** sur le code actuel (ex. stub qui ne répond jamais →
  le test attend un rejet après le timeout, avec `mock.timers`).

## Étape 3 — Correctifs types (appliquer seulement celui choisi)

| Sujet | Implémentation attendue |
| --- | --- |
| Timeout HTTP | `AbortController` + `setTimeout` + `clearTimeout` en `finally`, valeur explicite cohérente avec règle 01 §4 |
| Timeout SSH | `readyTimeout` + timer d'exécution + `conn.end()` à l'expiration (pattern `ssh.client.ts`) |
| Polling | Deadline + intervalle (pattern `waitForTask`), erreur explicite à l'expiration |
| Retry | Seulement si idempotent ; max N tentatives, backoff exponentiel + jitter, log `attempt` |
| Arrêt gracieux | Handler `SIGTERM`/`SIGINT` : stop scheduler et watcher HA → fermer `wss` → `server.close()` → `prisma.$disconnect()` → sortie bornée (≤ 10 s, cohérent avec `docker stop`). Une tâche en `UPDATING` ne doit jamais être interrompue silencieusement : journaliser son état |
| Healthcheck | Liveness (`/api/health`) inchangée et légère ; readiness éventuelle sur endpoint distinct (ping DB borné) ; healthcheck Docker modifié uniquement sur demande |
| Logs structurés | Remplacer `console.*` du module par `rootLogger.child('<Module>')` ; champs `hostId`, `taskId`, `phase`, `durationMs`, `attempt` ; aucun secret/PII |
| Erreurs | Supprimer les `catch` silencieux ; `unknown` + narrowing ; codes `UPPER_SNAKE_CASE` |
| Notifications / sorties | Échec non bloquant pour le pipeline, timeout, pas de suivi de redirection vers réseau interne |

Contraintes : ne pas changer la sémantique du pipeline 5 phases, ni le verrou par hôte, ni les timeouts existants
à la baisse sans justification chiffrée ; pas de nouvelle dépendance sans accord.

## Étape 4 — Vérifications réelles

```bash
cd backend && npx prisma generate && npm run typecheck && npm test && npm run build
git diff main...HEAD | rg -n "^\+.*(: any\b|as any|@ts-ignore|console\.(log|error))" && echo "STOP"
git diff main...HEAD | rg -n -i "^\+.*(password|secret|token|privateKey)" && echo "VÉRIFIER: donnée sensible potentielle"
```

Rapporter commande, code de sortie, résumé ; `NON VÉRIFIÉ` si impossible.

## Étape 5 — Auto-revue adversariale

- Le nouveau timeout peut-il interrompre une opération légitime longue (pull d'image, `dist-upgrade`, vzdump) ?
- Un retry peut-il dupliquer un effet sur la cible (double snapshot, double redémarrage, double notification) ?
- L'arrêt gracieux peut-il laisser une cible à moitié mise à jour sans trace exploitable ?
- Un log ajouté peut-il exposer `endpointUrl`, un token ou un e-mail ?

## Étape 6 — Livraison

PR avec template + `## Preuves d'exécution`, `## Scénario de panne couvert`, `## Plan de rollback`
(`git revert`, ou `TAG=sha-<sha7> docker compose up -d backend`). Ne pas merger ; attendre la revue humaine.
