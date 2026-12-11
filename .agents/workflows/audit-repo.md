---
description: Audit multi-angles en lecture seule de FleetUpdate-Hub, produisant AUDIT_REPORT.md classé P0 à P3.
---

# /audit-repo — Audit multi-angles (lecture seule)

**Mode strictement lecture seule.** Seul fichier autorisé en écriture : `AUDIT_REPORT.md` à la racine (non committé
sans accord). Aucune correction, aucune migration, aucun appel à une cible réelle. Ne jamais recopier un secret :
citer `fichier:ligne` et masquer.

## Étape 0 — Pré-conditions

1. Relire `AGENTS.md`, `.agents/rules/00-critical-prod-safety.md`, `.agents/rules/01-project-standards.md`.
2. Capturer l'état :

```bash
git rev-parse --abbrev-ref HEAD && git rev-parse --short HEAD && git status --porcelain
```

Si l'arbre de travail est sale, le signaler en tête de rapport.

## Étape 1 — Ligne de base exécutée (preuves réelles)

```bash
cd backend && npm ci && npx prisma generate && npx prisma validate && npm run typecheck && npm test && npm run build
cd ../frontend && npm ci && npm run typecheck && npm run build
cd ../backend && npm audit --audit-level=high ; cd ../frontend && npm audit --audit-level=high
cd .. && (command -v gitleaks >/dev/null && gitleaks detect --config .gitleaks.toml --no-banner || echo "gitleaks absent: NON VÉRIFIÉ")
```

Consigner pour chaque commande : code de sortie + lignes de résumé. Une commande en échec n'arrête pas l'audit :
c'est un constat.

## Étape 2 — Angles d'analyse

Chaque angle produit ses constats indépendamment (peut être délégué à des sous-agents en lecture seule, un par angle).

| # | Angle | Skill / référence | Périmètre principal |
| --- | --- | --- | --- |
| A | Sécurité applicative (OWASP) | `security-owasp-audit`, `fleetupdate-security-auditor` | vault, auth/JWT/2FA, RBAC, webhooks, injection SSH, SSRF |
| B | Résilience / SRE | `sre-resilience-check`, `fleetupdate-pipeline-reliability` | timeouts, arrêt gracieux, pipeline, HA WebSocket, scheduler |
| C | Données & migrations | `zero-downtime-migration` | `schema.prisma`, `migrations/`, `docker-entrypoint.sh` (migrate auto + repli `db push`) |
| D | Contrat adaptateurs | `fleetupdate-adapter-builder` | `adapters/**` vs `BaseServiceAdapter`, backup/rollback réels, idempotence |
| E | Qualité TypeScript | `fullstack-typescript-quality` | `any`, `console.*`, Zod `.strict()`, couches, code mort |
| F | Tests | `fleetupdate-tdd-tester`, `characterization-testing` | couverture des zones critiques, tests tautologiques, absence de tests frontend |
| G | Supply chain & CI/CD | `github-readiness-sanitizer` | workflows (permissions, actions non épinglées, `npm audit || true`), Dockerfiles, Dependabot, protection de `main` |
| H | Frontend | — | stockage du JWT, XSS (`dangerouslySetInnerHTML`), gestion d'erreurs axios, i18n en/fr cohérentes |

Commandes de collecte utiles (non exhaustives) :

```bash
rg -n ":\s*any\b|as any|<any>" backend/src frontend/src --glob '!**/tests/**' | wc -l
rg -n "console\.(log|error|warn)" backend/src --glob '!**/tests/**' | wc -l
rg -n "\.strict\(\)" backend/src/middlewares/validation.middleware.ts | wc -l
rg -n "SIGTERM|SIGINT|\$disconnect|unhandledRejection" backend/src
rg -n "dangerouslySetInnerHTML|localStorage|sessionStorage" frontend/src
rg -n "uses: " .github/workflows
gh api repos/Rivolte-HL/fleetupdate-hub/branches/main/protection   # lecture seule
```

## Étape 3 — Classification

| Niveau | Définition | Délai cible |
| --- | --- | --- |
| **P0** | Compromission du vault/secrets, RCE ou action non autorisée sur une cible, mise à jour sans backup, rollback inopérant, perte de données | Immédiat — bloque toute autre PR |
| **P1** | Exploitable avec prérequis, panne probable en production (I/O sans timeout dans le pipeline, fuite de secret en log, migration risquée) | Sprint courant |
| **P2** | Défense en profondeur, observabilité, dette à risque modéré | Planifié |
| **P3** | Hygiène, style, documentation | Opportuniste |

Chaque constat : identifiant (`SEC-`, `SRE-`, `DB-`, `ADP-`, `TS-`, `TST-`, `CI-`, `FE-`), preuve `fichier:ligne`,
impact, recommandation sous forme de micro-PR, test attendu, confiance (Élevée/Moyenne/Faible). Pas de preuve → « hypothèse à vérifier ».

## Étape 4 — Rédaction de `AUDIT_REPORT.md`

```markdown
# AUDIT_REPORT — FleetUpdate-Hub
- Commit audité : <sha> (<branche>) — Date : <ISO-8601> — Mode : lecture seule
## 1. Synthèse exécutive (5 lignes max, nombre de constats par niveau)
## 2. Ligne de base exécutée (tableau commande | code de sortie | résumé)
## 3. Constats P0
## 4. Constats P1
## 5. Constats P2
## 6. Constats P3
## 7. Plan de remédiation proposé (micro-PR ordonnées, dépendances, workflow à utiliser : /safe-refactor ou /harden-service)
## 8. Limites de l'audit (NON VÉRIFIÉ, angles non couverts, hypothèses)
```

## Étape 5 — Auto-revue adversariale avant livraison

- Chaque P0/P1 a-t-il une preuve citée et relue dans le fichier source ?
- Un constat a-t-il été gonflé ou minimisé ? Un faux positif évident (code de test, `.env.example`) ?
- Aucun secret, IP réelle ou e-mail n'apparaît dans le rapport ?
- `git status` ne montre **que** `AUDIT_REPORT.md` comme changement.

Puis **s'arrêter** et présenter la synthèse ; aucune remédiation sans feu vert explicite.
