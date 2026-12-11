---
description: Refactor sûr en 4 temps — tests de caractérisation, refactor minimal, vérifications réelles, auto-revue adversariale.
---

# /safe-refactor — Refactor sans changement de comportement

Entrée attendue : le module ciblé et l'objectif du refactor. Si l'objectif implique un changement de comportement,
**s'arrêter** : ce n'est pas un refactor.

## Étape 0 — Cadrage

1. Lire `AGENTS.md` et les règles `00` / `01`. Identifier si le module est une zone critique (règle 01 §7).
2. Créer une branche : `git switch -c refactor/<module>-<objectif>` depuis `main` à jour.
3. Écrire en 5 lignes : périmètre exact (fichiers), invariants à préserver, ce qui est **hors périmètre**.
4. Ligne de base :

```bash
cd backend && npm ci && npx prisma generate && npm run typecheck && npm test
```

Si la ligne de base est rouge : s'arrêter et le signaler (on ne refactore pas sur une base cassée).

## Étape 1 — Tests de caractérisation (skill `characterization-testing`)

- Écrire `backend/src/tests/<module>.characterization.test.ts` couvrant chemin nominal, erreurs, limites, timeouts,
  séquence d'appels (SSH/HTTP/Prisma) et transitions `TaskStatus` si applicable.
- Les faire passer **sur le code actuel**, vérifier leur sensibilité (mutation temporaire → échec → annulation).
- Commit : `test(<scope>): characterize <module> current behavior`.

## Étape 2 — Refactor minimal

- Plus petit diff qui atteint l'objectif ; ≤ 300 lignes et ≤ 10 fichiers hors tests, sinon découper en plusieurs PR.
- Interdits : modifier les tests de caractérisation, changer une signature de `BaseServiceAdapter`, toucher
  `schema.prisma`/migrations, ajouter une dépendance, reformater des zones non concernées, introduire `any`.
- Conserver logs, codes d'erreur (`UPPER_SNAKE_CASE`), messages renvoyés au client et timeouts existants.
- Commits atomiques : `refactor(<scope>): <action>`.

## Étape 3 — Vérifications réelles

```bash
cd backend && npx prisma generate && npm run typecheck && npm test && npm run build
# si frontend touché
cd ../frontend && npm run typecheck && npm run build
git diff --stat main...HEAD
git diff main...HEAD -- backend/src/tests/ | rg "^-\s*(assert|await t\.test|test\()" && echo "STOP: test supprimé/modifié"
git diff main...HEAD | rg -n "^\+.*(: any\b|as any|@ts-ignore|@ts-expect-error|console\.log)" && echo "STOP: régression de typage/logs"
```

Rapporter chaque commande avec code de sortie et résumé. Toute commande non exécutable → `NON VÉRIFIÉ`.

## Étape 4 — Auto-revue adversariale

Relire le diff complet comme un relecteur hostile et répondre explicitement par écrit :

1. Quel comportement observable pourrait avoir changé (ordre des commandes SSH, exceptions, statuts, logs, timings) ?
   Est-il couvert par un test ?
2. Le refactor touche-t-il une branche d'erreur ou de rollback non couverte ?
3. Une promesse non attendue, un `catch` élargi, un `await` déplacé dans une boucle, un timer non nettoyé ?
4. Un secret ou une donnée sensible peut-il désormais apparaître dans un log ou une erreur ?
5. Le verrou de concurrence par hôte et l'ordre backup → update → healthcheck → rollback sont-ils intacts ?
6. Que se passe-t-il si cette PR est revertée seule ? (doit être trivial)

Tout « oui / incertain » sans test → ajouter un test ou réduire le refactor, puis repasser l'étape 3.

## Étape 5 — Livraison

- Pousser la branche (jamais `main`), ouvrir une PR avec le template + sections `## Preuves d'exécution`,
  `## Auto-revue adversariale`, `## Plan de rollback` (`git revert` du/des commit(s) de refactor ; aucun impact DB).
- Ne pas merger. S'arrêter et attendre la revue humaine.
