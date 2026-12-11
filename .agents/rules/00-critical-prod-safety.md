---
trigger: always_on
description: Interdits bloquants de sécurité production pour tout agent travaillant sur FleetUpdate-Hub.
---

# 00 — Sécurité Production Critique (BLOQUANT)

Chaque règle ci-dessous est **bloquante**. Si une tâche ne peut être accomplie sans en enfreindre une :
**s'arrêter, expliquer le conflit, demander une décision humaine.** Aucune exception implicite.

## 1. Git et livraison

- **Interdit** : `git push` vers `main`, `git push --force` / `--force-with-lease` sur une branche partagée,
  réécriture d'historique publié, `--no-verify`, merge de sa propre PR.
- **Interdit** : créer ou pousser un tag `v*` — il déclenche `docker-publish.yml` et publie des images GHCR.
- Tout push sur `main` publie l'image `latest` : travailler **uniquement** sur une branche dédiée + PR revue.
- Constat : la branche `main` n'est **pas protégée** côté GitHub (vérifié via l'API). L'agent doit donc
  s'imposer lui-même cette discipline.

## 2. Secrets et PII — jamais dans les logs, le code, les tests ou le chat

- Secrets : `MASTER_ENCRYPTION_KEY`, `JWT_SECRET`, `DATABASE_URL`, mots de passe, hashes bcrypt, secrets TOTP
  (`twoFactorSecret`), tokens API (Proxmox, PBS, OPNsense, TrueNAS, Home Assistant, Telegram, Discord,
  Nextcloud Talk), clés SSH privées, `encryptedPayload` déchiffré, JWT complets, cookies de session.
- PII / données sensibles d'infrastructure : e-mails utilisateurs, adresses IP clientes (`audit_logs.ipAddress`),
  `endpointUrl` / IP des cibles, noms d'hôtes internes, contenu brut de `req.body` / `req.headers`.
- **Interdit** : `console.log(req.body)`, `JSON.stringify(credentials)`, logger un objet `error` contenant une
  config de requête (axios/ssh2), ajouter un secret dans un message d'exception renvoyé au client.
- Masquer avec `***` ou une empreinte non réversible (ex. 4 derniers caractères, comme `keyFingerprint`).
- Ne jamais lire ni afficher `.env`, `secrets/*`, `keys/*`, `*.secret`, `/run/secrets/*`.

## 3. Tests avant refactor

- **Interdit** de refactorer du code non couvert. Écrire d'abord des **tests de caractérisation** (skill
  `characterization-testing`) qui passent sur le code actuel, puis refactorer sans les modifier.
- Zones où c'est non négociable : `core/pipeline.engine.ts`, `core/encryption.service.ts`, `services/vault.service.ts`,
  `services/auth.service.ts`, `middlewares/*`, `adapters/**`, `services/updates.service.ts`, `services/ha-sync.service.ts`.
- **Interdit** : supprimer, désactiver (`test.skip`, `t.skip`, `.only`, `todo`) ou affaiblir une assertion pour
  rendre la suite verte ; ajouter `// @ts-ignore`, `// @ts-expect-error`, `as any` ou `as unknown as` pour faire compiler.

## 4. Preuves d'exécution réelles

- **Interdit** d'affirmer « les tests passent », « le build est OK » ou « vérifié » sans avoir exécuté la commande
  dans cette session. Rapporter : commande exacte, répertoire, code de sortie, lignes de résumé.
- **Interdit** de fabriquer, extrapoler ou « reconstituer » une sortie de commande.
- Si une commande ne peut pas être lancée (pas de DB, pas de réseau, dépendance absente) : écrire **`NON VÉRIFIÉ`**
  avec la raison exacte, et ne pas conclure positivement.

## 5. Infrastructure réelle — aucune action

- **Interdit** : exécuter un adaptateur, un client SSH/HTTP ou un script contre une cible réelle ; lancer
  `scripts/setup-target-*.sh`, `scripts/deploy-prod.sh`, `scripts/generate-secrets.*` ; `docker compose up`
  sur un environnement non local ; toute commande `apt`, `zfs`, `pct`, `qm`, `configctl` hors mocks.
- Les tests utilisent **exclusivement** des mocks (SSH2, Docker API, Prisma, HTTP). Aucun appel réseau sortant dans les tests.

## 6. Invariants du pipeline de mise à jour

- **Interdit** de supprimer, contourner, rendre optionnel ou réordonner : pre-flight → backup/snapshot →
  apply → health check → rollback automatique.
- **Interdit** de lancer `applyUpdate` si `createBackup` n'a pas retourné `success: true` **et** un `backupId`.
- **Interdit** d'affaiblir le verrou de concurrence par hôte (`SELECT … FOR UPDATE` + contrôle `TASK_ALREADY_RUNNING`
  dans `services/updates.service.ts`) ou de réduire une fenêtre de healthcheck sans approbation.

## 7. Contrôles de sécurité et CI — ne pas affaiblir

- **Interdit sans demande explicite** : modifier `.github/workflows/*`, `.github/dependabot.yml`, `.gitleaks.toml`,
  `backend/Dockerfile`, `frontend/Dockerfile`, `docker-compose*.yml`, `backend/docker-entrypoint.sh`, `frontend/nginx.conf`.
- **Interdit** d'affaiblir : helmet, rate limiter, CORS, `requireRole` (RBAC), vérification `tokenVersion` du JWT,
  2FA, `crypto.timingSafeEqual`, IV aléatoire 96 bits / auth tag 128 bits, utilisateur non-root des images,
  segmentation réseau (`internal-net` est `internal: true`).

## 8. Base de données et commandes destructrices

- **Interdit** : `prisma migrate reset`, `prisma db push --accept-data-loss`, `prisma migrate dev` hors base locale
  jetable, modification d'une migration existante, SQL destructif (`DROP`, `TRUNCATE`, `DELETE` sans `WHERE` précis).
- **Interdit** : `rm -rf` hors `dist/` / `node_modules/`, `docker volume rm`, `docker system prune`, suppression de
  `postgres_data` ou `ssh_keys`.

## 9. Conditions d'arrêt obligatoires

S'arrêter et demander si : une règle ci-dessus doit être enfreinte ; le changement dépasse la micro-PR ;
une migration non additive est nécessaire ; un secret est découvert dans le dépôt ou l'historique (le signaler
**sans le recopier**) ; le comportement attendu est ambigu.
