---
english: 7d129f7b0df8
---

# Nouveautés

Ce que pgcast ajoute à Zapatos 6.6.1, une ligne par ajout : la version qui l’a apporté, et un lien vers l’entrée ou le guide qui l’explique. Ce que la 8.0 gagne sur la 7.x est [mesuré vers la fin](#over-7), et ce qui a changé dans le comportement de Zapatos lui-même est [à la fin](#what-changed).
{.lede}

## Requêtes et raccourcis {#queries-and-shortcuts}

| Ajout | À partir de |
|---|---|
| [`withCTEs()`](/fr/sql-template#withCTEs) : des CTE avant un raccourci, dont le type du résultat est conservé | 6.11.0 |
| [`selectRows()`](/fr/select#selectRows) : la requête de `select()` comme fragment, une ligne par résultat, pour un [curseur](/fr/cursors) | 6.12.0 |
| [`selectExactlyOneChecksForSecondRow`](/fr/runtime-config#Config.selectExactlyOneChecksForSecondRow) : `selectExactlyOne()` lève une erreur sur une deuxième ligne, en opt-in pendant toute la 7.x, retirée en 8.0.0 | 6.7.0 |
| [`topLevelSelectAsRows`](/fr/runtime-config#Config.topLevelSelectAsRows) : `select()` exécuté seul envoie une ligne par résultat, le même tableau, en opt-in pendant toute la 7.x, toujours à partir de la 8.0.0 | 7.3.0 |
| [`shortcutsUseJson`](/fr/runtime-config#Config.shortcutsUseJson) : `select()` et ses semblables, et le `RETURNING` des écritures, construisent leur JSON avec les fonctions `json`, les mêmes valeurs, en opt-in pendant toute la 7.x, toujours à partir de la 8.0.0 | 7.3.0 |
| [`ReturningTypeForTable`](/fr/insert#ReturningTypeForTable) et [`UpsertReturnableForTable`](/fr/insert#UpsertReturnableForTable), exportés : la ligne que renvoie une écriture, pour typer un faux résultat | 6.7.0 |
| [`UpsertOptions`](/fr/insert#UpsertOptions) et [`OrderSpecForTable`](/fr/select#OrderSpecForTable), exportés, pour que les déclarations d’un paquet puissent les nommer | 6.9.0 |

## Conditions {#conditions}

| Ajout | À partir de |
|---|---|
| [`eqAny()`](/fr/conditions#conditions.eqAny) : égal à un élément d’un tableau, le tableau entier en un seul paramètre | 6.9.0 |
| [`likeAny()`](/fr/conditions#conditions.likeAny) et [`ilikeAny()`](/fr/conditions#conditions.ilikeAny) : correspond à l’un de plusieurs motifs, tous en un seul paramètre | 6.12.0 |
| [`jsonbContains()`](/fr/conditions#conditions.jsonbContains) et [`jsonbPathExists()`](/fr/conditions#conditions.jsonbPathExists), sur une colonne `jsonb` | 6.9.0 |
| [`exists()`](/fr/conditions#conditions.exists) et [`isInSelect()`](/fr/conditions#conditions.isInSelect) : une sous-requête sur une table, son filtre typé par cette table | 6.9.0 |
| [`websearchToTsquery()`](/fr/conditions#conditions.websearchToTsquery) : la recherche plein texte sur une colonne `tsvector` | 6.9.0 |

## Transactions {#transactions}

| Ajout | À partir de |
|---|---|
| [`savepoint()`](/fr/transaction#savepoint) : une unité de travail qui peut échouer seule ([Savepoints](/fr/savepoints)) | 6.12.0 |
| [`advisoryXactLock()`](/fr/transaction#advisoryXactLock) : un travail exécuté à tour de rôle, d’une connexion à l’autre ([Retries](/fr/retries)) | 6.12.0 |
| [`setLocal()`](/fr/transaction#setLocal) : des réglages pour le reste de la transaction, que lit une politique ([Sécurité niveau ligne](/fr/row-security)) | 6.12.0 |
| [`cursor()`](/fr/transaction#cursor) : un grand résultat lu par batches ([Curseurs](/fr/cursors)) | 6.12.0 |
| [`transactionEventListener`](/fr/runtime-config#Config.transactionEventListener) : chaque rollback, retry et abandon de `transaction()` sous forme de [`TransactionEvent`](/fr/runtime-config#TransactionEvent), ses champs prêts pour un log ou une métrique | 6.12.0 |

## Générateur {#generator}

| Ajout | À partir de |
|---|---|
| [`--check`](/fr/generator#check), et [`check()`](/fr/generator#export-check) depuis le code : quitte avec le code 1 quand les fichiers générés ne correspondent plus à la base, et n’écrit rien | 6.8.0 |
| [`--help`](/fr/generator#cli) : l’usage, les fichiers de config et les flags | 6.12.0 |
| [`constraintNames`](/fr/generator#generate.constraintNames) : les noms des contraintes de chaque relation dans un type `Constraint`, pour vérifier la contrainte d’une erreur | 7.1.0 |
| [`domainsTypedAsUnions`](/fr/generator#generate.domainsTypedAsUnions) : un domaine sur `text` dont le `CHECK` liste les valeurs, typé comme leur union, en opt-in jusqu’à la 7.x, toujours à partir de la 8.0.0 | 6.10.0 |
| [`moduleNames`](/fr/generator#generate.moduleNames) et `pgcastconfig.json` : des imports depuis `pgcast/db`, et aucun fichier au nom de Zapatos | 6.7.0 |
| [`SchemaRules`](/fr/generator#SchemaRules) et [`ColumnOptions`](/fr/generator#ColumnOptions), exportés depuis `zapatos/generate`, pour que les déclarations d’un paquet puissent les nommer | 6.9.0 |
| [`valuesTypedAsAliases`](/fr/generator#generate.valuesTypedAsAliases) : le type de la valeur de chaque colonne dans `Whereable`, `Insertable` et `Updatable` nommé par un alias de `zapatos/db`, les mêmes types dans un fichier plus petit, en opt-in jusqu’à la 7.x, toujours à partir de la 8.0.0 | 7.2.0 |

## Drivers et adaptateurs {#drivers-and-adapters}

| Ajout | À partir de |
|---|---|
| [`QueryableLike`](/fr/sql-template#QueryableLike) et [`PoolLike`](/fr/transaction#PoolLike) : `run()` et `transaction()` sur [votre propre driver](/fr/drivers#a-driver-of-your-own), ou sur [un fake pour les tests](/fr/drivers#a-fake-for-tests) | 6.12.0 |
| [`@pgcast/adapter-postgres-js`](/fr/drivers#postgres-js) : pgcast sur postgres.js 3.4 ou 4.x | 0.1.0 |
| [`@pgcast/adapter-pglite`](/fr/drivers#pglite) : pgcast sur PGlite 0.5.x, dans Node ou dans une page | 0.1.0 |

Chaque adaptateur est un paquet à part, avec ses propres versions, et demande pgcast 6.12.0 ou une version ultérieure.

## SQL typé {#typed-sql}

| Ajout | À partir de |
|---|---|
| [`pgcast-typegen`](/fr/typed-sql) : le type de ligne d’une requête `sql` nommée, tel que Postgres le décrit | 0.1.0 |
| [`pgcast-typegen --check`](/fr/typed-sql#check-in-ci) : les types de ligne commités comparés à vos requêtes, hors ligne ou sur une base | 0.1.0 |
| [`NotNull`](/fr/typed-sql#narrow-a-column) : retire `null` des colonnes que vous nommez | 0.1.0 |
| [`pgcast-typegen --watch`](/fr/typed-sql#what-stays-manual) : les types de ligne régénérés à chaque modification d’un fichier source | 0.2.0 |

L’outil est `@pgcast/typegen`, un paquet à part, avec ses propres versions, qui demande pgcast 7.1.0 ou une 7.x ultérieure.

## Outillage {#tooling}

| Ajout | À partir de |
|---|---|
| [Playground](/fr/playground) : une requête sur le schéma de la doc, son SQL et son type pendant la frappe, exécutée sur Postgres dans la page, partagée par son URL | 6.7.0 |
| [Assistants IA](/fr/ai-assistant) : la doc en `llms.txt`, chaque page à copier, et un fichier de règles pour votre projet | 6.7.0 |
| Des versions publiées depuis la CI, chacune avec une attestation de provenance npm qui la relie à son commit | 6.8.0 |
| [Un signalement privé](/fr/security#report-a-flaw) d’une faille, et une politique de sécurité | 6.7.0 |

## La 8.0 face à la 7.x {#over-7}

Ce que la 8.0.0 gagne sur la 7.3.0 avec ses valeurs par défaut, les deux mesurées sur une même machine, dans une même session, sur une base locale : les temps varient selon la machine, les rapports se sont maintenus sur deux exécutions.

### Vitesse {#over-7-speed}

<div class="stack">

| Gain | 7.x (ses valeurs par défaut) | 8.0 | Mesuré par |
|---|---|---|---|
| Un `select()` de 1000 studios, chacun avec un `lateral` de ses 20 films ([fonctions `json`](/fr/switching#from-8-0-shortcutsUseJson), [lignes au premier niveau](/fr/switching#from-8-0-topLevelSelectAsRows)) | 84 ms | 21 ms, environ 4× plus rapide | [`bench:runtime`](https://github.com/AlexandreDemartin/pgcast/blob/master/scripts/bench-runtime.mjs), `lateral` |
| 10 000 petites lignes, avec `columns` ([fonctions `json`](/fr/switching#from-8-0-shortcutsUseJson), [lignes au premier niveau](/fr/switching#from-8-0-topLevelSelectAsRows)) | 22 ms | 11 ms, de 1,5 à 2× plus rapide | `bench:runtime`, `columns` |
| 10 000 lignes de 4,6 Ko ([fonctions `json`](/fr/switching#from-8-0-shortcutsUseJson), [lignes au premier niveau](/fr/switching#from-8-0-topLevelSelectAsRows)) | 861 ms | 264 ms, environ 3× plus rapide | `bench:runtime`, `jsonb4k` |
| 2000 lignes de 115 Ko ([fonctions `json`](/fr/switching#from-8-0-shortcutsUseJson), [lignes au premier niveau](/fr/switching#from-8-0-topLevelSelectAsRows)) | échoue au-delà des 256 Mo de `jsonb_agg` (54000) | ses lignes, en 1,3 s | `bench:runtime`, `jsonb115k` |

</div>

### Types {#over-7-types}

<div class="stack">

| Gain | 7.x (ses valeurs par défaut) | 8.0 | Vérifié par |
|---|---|---|---|
| [Les types de valeurs nommés par un alias](/fr/switching#from-8-0-valuesTypedAsAliases) : un `schema.d.ts` plus petit | 178 Ko pour la fixture des tests, 6,2 Mo pour 280 tables | 138 Ko et 4,6 Mo, un quart de moins | les fichiers générés ; [`bench:types:large`](https://github.com/AlexandreDemartin/pgcast/blob/master/scripts/bench-types-large.mjs) |
| De même : la mémoire de `tsc` sur ces 280 tables | de 237 à 283 Mo | de 173 à 215 Mo, environ un quart de moins, dans le même temps de vérification | `bench:types:large` |
| De même : le survol de `release_year` dans `s.films.Whereable` par un éditeur | `number \| db.Parameter<number> \| …`, cinq types écrits en entier | `db.WhereableValue<number>` ([Types de valeurs](/fr/value-types#WhereableValue)) | `tsc` sur le schéma de la doc |
| [Les valeurs d’un domaine typées comme leur union](/fr/switching#from-8-0-domainsTypedAsUnions) : `certificate`, `CHECK (VALUE IN ('U', 'PG', '12', '15', '18'))` | `insert()` accepte `certificate: '12A'` | le refuse (TS2769), accepte `'PG'` | `tsc` sur l’[exemple du générateur](/fr/generator#generate.domainsTypedAsUnions) |

</div>

## Ce qui a changé {#what-changed}

- **Sécurité** : des failles que Zapatos 6.6.1 partage, corrigées à partir de la 6.6.2 ([Sécurité](/fr/security#what-changed-from-zapatos-6-6-1), [corrections par version](/fr/security#fixes-by-release)).
- **Corrections** : un appel que Postgres refusait lève d’abord une erreur utile, et un résultat qui contredisait le nom, le type ou la doc de sa fonction y correspond désormais (§ Fixed de chaque version dans le [changelog](/fr/changelog)).
- **Valeurs par défaut** : treize opt-ins de la 6.x sont les valeurs par défaut à partir de la 7.0 ([Venir de Zapatos](/fr/switching#from-7-0), [Versions](/fr/versions)).
- **Un comportement par option** : à partir de la 8.0.0, chaque option qui choisissait entre deux comportements de pgcast est retirée, et seul le meilleur reste ; une clé retirée est refusée, sauf si sa valeur est celle que la 8.0 applique toujours, `null` ou `undefined` ([migration vers la 8.0](/fr/switching#from-8-0), [Versions](/fr/versions#one-behaviour-per-option)).
