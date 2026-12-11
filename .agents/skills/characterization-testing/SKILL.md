---
name: characterization-testing
description: Use this skill before refactoring or modifying untested or critical code in FleetUpdate-Hub (pipeline engine, adapters, vault, auth, middlewares, services). Captures current observable behavior with node:test + tsx tests and mocks (SSH2, Docker API, Prisma, HTTP) so that refactors can be proven behavior-preserving.
---

# Tests de Caractérisation — FleetUpdate-Hub

Un test de caractérisation **décrit ce que le code fait aujourd'hui**, pas ce qu'il devrait faire. Il sert de filet
avant un refactor. Un comportement suspect est figé tel quel, puis signalé (`// CARACTÉRISATION: comportement
actuel, potentiellement un bug — voir AUDIT SEC-xxx`) ; on ne le corrige pas dans la même PR.

## Outillage du dépôt

- Runner : `node:test` + `node:assert/strict`, exécuté via `tsx --test src/tests/*.test.ts` (`npm test` dans `backend/`).
- Emplacement : `backend/src/tests/<module>.characterization.test.ts` (reste capturé par le glob `*.test.ts`).
- Exemples existants à imiter : `pipeline.test.ts`, `adapters.test.ts`, `docker.adapter.test.ts`, `security.hardening.test.ts`.
- Aucun accès réseau, aucune base réelle, aucune cible réelle. Le serveur ne démarre pas en test
  (`isTestEnv` dans `server.ts`).

## Procédure

1. **Délimiter** la surface : fonctions publiques / méthodes d'adaptateur / handlers touchés par le refactor.
   Lister leurs entrées, sorties, effets de bord (appels Prisma, commandes SSH, requêtes HTTP, logs, events WebSocket).
2. **Isoler les dépendances** par injection ou substitution :
   - SSH : faux client qui enregistre les commandes (`executeCommand`) et renvoie `{ stdout, stderr, code }` scriptés.
   - Docker / Proxmox / OPNsense / TrueNAS / HA : stub du `*.client.ts` ou de `fetch`/`https.request`.
   - Prisma : objet factice exposant uniquement les méthodes utilisées (`updateTask.update`, `$transaction`…).
   - Temps : `mock.timers` de `node:test` pour timeouts, polling et backoff.
3. **Capturer** pour chaque cas : valeur de retour exacte, exception (type + message), **séquence ordonnée** des
   commandes/appels émis, transitions de `TaskStatus`, entrées de log de pipeline (`step`, `level`).
4. **Couvrir au minimum** : chemin nominal, chaque branche d'erreur, entrée limite (vide, très longue, caractères
   spéciaux shell `;|&$()\`'"`), timeout, échec partiel (backup OK / update KO / rollback KO).
5. **Vérifier la sensibilité** : introduire temporairement une mutation évidente dans le code (inverser une condition)
   et constater que le test échoue, puis annuler la mutation. Mentionner ce contrôle dans la PR.
6. **Exécuter** et rapporter la sortie réelle :

```bash
cd backend && npx prisma generate && npm run typecheck && npm test
```

7. **Commit séparé** `test(<scope>): characterize <module> current behavior` **avant** tout commit de refactor.

## Gabarit

```ts
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

test('Caractérisation — <Module>.<méthode>', async (t) => {
  await t.test('chemin nominal : séquence de commandes inchangée', async () => {
    const executed: string[] = [];
    const fakeClient = {
      executeCommand: async (cmd: string) => {
        executed.push(cmd);
        return { stdout: '', stderr: '', code: 0 };
      },
    };
    // ... instancier le module avec fakeClient, appeler la méthode
    assert.deepEqual(executed, [/* séquence observée sur le code actuel */]);
  });

  await t.test('échec du backup : aucune commande de mise à jour émise', async () => {
    // ...
  });
});
```

## Règles

- Ne jamais modifier un test de caractérisation pendant le refactor qu'il protège ; s'il doit changer, c'est un
  changement de comportement → PR séparée et explicite.
- Pas de snapshot opaque géant : des assertions ciblées et lisibles.
- Aucune donnée réelle (IP, hostnames, tokens) dans les fixtures : utiliser `192.0.2.0/24` (RFC 5737) et
  `MOCK_TEST_KEY_DO_NOT_USE_IN_PROD`.
