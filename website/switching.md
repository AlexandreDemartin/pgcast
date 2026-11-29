---
description: "Move from Zapatos 6.6.1 to pgcast 6.x, then migrate to 7.0 and to 8.0, and check the new defaults, removed options, types and install requirements."
---

# Switch from Zapatos

Already on pgcast 7.x? Follow the [8.0 migration](#from-8-0). On 6.x, start with the [7.0 migration](#from-7-0). From Zapatos 6.6.1, follow steps 1–6 on pgcast 6.x first. That release line emits the warnings that help you prepare for 7.0. For a new project, start at [Install](/install). What pgcast adds, one line each: [What's new](/whats-new).
{.lede}

<AtAGlance>

- One line of `package.json` swaps the package; imports, config and generated files stay as they are.
- A few calls give other rows, or throw: [step 4](#find-the-calls-whose-result-changes) lists them, with what to do.
- A clean warning trace in 6.x still leaves the [7.0 type and install checks](#from-7-0).

</AtAGlance>

## What stays the same

- The module names: `zapatos/db`, `zapatos/schema`, `zapatos/custom` and `zapatos/generate`. No import changes ([decision 002](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/002-module-names.md)).
- The generator: `zapatosconfig.json` and its options, and `npx zapatos`, now also `npx pgcast` ([The CLI](/generator#cli)).
- Your placeholders in `zapatos/custom/`: written once, never overwritten.
- A `Config` written for Zapatos 6.6.1: the keys pgcast adds are optional ([`Config`](/runtime-config#Config)).
- The schema's version canary, so a schema that Zapatos 6.6.1 generated compiles as it is ([`SchemaVersionCanary`](/generated-files#SchemaVersionCanary)).

## 1. Swap the package {#swap-the-package}

For the Zapatos 6.6.1 → pgcast 6.x route, install the 6.x alias so existing imports still resolve.

::: code-group

```sh [npm]
npm install zapatos@npm:@pgcast/pgcast@^6
```

```sh [pnpm]
pnpm add zapatos@npm:@pgcast/pgcast@^6
```

```sh [yarn]
yarn add zapatos@npm:@pgcast/pgcast@^6
```

```sh [bun]
bun add zapatos@npm:@pgcast/pgcast@^6
```

:::

- `package.json` now reads `"zapatos": "npm:@pgcast/pgcast@^…"`, and `node_modules/zapatos` holds pgcast.
- Keep `pg` in your dependencies. From 7.0, if you check types, also declare `typescript` and `@types/pg` in your `devDependencies`. [Install](/install#requirements).
- Not as plain `@pgcast/pgcast`: your `zapatos/*` imports would no longer resolve ([Install](/install#add-the-package), § Why the alias).

## 2. Regenerate the schema {#regenerate-the-schema}

```sh
npx zapatos
```

In pgcast 6.x, `git diff` on your regenerated `zapatos/` folder can show differences from Zapatos 6.6.1, for example when

- a column comment runs over several lines: each line now starts with ` * `;
- a table has a plain index named like another schema's unique index: its `UniqueIndex` no longer borrows that name;
- a table has an `Insertable`: each of its columns takes `db.SQLFragment<any>`, a `sql` fragment whose result is typed, where 6.6.1 wrote `db.SQLFragment`.

## 3. Compile {#compile}

```sh
npx tsc
```

pgcast's types refuse a few calls that Zapatos 6.6.1's took. The one you may meet: `db.raw()`, `db.cols()` or `db.vals()` as the value of a filter or a condition.

Zapatos 6.6.1 took it as a `Parameter`, and sent it as JSON, `{"value":"initcap('the salt orchard')"}`, so it matched no film. pgcast refuses it (2322, with `strict` on or off):

```ts twoslash
// @errors: 2322
import * as db from 'zapatos/db';
import type pg from 'pg';
declare const pool: pg.Pool;
// ---cut---
const films = await db.select('films', {
  title: db.raw("initcap('the salt orchard')"),
}).run(pool);
```

To compare with SQL, give a `sql` fragment as the value, `db.self` for the column and the value as a [`db.param()`](/sql-template#param):

<CastPanel example="switching_raw">

<<< ./examples/switching_raw.ts{ts twoslash}

</CastPanel>

- To compare with a plain value, give the value itself, or `db.param(x)`.
- In a fragment, a plain string is a name, not a value: `${'the salt orchard'}` would be the column `"the salt orchard"`<!-- probe: db.sql`${'the salt orchard'}` --> ([Identifiers](/sql-template#identifiers)).
- [`DangerousRawString`](/sql-template#DangerousRawString), [`ColumnNames`](/sql-template#ColumnNames) and [`ColumnValues`](/sql-template#ColumnValues) no longer match a plain `{ value }`, nor each other: `const r: db.DangerousRawString = { value: 'x' }` fails (2741). Make them with `db.raw()`, `db.cols()` and `db.vals()`.
- As an inserted or updated value of `insert()`, `update()` or `upsert()` (not in `updateValues`), the type refuses them too, and they throw before any query ([`insert()`](/insert#insert)).
- In [`upsert()`](/insert#upsert-options) `updateValues`, `db.cols()` or `db.vals()` of a string or another primitive, `{ title: db.cols('title') }`: the type refuses it (2769). It throws while compiling, and under Zapatos 6.6.1 Postgres refused it (42703, 42601), except `vals()` of one character. Give the value itself, sent as a parameter, or a `sql` fragment.
- In `updateValues` too, `db.cols()` or `db.vals()` of a `Date` or a `Buffer`, `{ booked_at: db.vals(new Date()) }`, and with [`intervalsTypedAsObjects`](/generator#generate.intervalsTypedAsObjects) of a [`PostgresInterval`](/value-types#PostgresInterval): the type refuses it (2769). A `Date` with no own enumerable key and a `Buffer` also throw while compiling, here and in every [`cols()`](/sql-template#cols) or [`vals()`](/sql-template#vals); a `Date` given own fields and an interval compile as before. Under Zapatos 6.6.1 Postgres refused it (42601, 42703), except `vals()` of a one-byte `Buffer`, which stored the number of its byte, `97` for `Buffer.from('a')`; of a `Date` with one own field, which stored that field; and of an interval as `pg` parses it, with one part, which stored its number as seconds, `{ hours: 2 }` as 2 seconds. Give the value itself, sent as a parameter.
- A selected range may now be `'empty'`, as Postgres writes an empty range ([`RangeString`](/value-types#RangeString)), so it no longer assigns to a type that starts with a bracket, `` `[${string}` | `(${string}` `` (2322). Check for it first, `if (range !== 'empty')`; in a type, write `Exclude<db.DateRangeString, 'empty'>`.
- From 6.11.0, once the schema is regenerated, a table with a column named like a member of `String`, of a type that member fits (`search` typed `any`, as a `tsvector` is, or a `length` number), no longer takes any string as a name in its `SQL` type (2345): `` db.sql<s.films.SQL>`${'titel'}` ``. Zapatos 6.6.1 took the string as a name, `"titel"`, which Postgres refuses when no column has it (42703). For a name known only at run time, check it, then type it as the table's `Column`.
- From 6.11.0, on such a table, a shortcut's `where`, `select()`'s `having`, `exists()` and `isInSelect()`, and the rows of `insert()`, `upsert()` and `update()`, no longer take a string, a `String` or an array, whatever the schema (2345, 2769): `db.select('films', 'titel')`. Zapatos 6.6.1 ran the string as a column, `WHERE "titel"` (42703 when no column has that name; when it named a boolean column, the query filtered by that column), and sent a string row as its characters, `("0", "1", …)` (42703). Write a Whereable, `{ subtitled: true }`, or a fragment, `` db.sql<s.screenings.SQL>`${'subtitled'}` `` ([#674](https://github.com/AlexandreDemartin/pgcast/issues/674)). On a table whose columns are all optional, one named `length`, `[]`, an array of rows held in a variable, a `readonly` one and an array `as const`, held in a variable or written in the call, given to `insert()` or `upsert()`, are now typed as an array, as they run, not as one row ([#683](https://github.com/AlexandreDemartin/pgcast/issues/683)).


## 4. Find the calls whose result changes {#find-the-calls-whose-result-changes}

pgcast fixes, with no option to turn on, what no code could rely on in Zapatos 6.6.1: a call that Postgres or the type refused, that did the opposite of its name, or that let a string splice SQL. A few such calls did run, and now give other rows, or throw.

Look through your code for the first column of each table below. Each change in What to do gives the same result under Zapatos 6.6.1, so you can make it before you switch; only the `jsonb` one finds its rows under pgcast alone.

### Conditions

<div class="stack">

| Your code | Zapatos 6.6.1 | pgcast | What to do |
|---|---|---|---|
| [`not()`](/conditions#conditions.not) of a fragment with a bare `OR` or `AND`: on `release_year`, `` not(db.sql`${db.self} = 1974 OR ${db.self} = 1991`) `` | `(NOT a) OR b`, so the 1991 film too | `(NOT (a OR b))`<!-- probe: db.conditions.not(db.sql`a OR b`) --> | for the old rows, `` db.sql`(NOT ${db.self} = 1974) OR ${db.self} = 1991` `` |
| [`and()`](/conditions#conditions.and) of a fragment with a bare `OR` and another operand: `` and(db.sql`${'id'} = 1000 OR ${'id'} = 1001`, { studio_id: 1001 }) `` | `a OR (b AND c)`, so film 1000 too | `((a OR b) AND (c))`<!-- probe: db.conditions.and(db.sql`a OR b`, db.sql`c`) --> | for the old rows, one fragment: <code v-pre>db.sql&#96;${'id'} = 1000 OR (${'id'} = 1001 AND ${{ studio_id: 1001 }})&#96;</code> |
| [`and()`](/conditions#conditions.and) of fragments that split one expression: `` and(db.sql`${'release_year'} BETWEEN 1970`, db.sql`2000`) `` | `(a BETWEEN 1970 AND 2000)`, films 1000 and 1001 | `((a BETWEEN 1970) AND (2000))`<!-- probe: db.conditions.and(db.sql`a BETWEEN 1970`, db.sql`2000`) -->, which Postgres refuses (42601) | one condition: `{ release_year: db.conditions.between(1970, 2000) }` |
| `groupBy` given an `and()` or `or()` with no argument: `count('films', db.all, { groupBy: db.conditions.and() })` | `GROUP BY ()`, the empty grouping set: 4 | `GROUP BY TRUE`<!-- probe: db.count('films', db.all, { groupBy: db.conditions.and() }) -->, which Postgres refuses (42601), `GROUP BY FALSE` for `or()` | leave `groupBy` out: 4 |
| [`db.all`](/sql-template#all) as a condition's value, `{ title: db.all }`, `isIn([db.all])` / `isNotIn([db.all])` or `arrayContains([db.all])`: `deletes('films', { title: db.conditions.ne(db.all) })`; `db.Default`, `db.self`, `raw()`, `cols()`, `vals()`, `param()`, a fragment or `parent()` as an item of [`arrayContains()`](/conditions#conditions.arrayContains), `arrayContainedIn()` or `arrayOverlaps()`: `update('films', { title: 'Gone' }, { genres: db.conditions.not(db.conditions.arrayOverlaps([db.Default])) })` | `'Symbol(all)'`, so every film with a title deleted; the item as its text or JSON in the array, `'{"Symbol(DEFAULT)"}'`, so every film renamed | refused by `tsc` on these columns, accepted on a column typed `any`; throws while compiling | for the same rows, `{ title: db.conditions.isNotNull }`, `{ genres: db.conditions.isNotNull }`; else a value to compare with |

</div>

### `param()` and `parent()`

<div class="stack">

| Your code | Zapatos 6.6.1 | pgcast | What to do |
|---|---|---|---|
| [`db.param()`](/sql-template#param) as a filter value, in [`isIn()`](/conditions#conditions.isIn) and [`isNotIn()`](/conditions#conditions.isNotIn), in a plain object of `upsert()` `updateValues`, or in a [`vals([…])`](/sql-template#vals), hand-written or in a fragment value of `insert()`, `update()` or `upsert()` | sent as JSON, `{"value":…}`: no row, every row with `isNotIn()`, other booleans in `updateValues`, `'{"value":…}'` stored, or 22P02 | the value, with its cast | nothing |
| `{ data: db.param(x, true) }` on a `jsonb` column | no row | 42883, `jsonb = json` | `{ data: db.param(JSON.stringify(x), 'jsonb') }` |
| [`db.parent()`](/sql-template#parent) in `isIn()`, `isNotIn()` or a `vals([…])`: in a `lateral` subquery, or in a fragment value of `insert()`, `update()` or `upsert()` | sent as JSON: no row, every row with `isNotIn()`, `'{"value":…}'` stored, or 22P02 | the parent's column; outside a nested query, a write included, it throws | nothing in a `lateral`; in a write, the value itself |

</div>

### `Default`, `self`, `raw()`, `cols()` and `vals()`

<div class="stack">

| Your code | Zapatos 6.6.1 | pgcast | What to do |
|---|---|---|---|
| [`db.Default`](/sql-template#Default) or [`db.self`](/sql-template#self) as a filter value, a condition's (`ne()`, `add()`), or in a `vals([…])` of a filter or a fragment value: `` insert('films', { …, tagline: db.sql`${db.vals([db.Default])}` }) `` | `'Symbol(DEFAULT)'` or `'Symbol(self)'`, sent or stored | throws while compiling | `db.Default` as the value itself, `{ …, tagline: db.Default }`, in `insert()` or `update()`; in a filter, a value to compare with |
| `db.Default` in a `vals([…])` of a query you write: `` db.sql`INSERT INTO films (…) VALUES (${db.vals([…, db.Default])})` `` | `'Symbol(DEFAULT)'` | `DEFAULT`<!-- probe: db.sql`${db.vals([db.Default])}` --> | nothing |
| [`db.all`](/sql-template#all) or [`db.self`](/sql-template#self) as a value of `insert()`, `update()` or `upsert()`, `updateValues` included, past the type, or in a `vals({…})` of a query you write: `insert('films', { …, tagline: db.all })` on a column typed `any`, `` db.sql`… WHERE tagline IN (${db.vals({ tagline: db.all })})` `` | `'Symbol(all)'` or `'Symbol(self)'` stored; in `IN (…)`, compared with that string, so no row but one that holds it; in `updateValues`, a `TypeError` or "The 'self' column alias has no meaning here" | from 6.11.0, throws while compiling | the value itself |
| `db.all`, `db.self`, `db.raw()`, `db.cols()` or `db.vals()` in a `vals([…])` of a query you write or of `upsert()` `updateValues`: `` updateValues: { tagline: db.sql`${db.vals([db.raw("'Cy'")])}` } `` | `'Symbol(all)'`, `'Symbol(self)'` or `'{"value":"'Cy'"}'`, sent or stored | from 6.11.0, throws while compiling | the value itself; for SQL, outside `vals([…])`: in `updateValues`, `{ tagline: db.raw("'Cy'") }` |
| `db.raw()`, `db.cols()` or `db.vals()` as a filter value, a condition's, or in a `vals([…])` of a fragment value: `` { tagline: db.sql`${db.vals([db.raw("'Cy'")])}` } `` | sent as JSON, `{"value":"'Cy'"}` stored | refused by `tsc` as a filter value, and throws while compiling | in a filter, a `sql` fragment value ([Compile](#compile)); in a written value, `raw()` in the fragment itself: `` db.sql`${db.raw("'Cy'")}` `` |
| `db.parent()`, `db.raw()`, `db.cols()` or `db.vals()` as a value of `insert()`, `update()` or `upsert()` where the type took it: on a column typed `any`, as a `zapatos/custom` placeholder left as generated is (`{ c: db.parent('id') }`), or in a `vals({…})` of a query you write, `` db.sql`INSERT INTO films (…) VALUES (${db.vals({ …, tagline: db.raw("upper('x')") })})` `` | sent as JSON, `'{"value":…}'` stored | throws before any query | in a write, the value itself, or for SQL a `sql` fragment value, `` db.sql`upper(${db.param('x')})` `` |
| [`db.cols()`](/sql-template#cols) or [`db.vals()`](/sql-template#vals) of a built-in with no own enumerable key, or of a `Buffer`, in a query you write: `` db.sql`SELECT ${db.cols(new Date())} FROM films` ``, `` db.sql`UPDATE films SET title = ${db.vals(Buffer.from('a'))}` `` | `SELECT  FROM films`, rows with no column; `'97'` stored; in an `IN` list, the bytes as numbers | throws while compiling | the column names in an array, `db.cols(['title'])`; the value in one, `db.vals([value])`, or `db.param(value)` |
| `db.parent()` with no column in a `vals({…})` of a `lateral` subquery: `` db.sql`SELECT ${db.vals({ name: db.parent() })}` `` | `'{}'` | the parent's column of its key ([`parent()`](/sql-template#parent)) | nothing |

</div>

### `updateValues` and writes with no column

<div class="stack">

| Your code | Zapatos 6.6.1 | pgcast | What to do |
|---|---|---|---|
| A plain value in [`upsert()`](/insert#upsert-options) `updateValues`: a string, `{ tagline: 'films.title' }`, or an object | a column name, `ROW("films"."title")`, or for an object a condition of its keys (`TRUE` with none) | a parameter, the value itself | for the old result, a fragment: `` db.sql`${'films'}.${'title'}` `` |
| [`update()`](/insert#update) with no column: `update('films', {}, …)` | 42601 from Postgres | throws when called: "nothing to update: an Updatable needs at least one column"<!-- message --> | nothing, unless you catch a `DatabaseError` there |
| [`insert()`](/insert#insert) or [`upsert()`](/insert#upsert) of a row with no column, `{}`, on a table whose every column has a default or takes `NULL`, or past the type | 42601 from Postgres | throws when called: "nothing to insert: an Insertable needs at least one column; …"<!-- message --> | nothing, unless you catch a `DatabaseError` there; for a row of defaults, `DEFAULT VALUES` in a `sql` template |
| [`insert()`](/insert#insert) or [`upsert()`](/insert#upsert) of a `Buffer` row, or a built-in row with no own enumerable key, among other rows, past the type: `[film, new Date()]` | a row of defaults, written; a `Buffer`'s bytes as columns `"0"`, `"1"`… (42703) | throws while compiling | a plain object for each row |

</div>

### `truncate()`

<div class="stack">

| Your code | Zapatos 6.6.1 | pgcast | What to do |
|---|---|---|---|
| The result of [`truncate()`](/insert#truncate)`.run()` | `[]` | `undefined`, as its type says | nothing: it held no rows |
| `truncate()` options in an order Postgres refuses, past the type: `truncate('tags', 'CASCADE', 'RESTART IDENTITY')` | 42601 from Postgres: `.run()` rejects with a `DatabaseError` | throws while compiling: `.run()` rejects with a plain `Error`, "Truncate options must be CONTINUE IDENTITY/RESTART IDENTITY, then RESTRICT/CASCADE, one of each at most, not '…'"<!-- message --> | nothing, unless you test for a `DatabaseError` (42601) there: it is now a plain `Error` |

</div>

### Names and keywords

<div class="stack">

| Your code | Zapatos 6.6.1 | pgcast | What to do |
|---|---|---|---|
| A name (a column, a table, a `lateral` key, an `alias`) or a `param()` cast that splices SQL, or holds a comment between its quoted parts: an [`order`](/select#select) of `{ by: 'release_year" DESC, "title', … }` | `ORDER BY "release_year" DESC, "title" ASC` | `ORDER BY "release_year"" DESC, ""title" ASC`<!-- probe: db.select('films', db.all, { order: { by: 'release_year" DESC, "title', direction: 'ASC' } }) -->, one name: 42703 | one name per string: `order: [{ by: 'release_year', direction: 'DESC' }, { by: 'title', direction: 'ASC' }]` |
| A [`lock`](/select#lock), a [`truncate()`](/insert#truncate) option, an isolation level, or an `aggregate` that is not a function name | written into the SQL | throws before any query | a value the type takes; for the `aggregate`, a function name (`sum`, `my_schema.my_agg`) |

</div>

### `null` options

<div class="stack">

| Your code | Zapatos 6.6.1 | pgcast | What to do |
|---|---|---|---|
| A `null` option, past the type (from JavaScript, or with `strict` off): `order: null` or `lock: null` in a read shortcut, the aggregates included, `columns: null` or `extras: null` in [`select()`](/select#select), `returning: null` or `extras: null` in a [write](/insert#insert-options): `select('films', db.all, { order: null })` | a `TypeError` at the call, which a `.catch()` chained on `.run()` misses | from 6.7.0, `.run()` rejects with a plain `Error` before any query: "`` `order: null` has no meaning: for no `ORDER BY`, leave `order` out; to sort, give it `{ by, direction }`, or an array of them. ``<!-- message -->", and the same for each key | leave the key out: `select('films', db.all)` |

</div>

### Own keys

From 6.7.2, pgcast takes the columns of an array of rows and `upsert()`'s update values from own keys only, and from 6.8.0 the shortcuts' options too. So a key that other code adds to `Object.prototype` is no longer a column, an update value or an option: [Fixes by release](/security#fixes-by-release) says what it did. No code should rely on such a key; without one, only these calls change:

<div class="stack">

| Your code | Zapatos 6.6.1 | pgcast | What to do |
|---|---|---|---|
| A column named `constructor`, `valueOf`, `toString` or `hasOwnProperty` in an [`upsert()`](/insert#upsert) row, which `updateValues` doesn't name | throws while compiling, "Alien object while interpolating SQL: …"<!-- message -->, so `.run()` rejects | from 6.7.2, set from `EXCLUDED` on conflict, as any other column | nothing |
| A column named `__proto__`, an own key as `JSON.parse` gives it: in an `upsert()` row, which `updateValues` doesn't name; in an array of rows given to `insert()` or `upsert()` | `upsert()` sets it to `TRUE` on conflict; in an array, the keys of its value are columns too, and a row without it makes Postgres refuse the query (42601) | from 6.7.2, set from `EXCLUDED`; in an array, a column of its own, `DEFAULT` in a row without it | nothing |
| An [`order`](/select#select) or [`lock`](/select#lock) item that is `null` or `undefined`, past the type: `select('films', db.all, { order: [null] })` | a `TypeError` at the call, "Cannot read properties of null" | from 6.8.0, an `Error` at the call, as for an item without `direction` or `for`: "Direction must be ASC/DESC, not 'undefined'"<!-- message --> | nothing, unless you test for a `TypeError` there |

</div>

### SQL that changes, rows that don't

The text and values of `.compile()` change beyond these rows, where the rows returned don't:

<div class="stack">

| Where | Zapatos 6.6.1 | pgcast |
|---|---|---|
| every `not()`: a pair of parentheses more | `(NOT "release_year" = $2)` | `(NOT ("release_year" = $2))`<!-- probe: db.conditions.not(db.conditions.eq(1974)).compile({ text: '', values: [0] }, undefined, 'release_year') --> |
| every operand of `and()`: a pair each | `(a AND b)` | `((a) AND (b))`<!-- probe: db.conditions.and(db.sql`a`, db.sql`b`) --> |
| every `param()` filter value, sent as it is: `{ title: db.param('x', 'text') }` | `$2` with `{"value":"x","cast":"text"}` | `CAST($2 AS "text")`<!-- probe: db.update('films', { tagline: 'x' }, { title: db.param('x', 'text') }) --> with `'x'` |

</div>

- Tests that snapshot SQL fail at [Read the warnings](#read-the-warnings): check the rows first, then update the snapshots.
- Every case of each fix: the [changelog](/changelog), § Fixed and § Security.

## 5. Read the warnings {#read-the-warnings}

On pgcast 6.x, run your tests and your app with deprecation warnings enabled. For example, pgcast 6.7.0 emits this warning the first time Postgres rolls back a commit after the callback caught a query error.

```txt
(node:4242) [PGCAST_DEP003] DeprecationWarning: transaction() resolved, but Postgres answered its COMMIT with ROLLBACK: a query failed and the callback caught the error, so nothing was saved. Set transactionRequiresCommit: true (db.setConfig) to reject instead; it will be the default in pgcast 7.0.
(Use `node --trace-deprecation ...` to show where the warning was created)
```

To find each call:

1. Run with `--trace-deprecation`: Node prints the stack, and the first line below pgcast's own `dist/db/` frames is yours. A test runner's processes get it from `NODE_OPTIONS`:

   ```sh
   NODE_OPTIONS=--trace-deprecation npm test
   ```

2. Fix the call, or turn on its option (table below).
3. Run again. Each code warns once, so the stack shows only its first call: the next call with the same code warns in turn.

<div class="stack">

| Warning | The call | Fix it, or turn on |
|---|---|---|
| `PGCAST_DEP001` | A batch upsert would update a column missing from a row. | Give every row that key or specify `updateColumns`. |
| `PGCAST_DEP002` | A row supplies `undefined`, or an undefined `updateValues` override alone adds the column to the update. | Use `null` to clear the column or omit the key to leave it untouched on update. See the [`updateValues` rule](/insert#undefined-values). |
| `PGCAST_DEP003` | a [`transaction()`](/transaction#transaction) whose callback catches a query's error and returns: Postgres answers the `COMMIT` with `ROLLBACK`, and nothing is saved ([Let the error through](/retries#let-the-error-through)) | let the error out of the callback, or `ROLLBACK TO` a `SAVEPOINT` before going on; or [`transactionRequiresCommit`](/runtime-config#Config.transactionRequiresCommit), and such a transaction rejects |
| `PGCAST_DEP004` in 6.x | a [`sum()`, `avg()`, `min()` or `max()`](/aggregates#typed-by-column) with a null or missing result, or a minimum or maximum whose pg value is not a number | turn on [`aggregatesTypedByColumn`](/runtime-config#Config.aggregatesTypedByColumn), declared in [`ConfigTypes`](/runtime-config#ConfigTypes): `tsc` then shows uses incompatible with the new type, and `?? 0` keeps a `0` |
| `PGCAST_DEP005` | a [`transaction()`](/transaction#transaction) given a client you sent `BEGIN` on: its `COMMIT` or `ROLLBACK` ends your transaction ([Your own `BEGIN`](/transaction#your-own-begin)) | open the outer transaction with `transaction()`, or give that call the pool, for a transaction of its own, committed apart from the outer one, which doesn't see the outer one's uncommitted rows, and hangs (unless `lock_timeout` is set) if it writes or locks a row the outer one has written or locked, or inserts a key the outer one has inserted (two `FOR SHARE` locks don't conflict); or [`transactionRequiresIdleClient`](/runtime-config#Config.transactionRequiresIdleClient), and such a call rejects before sending its `START TRANSACTION` |
| `PGCAST_DEP007` | a [`transaction()`](/transaction#transaction) given the client of a transaction at a level that doesn't satisfy its own, `serializable()` given `readCommitted()`'s: its callback runs at the outer level ([Passing a transaction through](/transaction#passing-a-transaction-through)) | open the outer transaction at a level that satisfies the inner one, or give the inner call the pool, for a transaction of its own, committed apart from the outer one, which doesn't see the outer one's uncommitted rows, and hangs (unless `lock_timeout` is set) if it writes or locks a row the outer one has written or locked, or inserts a key the outer one has inserted (two `FOR SHARE` locks don't conflict); or [`transactionRequiresSatisfyingLevel`](/runtime-config#Config.transactionRequiresSatisfyingLevel), and such a call rejects before its callback |

</div>

## 6. Turn on the opt-ins {#turn-on-the-opt-ins}

On 6.x, once a run shows no warning, or each one comes from a call you've checked, turn the options on, once, before the first query:

```ts
declare module 'zapatos/db' {
  interface ConfigTypes { aggregatesTypedByColumn: true }
}
db.setConfig({
  upsertRequiresSameKeys: true, undefinedMeansMissing: true,
  transactionRequiresCommit: true, transactionRequiresIdleClient: true,
  transactionRequiresSatisfyingLevel: true, aggregatesTypedByColumn: true,
});
```

Run `npx zapatos` on 6.x to see which generator settings would change your schema. Generator migration notes go through `warningListener`.

## Migrate from pgcast 7.x to 8.0 {#from-8-0}

On 6.x, follow the [7.0 migration](#from-7-0) first. Keep your existing package alias when installing 8.x. Choose the command that matches your imports; on the `zapatos` alias, the generator's config then needs `"moduleNames": "zapatos"` ([`moduleNames`](#from-8-0-moduleNames)).

::: code-group

```sh [zapatos/db]
npm install zapatos@npm:@pgcast/pgcast@^8
```

```sh [pgcast/db]
npm install pgcast@npm:@pgcast/pgcast@^8
```

:::

From 8.0.0, each option that chose between two behaviours of pgcast is removed, and the better one stays alone; what the database cannot state, the listeners and the addition [`constraintNames`](/generator#generate.constraintNames) stay ([One behaviour per option](/versions#one-behaviour-per-option)).

Each option below has left `Config`, but for [`moduleNames`](#from-8-0-moduleNames), whose default switches; the entry after them, [`runResultTransform` and `distinct: true`](#from-8-0-runResultTransform), changes a behaviour only `shortcutsUseJson: true` had, but for a `copy()` of a read whose transform you replaced, which every 7.x setting compared as written. Setting it in an object literal no longer compiles (TS2353; TS2345 in a call, TS2322 in a typed variable, before TypeScript 5.3), reading it, as `db.getConfig().shortcutsUseJson`, is TS2339, and a variable holding removed keys alone, given to `setConfig()`, is TS2559. Given anyway, from a variable (for `setConfig()`, one that also holds a kept key), `pgcastconfig.json`, `zapatosconfig.json`, the CLI's JSON argument or JavaScript, a runtime option makes `setConfig()` throw, and a generator option makes `generate()`, `check()` and the CLI reject before any query and write nothing, unless its value is the one 8.0 always behaves as, `null` or `undefined`, which the configuration then drops. A program or config that never set the option sees no change, unless its entry opens with **Every program sees this change**: 8.0 then switches the 7.x default.

### `undefinedMeansMissing` {#from-8-0-undefinedMeansMissing}

8.0 always does what `undefinedMeansMissing: true`, the 7.x default, did: an `undefined` value in `insert()`, `update()` and `upsert()` is a missing key, `DEFAULT` in `insert()` and left out of `update()` and `upsert()` ([An `undefined` value](/insert#undefined-values)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, `setConfig()` throws `undefinedMeansMissing was removed in 8.0, which always does what undefinedMeansMissing: true did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-undefinedMeansMissing`<!-- message -->. Once you delete it, an `undefined` cell is `DEFAULT` in `insert()`, not `NULL`, and `update()` leaves its column as it is; an `update()` left with no column throws "nothing to update…"<!-- message -->.
- **Find the calls**: `grep -rn undefinedMeansMissing`. A value that is `undefined` only at run time can't be grepped: on 7.x, delete the option first and run your tests.
- **Before → after**: where `undefined` meant "clear it", give `null`. `db.update('films', { tagline: form.tagline }, { id: 1002 })`<!-- tsc: const form = { tagline: undefined as string | undefined }; … --> becomes `db.update('films', { tagline: form.tagline ?? null }, { id: 1002 })`<!-- tsc: const form = { tagline: undefined as string | undefined }; … -->.

### `upsertRequiresSameKeys` {#from-8-0-upsertRequiresSameKeys}

8.0 always does what `upsertRequiresSameKeys: true`, the 7.x default, did: a batch upsert whose implicit update includes a column missing from a row throws as it is built, unless the conflict target names that column, `updateValues` gives it a defined value, or `updateColumns` says which columns to set ([Rows with different keys](/insert#upsert-different-keys)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, `setConfig()` throws `upsertRequiresSameKeys was removed in 8.0, which always does what upsertRequiresSameKeys: true did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-upsertRequiresSameKeys`<!-- message -->. Once you delete it, such a batch throws "rows have different keys: pass updateColumns, or give every row the same keys"<!-- message -->, where 7.x with `false` set the missing cell to `DEFAULT` over the stored value.
- **Find the calls**: `grep -rn upsertRequiresSameKeys`. Each batch that differs throws as it is built, so your tests find it.
- **Before → after**: `db.upsert('ratings', [{ film_id: 1002, stars: 5, votes: 3 }, { film_id: 1002, stars: 4 }], ['film_id', 'stars'])`<!-- tsc -->, with `false`, becomes either every row with each key and the value you mean, `db.upsert('ratings', [{ film_id: 1002, stars: 5, votes: 3 }, { film_id: 1002, stars: 4, votes: 1 }], ['film_id', 'stars'])`<!-- tsc -->, or [`updateColumns`](/insert#upsert-options) naming the columns to set, `db.upsert('ratings', [{ film_id: 1002, stars: 5, votes: 3 }, { film_id: 1002, stars: 4 }], ['film_id', 'stars'], { updateColumns: ['votes'] })`<!-- tsc -->. A key `updateColumns` names that a row lacks still sets that row's stored value to `DEFAULT`, with no error, as `false` did: here the second row's `votes` becomes `1`. A column it leaves out keeps its stored value.

### `transactionRequiresCommit` {#from-8-0-transactionRequiresCommit}

8.0 always does what `transactionRequiresCommit: true`, the 7.x default, did: when the callback of [`transaction()`](/transaction#transaction) catches a query's error and returns, Postgres answers the `COMMIT` with `ROLLBACK`, nothing is saved, and the promise rejects without a retry ([Let the error through](/retries#let-the-error-through)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, `setConfig()` throws `transactionRequiresCommit was removed in 8.0, which always does what transactionRequiresCommit: true did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-transactionRequiresCommit`<!-- message -->. Once you delete it, such a transaction rejects with "the transaction was rolled back, not committed: a query in it failed and the callback caught the error, so Postgres answered COMMIT with ROLLBACK; let the error out of the callback, or ROLLBACK TO a SAVEPOINT before going on"<!-- message -->, where 7.x with `false` resolved with the callback's result.
- **Find the calls**: `grep -rn transactionRequiresCommit`, then each `catch` around a query inside a `transaction()` callback. Each one that catches an error rejects, so your tests find it once they reach it.
- **Before → after**: with `false`, the promise resolved, and neither the booking nor the rating was saved:

```ts twoslash
import * as db from 'zapatos/db';
import type pg from 'pg';
declare const pool: pg.Pool;
// ---cut---
await db.serializable(pool, async txnClient => {
  await db.insert('seat_bookings', { screening_id: 1002, seat: 'D4', customer: 'Hollis Brandt' }).run(txnClient);
  try {
    await db.insert('ratings', { film_id: 1002, stars: 5 }).run(txnClient);
  } catch { }
});
```

Run the query that may fail in a [`savepoint()`](/transaction#savepoint), and let out the 40001 and 40P01 that `transaction()` retries. The booking is saved, with or without the rating:

```ts twoslash
import * as db from 'zapatos/db';
import type pg from 'pg';
declare const pool: pg.Pool;
// ---cut---
await db.serializable(pool, async txnClient => {
  await db.insert('seat_bookings', { screening_id: 1002, seat: 'D4', customer: 'Hollis Brandt' }).run(txnClient);
  await db.savepoint(txnClient, spClient => db.insert('ratings', { film_id: 1002, stars: 5 }).run(spClient))
    .catch((err: unknown) => {
      if (db.isDatabaseError(err, 'TransactionRollback_SerializationFailure', 'TransactionRollback_DeadlockDetected')) throw err;
    });
});
```

### `transactionRequiresIdleClient` {#from-8-0-transactionRequiresIdleClient}

8.0 always does what `transactionRequiresIdleClient: true`, the 7.x default, did: given a client you sent `BEGIN` on, [`transaction()`](/transaction#transaction) rejects before sending its `START TRANSACTION`, and your transaction stays open for your `COMMIT` or `ROLLBACK` ([Your own `BEGIN`](/transaction#your-own-begin)). pg reports the block from pg 8.21; on older versions, `transaction()` runs as in Zapatos 6.6.1.

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, `setConfig()` throws `transactionRequiresIdleClient was removed in 8.0, which always does what transactionRequiresIdleClient: true did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-transactionRequiresIdleClient`<!-- message -->. Once you delete it, such a call rejects with "transaction() was given a client inside a transaction block, so its COMMIT or ROLLBACK would end that transaction: COMMIT or ROLLBACK it first, or run the queries on that client without transaction()"<!-- message -->, where 7.x with `false` committed your transaction, or rolled it back.
- **Find the calls**: `grep -rn transactionRequiresIdleClient`, then `` grep -rniE "[\"'\`](begin|start transaction)" ``: each client you send `BEGIN` on, then give to a transaction helper.
- **Before → after**: with `false`, the `COMMIT` of `readCommitted()`, at the session's own level, committed the booking and the rating, and the caller's `ROLLBACK` found no transaction:

```ts twoslash
import * as db from 'zapatos/db';
import type pg from 'pg';
declare const pool: pg.Pool;
// ---cut---
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await db.insert('seat_bookings', { screening_id: 1002, seat: 'D4', customer: 'Hollis Brandt' }).run(client);
  await db.readCommitted(client, txnClient => db.insert('ratings', { film_id: 1002, stars: 5 }).run(txnClient));
  await client.query('ROLLBACK');
} finally {
  client.release();
}
```

Inside your own block, give the work a [`savepoint()`](/transaction#savepoint), which runs at your block's level, and the caller's `ROLLBACK` undoes both rows. Or open the transaction with `db.readCommitted(pool, …)` in place of your `BEGIN`, for its retries:

```ts twoslash
import * as db from 'zapatos/db';
import type pg from 'pg';
declare const pool: pg.Pool;
// ---cut---
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await db.insert('seat_bookings', { screening_id: 1002, seat: 'D4', customer: 'Hollis Brandt' }).run(client);
  await db.savepoint(client, spClient => db.insert('ratings', { film_id: 1002, stars: 5 }).run(spClient));
  await client.query('ROLLBACK');
} finally {
  client.release();
}
```

### `transactionRequiresSatisfyingLevel` {#from-8-0-transactionRequiresSatisfyingLevel}

8.0 always does what `transactionRequiresSatisfyingLevel: true`, the 7.x default, did: a nested call given the client of a transaction at a level that doesn't satisfy its own ([`IsolationSatisfying`](/transaction#IsolationSatisfying)) rejects before its callback, and unless the outer callback catches the error, the outer transaction rolls back ([Passing a transaction through](/transaction#passing-a-transaction-through)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, `setConfig()` throws `transactionRequiresSatisfyingLevel was removed in 8.0, which always does what transactionRequiresSatisfyingLevel: true did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-transactionRequiresSatisfyingLevel`<!-- message -->. Once you delete it, such a call rejects with "transaction() at … was given the client of a transaction at …, so its callback would run at …: open the outer transaction at a level that satisfies … (IsolationSatisfying)"<!-- message -->, each `…` a level of the call, where 7.x with `false` ran its callback at the outer level.
- **Find the calls**: `grep -rn transactionRequiresSatisfyingLevel`, then each transaction helper given a client rather than a pool. TypeScript accepts the client of any level there, so the error, which names both levels, is how your tests find each one.
- **Before → after**: `db.readCommitted(pool, txnClient => db.serializable(txnClient, inner => db.insert('ratings', { film_id: 1002, stars: 5 }).run(inner)))`<!-- tsc --> ran its `insert()` at `READ COMMITTED` with `false`. Open the outer transaction at the level the nested one needs: `db.serializable(pool, txnClient => db.serializable(txnClient, inner => db.insert('ratings', { film_id: 1002, stars: 5 }).run(inner)))`<!-- tsc -->.

### `aggregatesTypedByColumn` {#from-8-0-aggregatesTypedByColumn}

8.0 always does what `aggregatesTypedByColumn: true`, the 7.x default, did: [`sum()`](/aggregates#sum), [`avg()`](/aggregates#avg), [`min()`](/aggregates#min) and [`max()`](/aggregates#max) give `null` when no row matches, and `min()` and `max()` give the column's value as `pg` reads it, where `false` gave `Number()` of it ([Typed by column](/aggregates#typed-by-column)). The SQL and `count()` don't change.

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, `setConfig()` throws `aggregatesTypedByColumn was removed in 8.0, which always does what aggregatesTypedByColumn: true did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-aggregatesTypedByColumn`<!-- message -->. Once you delete it, an empty `sum()` gives `null` where 7.x with `false` gave `0`, a `min()` of a `timestamptz` a `Date` where it gave milliseconds, and a `max()` of a `text` the text where it gave `NaN`.
- **Find the calls**: `grep -rn aggregatesTypedByColumn`. Then `tsc`: whatever a leftover [`ConfigTypes`](#from-8-0-ConfigTypes) holds, the four are typed by column, so a minimum date given to a `number` is TS2322, and, with `false` left there, so is a `SelectOneSignatures` implementation forwarding to `select()` with a mode, which compiled through 7.3.0 ([7.0 table](#runtime-migration)). With `strictNullChecks`, arithmetic on a sum is TS18047 (TS2531 before TypeScript 4.9); without it, `tsc` does not flag it, so find each call with `grep -rnE 'db\.(sum|avg|min|max)\('`.
- **Before → after**: `const total = await db.sum('films', db.all, { columns: ['runtime_minutes'] }).run(pool)`<!-- tsc --> gave `0` on an empty set with `false`. For the same `number`, `const total = (await db.sum('films', db.all, { columns: ['runtime_minutes'] }).run(pool)) ?? 0`<!-- tsc -->.

### `ConfigTypes` {#from-8-0-ConfigTypes}

8.0 removes the `ConfigTypes` interface with `aggregatesTypedByColumn`, the only key it read: the aggregates are typed by column, as an empty `ConfigTypes` typed them in 7.x.

- **What you see**: a `declare module 'zapatos/db' { interface ConfigTypes { … } }` left from 7.x still compiles and changes no type, `aggregatesTypedByColumn: false` included. With the declaration gone, naming `db.ConfigTypes` is TS2694, and importing it, `import type { ConfigTypes } from 'zapatos/db'`, TS2305.
- **Find the calls**: `grep -rn ConfigTypes`.
- **Before → after**: delete the declaration, and the file if it held nothing else. With `false` in it, read [`aggregatesTypedByColumn`](#from-8-0-aggregatesTypedByColumn) first.

### `shortcutsUseJson` {#from-8-0-shortcutsUseJson}

**Every program sees this change.**

8.0 always does what `shortcutsUseJson: true` did: [`select()`](/select#json-functions) and its kin, and the `RETURNING` of [the writes](/insert#json-functions), build their JSON with `to_json`, `json_build_object` and `json_agg`, where the 7.x default, `false`, used their `jsonb` twins. The values are the same, and a `lateral` of 20 films under each of 1000 studios takes a third of the time ([decision 018](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/018-json-output.md)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, `setConfig()` throws `shortcutsUseJson was removed in 8.0, which always does what shortcutsUseJson: true did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-shortcutsUseJson`<!-- message -->. Once you delete it, code written for `false` sees:
  - a row's keys in the order of `columns` (a write's `returning`), else the table's, then `extras`, then the `lateral` keys or `$action`, where `jsonb` put shorter keys first: `Object.keys()` and `JSON.stringify()` of a row show it. A `json` column keeps its keys as stored, and a `float8` `-0` stays `-0`.
  - a nested result, or a write's `result` read from a CTE, is `json`, so what takes only `jsonb` fails or changes on it: a `jsonb` function or operator, such as `@>` or `?`, fails with 42883, or 42725 beside an untyped parameter, a construct that gives its branches one type, such as `COALESCE`, `CASE` or `UNION`, beside a `jsonb` value with 42846, and `||` beside an untyped literal or parameter concatenates text, with no error. Its cast, `::jsonb`, gives 7.x's result back. As `json` has no equality and no ordering, anything that compares or sorts it, such as `=`, `IN`, `DISTINCT`, `UNION`, `GROUP BY` or `ORDER BY`, fails with 42883 too: compare or sort its cast, `::jsonb`, or a field, `->>`, in its place; `->` and `->>` still work. A result cast to `text` or stored in a `text` column keeps `json`'s text: `{"balance" : 20.00}` with `columns` or `returning`, `{"id":1,"balance":20.00}` without, where `jsonb` wrote `{"balance": 20.00}`.
  - a type parser set for `jsonb` (3802) alone no longer applies: set it for `json` (114) too, as [`enableCustomJSONParsingForLargeNumbers()`](/value-types#enableCustomJSONParsingForLargeNumbers) does.
  - beside every column, each `extras` or `lateral` key is a column alias, no longer a parameter. An empty key, one with a NUL, or one over 63 bytes in UTF-8 throws while compiling, so `.run()` rejects before any query: give `columns`, or a write's `returning`, whose keys stay parameters. A bare name in a `sql` fragment of `order.by` or `distinct` that equals such a key is ambiguous, 42702.
  - beside every column, a write's `extras` run in a subquery over its row, which takes some that `RETURNING` refused: `count(*)` gives 1 there, where 7.x failed with 42803.
  - with `columns` or `returning`, the columns, `extras`, `lateral` keys and `$action` share one `json_build_object()`: over 50 keys throw while compiling, where each part had 50 of its own.
  - `select()`'s array may reach a value's 1 GB, where `jsonb_agg` stopped at 256 MB (54000).
  - under `distinct: true`, a `lateral` passed through that is a `copy()` of a read with its `literals` overridden is compared as `jsonb`, as the read is, whatever SQL it writes, where the 7.x default and Zapatos 6.6.1 compared it as written: with `pg`, `copy({ literals: ['SELECT 7::bigint AS result'], expressions: [] })` of a `selectOne()` gives `7`, where they gave `"7"`. To compare it as written, wrap it, typed as `pg` gives a `bigint`: `` lateral: db.sql<db.SQL, string>`${copied}` ``<!-- tsc: (async copied => { const n: string | undefined = await db.selectOne('films', db.all, { distinct: true, … }).run(pool); return n; })(db.selectOne('films', db.all).copy({ literals: ['SELECT 7::bigint AS result'], expressions: [] })) -->.
  - the SQL text: `to_json`, `json_agg`, `json_build_object` and `NULL::json` in place of `to_jsonb`, `jsonb_agg`, `jsonb_build_object` and `NULL::jsonb`. `distinct: true` keeps `SELECT DISTINCT to_jsonb(…)`, as `json` has no equality. Beside every column, `extras` or `lateral` build the row in a subquery, `SELECT to_json("row_films".*) AS result FROM (SELECT "films".*, … ORDER BY "films"."title" ASC) AS "row_films"`, where 7.x added them to `to_jsonb("films".*)` with `||`, and a string `order.by` there is qualified, `ORDER BY "films"."title"`, where 7.x wrote `ORDER BY "title"` ([The JSON it builds](/select#json-functions)); without them, `order` is written as in 7.x.
- **Find the calls**: `grep -rn shortcutsUseJson`; `grep -rnE 'jsonb_\w+\('`, `||`, `@>` and `?`, `COALESCE`, `CASE` and `UNION`, and any comparison or sort, around a nested shortcut or a write in a CTE; `grep -rn 'setTypeParser(3802'`; the `order` and `distinct` fragments beside `extras` or `lateral`; a `groupBy` beside a `lateral`; and the tests that compare SQL text or `JSON.stringify()` of rows, such as `grep -rnE 'ORDER BY \\?"'` over your tests.
- **Before → after**: `` db.sql`SELECT jsonb_array_length((${db.select('films', db.all)}))` ``<!-- tsc -->, which Postgres now refuses (42883), becomes `` db.sql`SELECT jsonb_array_length((${db.select('films', db.all)})::jsonb)` ``<!-- tsc -->. Beside `extras: { title: … }`, `` order: { by: db.sql`${'title'}`, direction: 'ASC' } ``, ambiguous (42702), becomes `` order: { by: db.sql`${'films'}.${'title'}`, direction: 'ASC' } ``<!-- tsc: db.select('films', db.all, { extras: { title: db.sql`upper(${'title'})` }, … }) -->. Beside `lateral: { studio: db.selectExactlyOne('studios', …) }`, `` groupBy: db.sql`${'studio_id'}, "lateral_studio".result` ``<!-- tsc: db.select('films', db.all, { columns: ['studio_id'], extras: { films: db.sql`count(*)::int` }, lateral: { studio: db.selectExactlyOne('studios', { id: db.parent('studio_id') }, { columns: ['name'] }) }, … }) --> fails (42883), and so does a group by `"lateral_studio".result::jsonb` (42803): turn the query around, with a `count()` under each studio, `` db.select('studios', db.all, { columns: ['id', 'name'], lateral: { films: db.count('films', { studio_id: db.parent('id') }) } }) ``<!-- tsc --> ([Joins](/lateral#filter-sort-and-group-by-a-lateral)).

### `topLevelSelectAsRows` {#from-8-0-topLevelSelectAsRows}

**Every program sees this change.**

8.0 always does what `topLevelSelectAsRows: true` did: a [`select()`](/select#select) run or compiled on its own, or as the main query of [`withCTEs()`](/sql-template#withCTEs), sends [`selectRows()`](/select#selectRows)'s query, one row per result, where the 7.x default, `false`, sent the whole array in one value (`jsonb_agg` by default, `json_agg` with `shortcutsUseJson: true`); a single `lateral` passed through is converted above it, `SELECT to_json(result) …`, so a `count()` stays a number. `.run()` gives the same array, `[]` when none match, and no single value holds it, so its 1 GB [limit](/performance#limits) goes, and a large read takes about a third less time: 10,000 rows of 4.6 KB, 242 ms in place of 340 ([decision 018](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/018-json-output.md)). Nested in a `lateral`, `extras`, a `sql` template or a CTE, copied with [`.copy()`](/sql-template#copy), and in [`cursor()`](/transaction#cursor), `select()` keeps its aggregate.

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, `setConfig()` throws `topLevelSelectAsRows was removed in 8.0, which always does what topLevelSelectAsRows: true did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-topLevelSelectAsRows`<!-- message -->. After removing the key, check code that reads the SQL or handles driver rows.
  - `.compile()` gives the rows query, `SELECT to_json("films".*) AS result FROM "films" WHERE ("studio_id" = $1)`<!-- probe: db.select('films', { studio_id: 1000 }) -->, in place of the aggregate, for example `SELECT coalesce(json_agg(result), '[]') AS result FROM (…) AS "sq_films"`<!-- probe: db.select('films', { studio_id: 1000 }).copy() -->. Its text, run with a client of your own, gives one row per result: `rows[0].result` is the first result alone, and `rows[0]` is `undefined` when none match, where the aggregate gave one row holding `[]`.
  - that text, put by hand into other SQL as a value, `(…)`, fails with 21000 on more than one row, gives the result alone on one, and `null` on none. Replace `` `SELECT (${q.compile().text}) AS result` `` with `` db.sql`SELECT (${q}) AS result` ``<!-- tsc: (q => …)(db.select('films', db.all)) --> to get the array.
  - rows built with `distinct: true` use `jsonb`. Other rows use `json`, including a single `lateral` passed through as the result. If you call `pg.types.setTypeParser(114, parse)` for `json`, add `pg.types.setTypeParser(3802, parse)` for `jsonb`, as [`enableCustomJSONParsingForLargeNumbers()`](/value-types#enableCustomJSONParsingForLargeNumbers) does.
  - [`queryListener`](/runtime-config#Config.queryListener) gets the rows query in place of the aggregate, with its [`prepared()`](/sql-template#prepared) name if it has one. To identify its prepared copy in a log, read `copy.preparedName` in place of `q.preparedName`.
  - a `runResultTransform` you set on `q` is no longer called by `q.copy()` nor by `cursor(c, q)`, which apply the aggregate's: set it on `const a = q.copy()` and pass `a`.
  - for `p = q.prepared('films')`, `p.copy().run(c)` runs the aggregate under a name of its own, shared by each copy of `p` that keeps its `literals`, `expressions`, `parentTable` and `noop`, so `p.run(c)` and `p.copy().run(c)` on one connection prepare two statements, where 7.3.0 prepared one by default and, with `true`, rejected the copy as a second statement named `films`. To choose that name, use `p.copy({ preparedName: 'films_agg' }).run(c)`.
  - a fake [`Queryable`](/testing#fake-a-result-typed-from-the-schema) in a test that answers the aggregate's one row, `[{ result: films }]`, makes `.run()` give `[films]`, an array holding the array, and `[{ result: [] }]` gives `[[]]`. It answers one row per result, `films.map(result => ({ result }))`, and `[]` for none.
  - a fake that picks its answer by the query's text no longer finds the aggregate's `SELECT coalesce(jsonb_agg(result), '[]')` (`json_agg` with `shortcutsUseJson: true`) at the head of a `select()`. Its text is a [`selectOne()`](/select#selectOne)'s with the same options, `SELECT to_json("films".*) AS result FROM "films"`<!-- probe: db.select('films', { studio_id: 1000 }) -->, without its `LIMIT`<!-- probe: db.selectOne('films', { studio_id: 1000 }) -->, which a `select()` given `limit` has too; beside `extras` or `lateral`, see [`shortcutsUseJson`](#from-8-0-shortcutsUseJson). A fake built for the one call it answers reads no text ([The SQL text is not a stable API](/testing#the-sql-text-is-not-a-stable-api)).
- **Find the calls**. Search for `topLevelSelectAsRows`, `.compile()` in queries you send yourself and tests of SQL, `runResultTransform`, `preparedName` and `setTypeParser(114`. Look for `.copy()` on a prepared select. In test fakes, use `grep -rn 'result: \['`, and `grep -rnE 'jsonb?_agg'` for those that read the text.
- **Before → after**: `(await pool.query(q.compile())).rows[0].result` becomes `(await pool.query(q.compile())).rows.map(r => r.result)`<!-- tsc: async () => { const q = db.select('films', db.all); return …; } -->, or `await q.run(pool)`. In a custom transform, change `qr.rows[0].result.map(titleOf)` to `qr.rows.map(r => titleOf(r.result))`. To keep the old transform, set `a.runResultTransform = oldTransform` on `const a = q.copy()`. Run `a.run(pool)` or pass `a` to `cursor()`. In a fake, `query: async () => ({ rows: [{ result: films }] })` becomes `query: async () => ({ rows: films.map(result => ({ result })) })`.

### `selectExactlyOneChecksForSecondRow` {#from-8-0-selectExactlyOneChecksForSecondRow}

8.0 always does what `selectExactlyOneChecksForSecondRow: false`, the 7.x default, did: [`selectExactlyOne()`](/select#selectExactlyOne) asks for one row, `LIMIT 1`, and gives the first that matches, as in Zapatos 6.6.1, and still rejects with a [`NotExactlyOneError`](/select#NotExactlyOneError) when none comes ([decision 019](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/019-one-behaviour.md)).

- **What you see**: with `true`, or any value but `false`, `null` and `undefined`, `setConfig()` throws `selectExactlyOneChecksForSecondRow was removed in 8.0, which always does what selectExactlyOneChecksForSecondRow: false did; delete it from setConfig(): https://pgcast.dev/switching#from-8-0-selectExactlyOneChecksForSecondRow`<!-- message -->. Once you delete it, a query run on its own that matches two rows gives the first, where 7.x with `true` rejected; its `LIMIT` parameter is `1`, not `2`; and with a [`lock`](/select#lock) it locks that row alone. `getConfig()` no longer has the key.
- **Find the calls**: `grep -rn selectExactlyOneChecksForSecondRow`, and `grep -rn 'more returned'` for code that read the error's message. Then `tsc`: the key in a `setConfig()` literal is TS2353 (TS2345 before TypeScript 5.3), and read from `getConfig()` TS2339.
- **Before → after**: where a second row must still fail, ask for two and count them: `db.selectExactlyOne('films', { title: 'The Long Take' }).run(pool)`<!-- tsc -->, with `true`, becomes `const films = await db.select('films', { title: 'The Long Take' }, { limit: 2 }).run(pool)`<!-- tsc -->, then a throw unless `films.length === 1`.

### `typeEnumsAcrossSchemas` {#from-8-0-typeEnumsAcrossSchemas}

8.0 always does what `typeEnumsAcrossSchemas: true`, the 7.x default, did: an enum of another schema is looked up in its own schema and written out by its labels ([`typeEnumsAcrossSchemas`](/generator#generate.typeEnumsAcrossSchemas)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, the generator throws `typeEnumsAcrossSchemas was removed in 8.0, which always does what typeEnumsAcrossSchemas: true did; delete it from the generator's config: https://pgcast.dev/switching#from-8-0-typeEnumsAcrossSchemas`. Once you delete it and regenerate, a column of an enum of another schema takes that enum's labels: in the generator's example, a write of `'director'` to `prints.keeper` no longer compiles, and no column uses the `any` placeholders such as `PgPrint_format` any more (their files remain).
- **Find the calls**: `grep -rn typeEnumsAcrossSchemas` over your config files and scripts, then regenerate and run `tsc`: each write of a label the foreign enum lacks fails to compile. An import of a placeholder no column uses still compiles, as its file remains: `grep -rnE "(zapatos|pgcast)/custom"` lists them.
- **Before → after**: delete `"typeEnumsAcrossSchemas": false` from `pgcastconfig.json`, or `typeEnumsAcrossSchemas: false` from the config given to `generate()`. Then `import type { PgPrint_format } from 'zapatos/custom'` becomes `import type { prints } from 'zapatos/schema'`, and `PgPrint_format` becomes `prints.Selectable['format']`, `('nitrate' | 'safety' | 'digital')`. `db.update('prints', { keeper: 'director' }, { id: 1 })`, which compiled against `public.crew_job` and which Postgres refused, takes a label of `archive.crew_job`: `db.update('prints', { keeper: 'archivist' }, { id: 1 })`.

### `enumOrder` {#from-8-0-enumOrder}

8.0 always does what `enumOrder: "declared"`, the 7.x default, did: an enum's labels follow their declared order, the one Postgres uses for `ORDER BY`, comparisons and `enum_range()` ([`enumOrder`](/generator#generate.enumOrder)).

- **What you see**: with `"alphabetical"`, or any value but `"declared"`, `null` and `undefined`, the generator throws `enumOrder was removed in 8.0, which always does what enumOrder: "declared" did; delete it from the generator's config: https://pgcast.dev/switching#from-8-0-enumOrder`. Once you delete it and regenerate, only `every.<name>` changes, as a union is the same type in any order: `every.crew_job[0]` is `'director'`, not `'cinematographer'`.
- **Find the calls**: `grep -rn enumOrder` over your config files and scripts, then `grep -rnE 'every\.\w+\['` for code that reads a label by its position; `tsc` finds a tuple of every label written in alphabetical order.
- **Before → after**: delete `"enumOrder": "alphabetical"`. A label read by its position, `type Lead = s.every.crew_job[0]`<!-- tsc: import type * as s from 'zapatos/schema'; … -->, `'cinematographer'` through 7.x with `"alphabetical"`, becomes that label written out, `type Lead = 'cinematographer'`<!-- tsc -->. A tuple of every label, `const jobs: s.every.crew_job = ['cinematographer', 'composer', 'director', 'editor', 'writer']`, takes the declared order, `const jobs: s.every.crew_job = ['director', 'writer', 'editor', 'cinematographer', 'composer']`<!-- tsc: import type * as s from 'zapatos/schema'; … -->.

### `uniqueIndexConstraintsOnly` {#from-8-0-uniqueIndexConstraintsOnly}

8.0 always does what `uniqueIndexConstraintsOnly: true`, the 7.x default, did: a relation's `UniqueIndex`, the names [`constraint()`](/insert#constraint) takes, lists only its non-deferrable `UNIQUE` and `PRIMARY KEY` constraints backed by valid, non-exclusion indexes ([`uniqueIndexConstraintsOnly`](/generator#generate.uniqueIndexConstraintsOnly)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, the generator throws `uniqueIndexConstraintsOnly was removed in 8.0, which always does what uniqueIndexConstraintsOnly: true did; delete it from the generator's config: https://pgcast.dev/switching#from-8-0-uniqueIndexConstraintsOnly`. Once you delete it and regenerate, the other unique indexes leave `UniqueIndex`: in the generator's example, the deferrable `festival_entries_slot_key` and the bare index `festival_entries_live_idx`. A `constraint()` naming one no longer compiles (TS2345); Postgres refused both with `DO UPDATE` anyway (55000, 42704). The `uniqueIndexesNotArbiters` out-parameter of `definitionForRelationInSchema()` stays empty.
- **Find the calls**: `grep -rn uniqueIndexConstraintsOnly` over your config files and scripts, then regenerate and run `tsc`: each `constraint()` naming a name that left fails to compile. A `Record` literal typed with a union that became `never` still compiles with the old key ([Named conflict targets in 7.0](#named-conflict-targets)): `grep -rn UniqueIndex` lists those, and `grep -rn uniqueIndexesNotArbiters` the out-parameter's readers.
- **Before → after**: delete `"uniqueIndexConstraintsOnly": false`. A type that read every unique index from `UniqueIndex`, such as `Record<s.festival_entries.UniqueIndex, string>`, reads them from `Constraint` with [`constraintNames: true`](/generator#generate.constraintNames): `Partial<Record<s.festival_entries.Constraint, string>>`, whose names include `festival_entries_live_idx`. A named `DO NOTHING` on a `WITHOUT OVERLAPS` key, which Postgres 18 takes and `UniqueIndex` leaves out, becomes an explicit [`sql`](/sql-template) statement with `ON CONFLICT ON CONSTRAINT … DO NOTHING`. A named upsert on a partitioned table whose parent key is deferrable, which an immediate partition key let work with `{ reportAction: 'suppress' }`, becomes an explicit `sql` statement too ([7.0](#named-conflict-targets)).

### `domainsTypedByContext` {#from-8-0-domainsTypedByContext}

8.0 always does what `domainsTypedByContext: true`, the 7.x default, did: a domain over `int8`, `numeric`, `bytea`, `money` or a date, or over an array of one, is typed by context, as its base type is, while its placeholder holds what the generator wrote for it; a domain over a domain, or an array of a domain, takes the types of its innermost domain's base type ([`domainsTypedByContext`](/generator#generate.domainsTypedByContext)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, the generator throws `domainsTypedByContext was removed in 8.0, which always does what domainsTypedByContext: true did; delete it from the generator's config: https://pgcast.dev/switching#from-8-0-domainsTypedByContext`. Once you delete it and regenerate, in the generator's example, `seat_bookings.ticket` is a `number` in a shortcut's row with the default JSON parser, and `insert()` takes `ticket: 1`, which 7.x with `false` refused (TS2769). `vip_ticket` and `tickets`, `any` through 7.x with `false`, take their root's types: `insert()` refuses `vip_ticket: 'abc'` (TS2769). The `domainsNotByContext` and `domainsUnderDomains` out-parameters of `definitionForRelationInSchema()` stay empty.
- **Find the calls**: `grep -rn domainsTypedByContext` over your config files and scripts, then regenerate and run `tsc`: each read of a shortcut's row that expects the placeholder's string, and each write the root's type refuses, fails to compile. `grep -rnE 'domainsNotByContext|domainsUnderDomains'` lists the out-parameters' readers.
- **Before → after**: delete `"domainsTypedByContext": false`. To keep a column typed by its placeholder in all five interfaces, as `false` did, edit the placeholder to another type than the generated one, such as `export type PgTicket_no = number | db.Int8String` ([When a placeholder does not compile](/custom-types#when-a-placeholder-does-not-compile)), or `unknown` for a domain over a domain: one edited to `any` counts as left as generated.

### `rejectOnQueryError` {#from-8-0-rejectOnQueryError}

8.0 always does what `rejectOnQueryError: true`, the 7.x default, did: a failed connection or query rejects `generate()`, `tsForConfig()` and `check()` with the original error, before any files are written ([`rejectOnQueryError`](/generator#generate.rejectOnQueryError)). The CLI prints it as 7.x did, `*** error <n> ***` and the error on stdout, and exits with code 1, with or without `--check` ([CLI](/generator#cli)).

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, the generator throws `rejectOnQueryError was removed in 8.0, which always does what rejectOnQueryError: true did; delete it from the generator's config: https://pgcast.dev/switching#from-8-0-rejectOnQueryError`, and so does the CLI given it in its config file or JSON argument, which 7.x ignored there. Once you delete it, a failed query rejects the promise, where 7.x with `false` printed it and ended the process. Left uncaught, Node prints the error on stderr and exits with code 1; caught, your program goes on. A CLI run without the key prints and exits as in 7.x.
- **Find the calls**: `grep -rn rejectOnQueryError` over your config files and scripts; each `false` also throws as the generator starts, before any query.
- **Before → after**: `await generate({ …, rejectOnQueryError: false })` becomes `await generate({ … }).catch(e => { console.error(e); process.exit(1); })`; in a config file, delete `"rejectOnQueryError": false`.

### `valuesTypedAsAliases` {#from-8-0-valuesTypedAsAliases}

**Every program sees this change.**

8.0 always does what `valuesTypedAsAliases: true`, an opt-in of 7.2.0, did: each column's value in `Whereable`, `Insertable` and `Updatable` names an alias of `zapatos/db`, [`WhereableValue`](/value-types#WhereableValue), [`InsertableValue`](/value-types#InsertableValue) or [`UpdatableValue`](/value-types#UpdatableValue), where 7.x by default spelled out its union on each line ([`valuesTypedAsAliases`](/generator#generate.valuesTypedAsAliases)). The types are the same: every call that compiled still does, and every call that failed still fails. The queries' SQL doesn't change.

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, the generator throws `valuesTypedAsAliases was removed in 8.0, which always does what valuesTypedAsAliases: true did; delete it from the generator's config: https://pgcast.dev/switching#from-8-0-valuesTypedAsAliases`. Without the key, your next run rewrites each value line of `schema.d.ts`, a smaller file; until then, `--check` fails, and `check()` resolves `false`, `Out of date: src/zapatos/schema.d.ts`. An editor's hover and an error name the alias on TypeScript 5.9, `Type 'string' is not assignable to type 'WhereableValue<number> | undefined'`, where 7.x listed the union; TypeScript 4.1 still shows the union. Compiled against a `zapatos/db` older than 7.2.0, after a downgrade, the schema fails on each value line (TS2694), and under `skipLibCheck` those values are `any`: regenerate with the version you install.
- **Find the calls**: `grep -rn valuesTypedAsAliases` over your config files and scripts. A tool or test that reads `schema.d.ts` as text: `grep -rnF 'db.Parameter<' zapatos/schema.d.ts` finds the lines 7.x wrote, none once regenerated. A test that pins a TypeScript error message on a column's value: its expected text now names the alias.
- **Before → after**: in `schema.d.ts`, `release_year?: number | db.Parameter<number> | db.SQLFragment | db.ParentColumn | db.SQLFragment<any, …>;` becomes `release_year?: db.WhereableValue<number>;`. A type of yours that spelled out that union can name it: `db.WhereableValue<number>`. In a config file, delete `"valuesTypedAsAliases": false`.

### `domainsTypedAsUnions` {#from-8-0-domainsTypedAsUnions}

**Every program sees this change.**

8.0 always does what `domainsTypedAsUnions: true`, an opt-in of 6.10.0, did, but for the two cases below: a domain over `text` whose `CHECK` lists its values is declared in `zapatos/schema` as their union, with the tuple `every.<name>`, and a new placeholder names it, where 7.x by default left it to a placeholder that holds `string` ([A domain of values](/custom-types#a-domain-of-values)). The queries' SQL doesn't change, and Postgres still checks each value.

- **What you see**: with `false`, or any value but `true`, `null` and `undefined`, the generator throws `domainsTypedAsUnions was removed in 8.0, which always does what domainsTypedAsUnions: true did; delete it from the generator's config: https://pgcast.dev/switching#from-8-0-domainsTypedAsUnions`. Without the key, your next run writes a `/* --- domains --- */` section in each schema of `schema.d.ts`, `/* (none) */` when it has no such domain, and sends one more catalog query. A placeholder it writes names the union, so a value the `CHECK` refuses fails to compile: `certificate: '12A'` in `insert()`, TS2769, or TS2322 in a row typed `s.films.Insertable`.
- **A placeholder on disk** stays yours: one 7.x wrote, holding `string`, keeps typing its columns, and each run names it while it holds, whitespace aside, what 7.x wrote: `Note: public.certificate is typed by the values of its CHECK as certificate in zapatos/schema, but its placeholder src/zapatos/custom/PgCertificate.d.ts, written before, still types its columns. To type them by the database, delete it: the next run writes it naming the union.` One you edited, to name a type of your own for instance, gets no note, where 7.x with `true` named it on each run.
- **A shared name** keeps the base type: a domain whose TypeScript name an enum or another such domain of its schema takes, or a type that `zapatos/schema` declares or names in that scope (`Table`, `Selectable`, `Date`, `Pick`, `string`), is left out of the unions, where 7.x with `true` declared both names, which clashed (TS2300), or retyped the other's columns (`Date`). Its placeholder holds `string`, or, shared with a type of that name of another schema ([#42](https://github.com/AlexandreDemartin/pgcast/issues/42)), that type's base type, and a note says which: `Note: domain "public"."age_rating" and enum "public"."age rating" are both named age_rating in TypeScript, so the domain is not typed by its CHECK: its placeholder types its columns as a string. To type them apart, rename one of them in the database.` A placeholder that 7.x with `true` wrote for it still names the union, now the other type or none, shared since with a type of another schema or not, and each run names it, with what that name is now and what the next run writes, `number` for a shared one; the note on the shared name names it too: `Note: public.age_rating is not typed by the values of its CHECK, but its placeholder src/zapatos/custom/PgAge_rating.d.ts, written before as its union, still names age_rating in zapatos/schema, now enum "public"."age rating". Delete it: the next run writes it holding string.`
- **A `CHECK` whose `=` isn't `pg_catalog`'s** keeps the base type. 7.x with `true` declared its union when the run's `search_path` put that `=`'s schema first, a union that refused values Postgres takes (`'pg'` for `'PG'`). Its placeholder holds `string`. One 7.x wrote still names the union and fails to compile (TS2694; under `skipLibCheck`, the column is `any`), and each run names it: `Note: ci.grade is not typed by the values of its CHECK, but its placeholder src/zapatos/custom/PgGrade.d.ts, written before as its union, still names ci.grade in zapatos/schema, now no type. Delete it: the next run writes it holding string.`
- **Find the calls**: `grep -rn domainsTypedAsUnions` over your config files and scripts. Regenerate: the notes list each placeholder on disk that you never edited. Generate a second copy into an empty `outDir` outside your project, and compare its placeholders with yours: delete one you never edited, and the next run writes it naming the union; into one you edited, merge the change you want. Then run `tsc`, which flags each write of a value outside the `CHECK`. Back on 7.x without the key, a placeholder that names a union fails to compile, TS2305 for a named import of an unprefixed union, TS2694 for a qualified one or `import('zapatos/schema')`, and under `skipLibCheck` its columns are `any`: write `string` in it, or delete it.
- **Before → after**: in a config file, delete `"domainsTypedAsUnions": false`. In `src/zapatos/custom/PgCertificate.d.ts`, `export type PgCertificate = string;` becomes, once deleted and regenerated, `import type { certificate } from 'zapatos/schema';` and `export type PgCertificate = certificate;`.

### `moduleNames` {#from-8-0-moduleNames}

**Every program sees this change.**

From 8.0.0, the generator's [`moduleNames`](/generator#generate.moduleNames) defaults to `'pgcast'`, where 7.x defaulted to `'zapatos'`. With no `moduleNames` in its config, it writes `pgcast/schema.d.ts` and `pgcast/custom/` in `outDir`, which declare `pgcast/schema` and import `pgcast/db`, as `"moduleNames": "pgcast"` did through 7.x. `"moduleNames": "zapatos"` keeps 7.x's `zapatos/` folder and module names. The runtime and its SQL don't change.

- **What you see**, on the `zapatos` alias without the key: before any query, `generate()`, `check()` and the CLI, `--check` included, write nothing and throw `pgcast/db does not resolve from src/pgcast, but zapatos/db does: 8.0 writes pgcast/* when moduleNames is not set. Add "moduleNames": "zapatos" to the generator's config (pgcastconfig.json, zapatosconfig.json, the CLI's argument, or the object given to generate() or check()), or install the package as pgcast@npm:@pgcast/pgcast: https://pgcast.dev/switching#from-8-0-moduleNames`. The CLI prints it alone on stdout and exits with code 1. On the `pgcast` alias, `"moduleNames": "pgcast"` changes nothing, and can go.
- **With the key set**, a name that does not resolve never stops the generator: it writes the files after a note, `Note: zapatos/db does not resolve from src/zapatos, but pgcast/db does, so the schema's import of zapatos/db can fail to compile (TS2307). …`.
- **Installed as plain `@pgcast/pgcast`**, neither name resolves, with or without the key: the files are written after `Note: pgcast/db does not resolve from src/pgcast, nor does zapatos/db, …`. A tsconfig `paths` entry for `pgcast/db` compiles all the same, out of the generator's sight; one for `zapatos/db` alone gets `pgcast/` written: add `"moduleNames": "zapatos"`, or map `pgcast/db` too.
- **A project moved to `pgcast/*`**, its `zapatos` alias swapped for `pgcast` and the key left out, gets a fresh `pgcast/` folder: the placeholders you edited in `zapatos/custom/` are no longer read, as `pgcast/custom/` gets new ones, as generated. Each run names the old folder, `Note: src/zapatos/schema.d.ts is here too, generated with moduleNames: 'zapatos'. …`. To keep an edit, move its placeholder into `pgcast/custom/`.
- **A moved placeholder still declares `'zapatos/custom'`**, and the generator never rewrites a placeholder on disk: rename its `declare module 'zapatos/custom'` to `'pgcast/custom'`. Until then, `pgcast/schema.d.ts` fails to compile, `Namespace '"pgcast/custom"' has no exported member 'PgSeat_label'` (TS2694), and under `skipLibCheck` its columns are `any`, silently. Each run names it: `Note: src/pgcast/custom/PgSeat_label.d.ts declares 'zapatos/custom' on line 6, but the schema reads 'pgcast/custom': …`.
- **`tsForConfig()`** checks nothing: without the key, it returns the text of `pgcast/*` whatever is installed, so a caller on the `zapatos` alias passes `moduleNames: 'zapatos'`.
- **Find the projects**: every config without `moduleNames` is affected, and `grep -rn moduleNames` over your config files and scripts finds the key. `grep -nE '"zapatos": *"npm:@pgcast/pgcast' package.json` finds the `zapatos` alias, with or without a space after the colon, and so which of the two ways below to take.
- **Before → after**: to keep your imports, add `"moduleNames": "zapatos"` to `pgcastconfig.json` or `zapatosconfig.json`, or `moduleNames: 'zapatos'` to the config given to `generate()`. To move to `pgcast/*`, install `pgcast@npm:@pgcast/pgcast@^8` and regenerate. Move each placeholder you edited from `zapatos/custom/` to `pgcast/custom/`, its `declare module` renamed, then delete `zapatos/`. Replace `from 'zapatos/db'` with `from 'pgcast/db'`, and `from 'zapatos/schema'` with `from 'pgcast/schema'`, then `npm uninstall zapatos` and `npm install`: the two aliases share their bin links, which the uninstall removes. An import of `zapatos/db` left behind fails to compile (TS2307), while one of `zapatos/schema` still compiles, as `pgcast/schema.d.ts` declares it too.

### `runResultTransform` and `distinct: true` {#from-8-0-runResultTransform}

From 8.0.0. Under `distinct: true`, a `lateral` passed through is compared as `jsonb` when it is a [`json` read](/select#json-functions), whatever `runResultTransform` it runs. Only 7.3.0 with `shortcutsUseJson: true` read that mark from the transform: a read whose transform you replaced was compared as written and failed with 42883, and now runs; a query you gave a `json` read's transform was compared as `jsonb`, and now is compared as written. On the 7.x default, `false`, no query was marked, and 8.0 compares such a query as 7.x and Zapatos 6.6.1 did, but for a `copy()` with its `literals` overridden of a read whose transform you replaced (below).

- **What you see**, where 7.3.0 had `shortcutsUseJson: true`: a `count()`, another aggregate, or a `selectOne()`, `selectExactlyOne()` or `selectRows()` built with `distinct: true`, whose `runResultTransform` you set to a `json` read's, is compared as written, `SELECT DISTINCT "lateral_passthru".result`<!-- probe: (() => { const c = db.count('roles', { film_id: db.parent('id') }); c.runResultTransform = db.selectOne('studios', db.all).runResultTransform; return db.selectOne('films', db.all, { distinct: true, lateral: c }); })() -->, by its type's own equality, where 7.3.0 compared its `jsonb`:
  - under a `selectOne()`, `selectExactlyOne()` or `selectRows()`, its value comes back as your driver parses its type: with `pg`, a count as a string and a `timestamptz` as a `Date`, where 7.3.0 gave `jsonb`'s number and string. Under a `select()`, a count gives the same values.
  - values equal by their type but not as `jsonb` are one: a `max()` of `interval`s, `'1 mon'` for one row and `'30 days'` for another, gives one row, where 7.3.0 gave two.
  - a query whose result is `json`, such as a `selectOne()` passing through a `sql` fragment that returns `json`, fails with 42883.
  - an `order` or a `groupBy` on `` db.sql`to_jsonb("lateral_passthru".result)` `` fails, with 42P10 or 42803, as the select list now holds the native value: order by `` db.sql`result` `` and group by `` db.sql`"lateral_passthru".result` ``, which run on both. Over a read whose transform you replaced, an `order` on `to_jsonb()` or `result`, and a `groupBy` on `to_jsonb()`, now run.
- **What you see**, on every 7.x setting: a `copy()` with its `literals` overridden of a `json` read whose `runResultTransform` you replaced is compared as `jsonb`, as any `copy()` of a `json` read is, whatever SQL it writes, where 7.x and Zapatos 6.6.1 compared it as written: with `pg`, `copy({ literals: ['SELECT 7::bigint AS result'], expressions: [] })` gives `7`, where 7.x gave `"7"`. To compare it as written, wrap it, typed as `pg` gives a `bigint`: `` lateral: db.sql<db.SQL, string>`${copied}` ``<!-- tsc: (async copied => { const n: string | undefined = await db.selectOne('films', db.all, { distinct: true, … }).run(pool); return n; })(db.selectOne('films', db.all).copy({ literals: ['SELECT 7::bigint AS result'], expressions: [] })) -->.
- **Find the calls**: `grep -rn runResultTransform`, then each query it is set on, or its `copy()`, that a `lateral` passes through under `distinct: true`, at any depth, with the `order` and `groupBy` of the query that passes it through.
- **Before → after**: with `c.runResultTransform = db.selectOne('studios', db.all).runResultTransform` on a `count()`, `db.selectOne('films', db.all, { distinct: true, lateral: c })` gives the count as a string. To compare it as `jsonb`, as 7.3.0 did, and get a number back, wrap it, typed as the `count()` is: `` lateral: db.sql<db.SQL, number>`SELECT to_jsonb((${c})) AS result` ``<!-- tsc: (async c => { const n: number | undefined = await db.selectOne('films', db.all, { distinct: true, … }).run(pool); return n; })(db.count('roles', { film_id: db.parent('id') })) -->. The same wrap gives back two `interval`s, and a `json` result that compares.

## Migrate from pgcast 6.x to 7.0 {#from-7-0}

On 6.x, [trace the warnings](#read-the-warnings) and [enable the fixes](#turn-on-the-opt-ins) first. Keep your existing package alias when installing 7.x. Choose the command that matches your imports.

::: code-group

```sh [zapatos/db]
npm install zapatos@npm:@pgcast/pgcast@^7
```

```sh [pgcast/db]
npm install pgcast@npm:@pgcast/pgcast@^7
```

:::

Even after a warning-free 6.x run, check [write batches, aggregates and read-only callbacks](#runtime-migration), [array conditions](#array-condition-types), [generated types](#regenerate-for-7-0) and [optional type peers](/install#requirements). If you check types and relied on automatic peer installation, add only the missing dev dependency (`typescript` or `@types/pg`). Run `npm install --save-dev typescript @types/pg` if both are missing. JavaScript needs only the `pg` peer. [#592](https://github.com/AlexandreDemartin/pgcast/issues/592).

### Check runtime calls {#runtime-migration}

All six settings below now default to `true`. To keep one 6.x behaviour, set the corresponding option to `false` in `db.setConfig()`. Each fallback runs quietly through 7.x and goes in 8.0.

| Temporary setting | What to check in 7.0 | With the 6.x setting |
|---|---|---|
| [`undefinedMeansMissing: false`](/runtime-config#Config.undefinedMeansMissing) | An undefined insert cell takes its column default. An update with `tagline: undefined` leaves the tagline untouched if it also assigns `title`. Use `null` to clear it. | An undefined row value reaches Postgres as `NULL`. See the [`updateValues` rule](/insert#undefined-values). |
| [`upsertRequiresSameKeys: false`](/runtime-config#Config.upsertRequiresSameKeys) | A batch with `tagline` in only one row throws at construction if the implicit update would overwrite that column. A non-enumerable property now counts as missing even with both fixes enabled in 6.x. To write it, use `{ ...row, tagline: row.tagline }`. Check the [conflict target, `updateValues` and `updateColumns` exceptions](/insert#upsert-options). | A missing cell can overwrite a stored value with the column default. |
| [`transactionRequiresCommit: false`](/runtime-config#Config.transactionRequiresCommit) | If a callback catches a failed query and Postgres answers its `COMMIT` with `ROLLBACK`, the promise rejects. [Transaction errors](/transaction#errors). | The promise resolves with the callback result. |
| [`transactionRequiresIdleClient: false`](/runtime-config#Config.transactionRequiresIdleClient) | After your own `BEGIN`, the helper rejects if your client still reports a block after the status recheck. End your block first. Await each helper before starting the next on that client. [Your own `BEGIN`](/transaction#your-own-begin). | The helper can end the caller's transaction. |
| [`transactionRequiresSatisfyingLevel: false`](/runtime-config#Config.transactionRequiresSatisfyingLevel) | A nested `serializable()` inside `readCommitted()` rejects before the inner callback runs. Open the outer transaction at the level you need. [Passing a transaction through](/transaction#passing-a-transaction-through). | The inner callback runs at the outer isolation level. |
| [`aggregatesTypedByColumn: false`](/runtime-config#Config.aggregatesTypedByColumn) | An empty `sum()` returns `null`. A `min()` over a date returns the date value. Handle `null` before arithmetic. [Typed by column](/aggregates#typed-by-column). | A direct `.run()` applies `Number()`, so an empty sum is zero. In `extras`, the same sum is JSON `null` and a date minimum stays a date string. |

<CastPanel example="switching_undefined">

<<< ./examples/switching_undefined.ts{ts twoslash}

</CastPanel>

Through 7.x, numeric results from a direct aggregate call needed the literal `false` in both places, in the module you import (`pgcast/db` if you use that name); 8.0 removes both ([`aggregatesTypedByColumn`](#from-8-0-aggregatesTypedByColumn), [`ConfigTypes`](#from-8-0-ConfigTypes)).

```ts
declare module 'zapatos/db' {
  interface ConfigTypes { aggregatesTypedByColumn: false }
}
db.setConfig({ aggregatesTypedByColumn: false });
```

<div class="stack">

| Your code | Zapatos 6.6.1 and pgcast 6.x | pgcast 7.0 | What to do |
|---|---|---|---|
| A `SelectOneSignatures` or `SelectExactlyOneSignatures` implementation forwarding to `select()` with a mode | Compiles with 6.x numeric signatures | TS2322 (TS2375 with `exactOptionalPropertyTypes`) | Forward to `selectOne()` or `selectExactlyOne()`, respectively. |
| An exported spread of a date minimum with `declaration: true` | Compiles with 6.x numeric signatures | TS4023 | Export the fragment itself. |
| [#694](https://github.com/AlexandreDemartin/pgcast/issues/694) · `db.serializableRO(pool, countSeats)`, where the parameter of `countSeats` is typed `db.TxnClient<db.IsolationLevel.Serializable \| db.IsolationLevel.SerializableRO>` | Compiles | TS2345 under `strictFunctionTypes` (on with `strict`) because TypeScript checks the callback against the wider client type | For `pg`, use [`db.TxnClientForSerializableRO`](/transaction#TxnClientForSerializableRO). For an adapter with client type `C`, use `db.TxnClientLike<C, db.IsolationSatisfying<db.IsolationLevel.SerializableRO>>`. If the helper inspects `_zapatos.isolationLevel`, handle `SerializableRODeferrable` too. Types built on the levels see it too: add the `SerializableRODeferrable` key to a `Record` keyed by `IsolationSatisfying<…>`, widen the client of a handwritten signature, and pass an explicit discriminator where overloads on the ordinary and deferrable client types chose the result, since the two types now coincide. The callbacks of `transaction()`, `savepoint()` and nested calls that keep the client get the wider type too. |

</div>

### Array condition types in 7.0 {#array-condition-types}

Change a saved fragment's scalar constraint from `number` to `number[]`. You can simplify `arrayContains<number[]>([[1]])` to `arrayContains([1])`. Implement both overloads in a mock of the old signature. See [Arrays](/conditions#arrays) for operands and callbacks. [#705](https://github.com/AlexandreDemartin/pgcast/issues/705).

For `arrayContains()`, `arrayContainedIn()` and `arrayOverlaps()` (`c = db.conditions`):

- Drop the type argument on `c.arrayContains(db.parent('genres'))`. Narrow an array-or-parent union before calling.
- To include parents in a derived operand type, use `Parameters<typeof c.arrayContains>[0] | db.ParentColumn`.
- For `xs: T[]` with `T extends number[]`, let the wrapper infer its return type. Its old `db.SQLFragment<boolean | null, T>` annotation fails.

### Regenerate and compile {#regenerate-for-7-0}

Regenerate whenever the generator version or an output option changes. Run `npx pgcast`, then diff the generated schema. The first four old settings below, and the last, run quietly through 7.x and go in 8.0; the two parser choices stay.

| 7.0 default | What changes for the caller | Old setting |
|---|---|---|
| [`typeEnumsAcrossSchemas: true`](/generator#generate.typeEnumsAcrossSchemas) | A write to `prints.keeper` takes the foreign label `'archivist'`. The local label `'director'` no longer compiles. Check [name collisions and placeholder imports](#enum-types). | `false` |
| [`enumOrder: 'declared'`](/generator#generate.enumOrder) | `every.crew_job[0]` is `'director'`, the first declared label. Check code that indexes the tuple. | `'alphabetical'` |
| [`uniqueIndexConstraintsOnly: true`](/generator#generate.uniqueIndexConstraintsOnly) | A bare unique index such as `festival_entries_live_idx` drops out of `UniqueIndex`. Choose an eligible constraint for a [named upsert](#named-conflict-targets). | `false` |
| [`domainsTypedByContext: true`](/generator#generate.domainsTypedByContext) | With the generated placeholder and default parsers, a `bigint` domain is a string in a raw row, a number in shortcut JSON, and accepts a `bigint` on write. [Domain types](#domain-and-parser-types). | `false` |
| [`enumArraysTypedAsText: true`](/generator#generate.enumArraysTypedAsText) | A raw enum array is text such as `'{writer,editor}'`. Use the shortcut's array for `.map()`, or select `false` if your parser returns an array. | `false` (permanent) |
| [`intervalsTypedAsObjects: true`](/generator#generate.intervalsTypedAsObjects) | A raw interval has `toPostgres()`. Shortcut JSON keeps the text. Select `false` if your parser returns text. | `false` (permanent) |
| [`rejectOnQueryError: true`](/generator#generate.rejectOnQueryError) | `await generate()` and `await tsForConfig()` reject with the original connection or query error. Rethrow it or set `process.exitCode = 1` if the job must fail. A synchronous listener error also rejects generation. Handle any promise the listener returns. | `false` (immediate exit, through 7.x) |

By default, `await check()` already rejects on database errors. It compares the contents of the schema and any generated custom types index, and checks that each placeholder exists. A failed check returns `false`. Through 7.x, explicit `rejectOnQueryError: false` ended the process on database errors for all three functions; 8.0 removes it ([`rejectOnQueryError`](#from-8-0-rejectOnQueryError)). Both CLI names, `pgcast` and `zapatos`, exit 1 on database errors. Their `--check` also exits 1 when that check returns `false`. [Generator errors](/generator#generate.rejectOnQueryError).

Regeneration preserves existing `custom/` placeholders. Generate a second copy into an empty `outDir` outside your TypeScript project, compare its placeholders with yours and merge the changes that fit your parsers. Then run `npx tsc` against the regenerated schema and run your tests.

Three settings keep their own defaults. `selectExactlyOneChecksForSecondRow` stays off: when enabled, a standalone query rejects on a second row, and 8.0 removes it ([8.0 migration](#from-8-0-selectExactlyOneChecksForSecondRow)). The generator's [`domainsTypedAsUnions`](/generator#generate.domainsTypedAsUnions) stays opt-in through 7.x ([8.0](#from-8-0-domainsTypedAsUnions) removes it, always on), and [`moduleNames`](/generator#generate.moduleNames) still defaults to `'zapatos'`.

### Enum types in 7.0 {#enum-types}

In 7.0, `prints.keeper` uses the foreign enum's labels. Check the generator's [name-collision exceptions](/generator#generate.typeEnumsAcrossSchemas). The `every.<name>` tuple follows Postgres declaration order. Regenerate and run `tsc` to find writes with invalid labels and code that depends on a label's position.

- Fresh output omits foreign enum placeholders such as `PgStatus` and `Pg_mood` from `zapatos/custom`. Existing files remain, but their columns no longer use them. Replace each import with the column type, such as `products.Selectable['status']`, or set `typeEnumsAcrossSchemas: false` in 7.x.
- A foreign composite column previously typed as the local enum of the same name now gets its own placeholder. Type it for your parser, or set `typeEnumsAcrossSchemas: false` in 7.x.
- If you pass `columnsTypedByEnumName` to `definitionForRelationInSchema()`, only `typeEnumsAcrossSchemas: false` fills it, through 7.x; 8.0 leaves it empty.

For an existing domain placeholder over a foreign enum, [compare the fresh placeholder](#regenerate-for-7-0) and merge its new labels.

Throughout 7.x, [`typeEnumsAcrossSchemas: false`](/generator#generate.typeEnumsAcrossSchemas) restores lookup in the relation's schema and [`enumOrder: 'alphabetical'`](/generator#generate.enumOrder) restores sorted labels. Each works independently without a migration note. Both legacy behaviours go in 8.0 ([`typeEnumsAcrossSchemas`](#from-8-0-typeEnumsAcrossSchemas), [`enumOrder`](#from-8-0-enumOrder)).

### Named conflict targets in 7.0 {#named-conflict-targets}

Regenerate the schema and run `tsc`. For [the `festival_entries` table](/generator#generate.uniqueIndexConstraintsOnly), `constraint()` still accepts `festival_entries_pkey` and `festival_entries_film_festival_key`. Keep these two keys in a `Record<s.festival_entries.UniqueIndex, string>` object literal. Remove `festival_entries_live_idx` and `festival_entries_slot_key`. If an upsert targets either name, choose a constraint usable with `DO UPDATE`.

If a relation's `UniqueIndex` becomes `never`, a `Record` literal typed with that union still compiles with the old key. Check those records by hand.

On Postgres 18, naming a non-deferrable `WITHOUT OVERLAPS` key with `updateColumns: db.doNothing` compiled and worked in 6.x. The 7.0 default rejects the name at compile time. To keep `DO NOTHING`, write an explicit `sql` statement naming the key, or set `uniqueIndexConstraintsOnly: false` through 7.x.

On a partitioned table, the union follows the parent index. A deferrable parent key drops out even when an immediate partition key lets the named upsert work with `{ reportAction: 'suppress' }`. Use explicit SQL or set `uniqueIndexConstraintsOnly: false` through 7.x. With an immediate parent and a deferrable partition key, the name compiles but Postgres can raise 55000.

Through 7.x, this setting restored the 6.x union without a migration note, and it alone filled the `uniqueIndexesNotArbiters` out-parameter of `definitionForRelationInSchema()`; 8.0 removes it and leaves the out-parameter empty ([`uniqueIndexConstraintsOnly`](#from-8-0-uniqueIndexConstraintsOnly)).

### Domains, enum arrays and intervals in 7.0 {#domain-and-parser-types}

Regenerate with `npx pgcast` and run `tsc`. In 7.0 all three generator settings default to `true` and emit no migration note.

For callers of `definitionForRelationInSchema()`, the four optional arrays still collect columns independently of listener messages.

| Out-parameter | When it collects a column |
|---|---|
| `domainsNotByContext` | `domainsTypedByContext: false`, for a known domain base whose type differs by context, through 7.x; empty from 8.0 |
| `domainsUnderDomains` | The same setting, for a nested domain or array of domains with a known root, through 7.x; empty from 8.0 |
| `enumArraysNotAsText` | `enumArraysTypedAsText` omitted or `null`, for a recognised enum array, including a direct domain over one |
| `intervalsAsText` | `intervalsTypedAsObjects` omitted or `null`, for an interval, its array or a direct domain over either. A resolved interval or interval-array root also counts when `domainsTypedByContext` is on (the 7.0 default, and from 8.0 always). |

- With [`domainsTypedByContext`](/generator#generate.domainsTypedByContext), a `bigint` domain gives a number in shortcut JSON with the default parser. With `customJSONParsingForLargeNumbers: true` and the matching parser, narrow `number | db.Int8String` before calling `.padStart()`.
- A nested domain with an `any` placeholder takes its innermost base type. An array of `bigint` domains narrows from `any` to `number[]` in default shortcut JSON. If rows contain null elements or multiple dimensions, check the shape before using an element. Include those shapes and the raw `string` in the array placeholder, or use `domainsTypedByContext: false` through 7.x; 8.0 removes it ([`domainsTypedByContext`](#from-8-0-domainsTypedByContext)).
- With [`enumArraysTypedAsText`](/generator#generate.enumArraysTypedAsText), a `sql` row holds the array's text. To call `.map()` or write the labels back, use the array returned by a shortcut. Keep `false` if your `pg` parser returns the label array.
- With the 7.0 default, an `isInSelect()` subquery `sub` selecting `c_enum_array` compares as the raw `string` type. TypeScript now rejects `{ c_enum_array: sub }` and accepts a text column that Postgres rejects (42883). Set `enumArraysTypedAsText: false` or write an explicit `sql` condition.
- With [`intervalsTypedAsObjects`](/generator#generate.intervalsTypedAsObjects), a `sql` row holds a `PostgresInterval`. Read its fields or write the object back directly. Shortcut JSON keeps the text. Keep `false` if your parser returns interval text. Both parser settings remain available beyond 8.0.

Context typing compares the placeholder's type with the type a fresh run would generate under the current settings. An old interval-domain `string` stays text. An edit to `db.PostgresInterval` matches the new default, so shortcut JSON becomes text. Switching back to `intervalsTypedAsObjects: false` preserves an existing object placeholder. [Compare your placeholder with fresh output](#regenerate-for-7-0). For a missing `db` import, [add the import](/custom-types#when-a-placeholder-does-not-compile).

Compare nested domains with fresh placeholders against your 6.x settings.

- Over an enum array, the raw type changes from `any` (6.x defaults) or a label array (all 6.x fixes enabled) to `string`. Write back the shortcut JSON array, or set `enumArraysTypedAsText: false` for an array-returning parser. For a direct domain over the array, that setting alone restores the 6.x raw placeholder type.
- Over `numeric[]`, the raw type narrows from `any` (6.x defaults) to `db.NumericString[]`, already its type with 6.x context typing. The default `pg` parser reads numeric elements as numbers. Treat the raw element as `unknown` and check `typeof value === 'number'` before using it as a number. The placeholder also types shortcut JSON, where `NaN` is a string. Use `number[]` only if every read context returns one-dimensional arrays of non-null numbers.

### Roll back to pgcast 6.x {#roll-back-to-6-x}

Restore the 6.x package and lockfile, reinstall, and restore the runtime and generator settings you used on that release. Revert calls and type annotations that depend on 7.0. Repeat the [regeneration, placeholder comparison and compilation](#regenerate-for-7-0) with the 6.x generator, then run your tests. For Zapatos 6.6.1, follow [Go back](#go-back).

## Go back

```sh
npm install zapatos@6.6.1
```

- First, remove from `setConfig()` the options Zapatos 6.6.1's `Config` doesn't have (2353): `upsertRequiresSameKeys`, `undefinedMeansMissing`, `transactionRequiresCommit`, `transactionRequiresIdleClient`, `transactionRequiresSatisfyingLevel`, `selectExactlyOneChecksForSecondRow`, `aggregatesTypedByColumn`, `shortcutsUseJson`, `topLevelSelectAsRows` and `transactionEventListener`, which TypeScript takes for a misspelt `transactionListener` (2561). Zapatos 6.6.1 never calls that listener: feed a log or a metric from `transactionListener`'s messages instead.
- On [`moduleNames`](/generator#generate.moduleNames) `"pgcast"`, run `npm uninstall pgcast` too: both packages have a `zapatos` command. Your `pgcast/…` imports then no longer resolve, and 6.6.1 writes `zapatos/` but leaves `pgcast/` behind. So change each import back to `zapatos/…`, move the placeholders you edited to `zapatos/custom/`, their `declare module 'pgcast/custom'` renamed `'zapatos/custom'`, and delete `pgcast/`.
- Rename a `pgcastconfig.json` to `zapatosconfig.json`: Zapatos 6.6.1's CLI reads no other file.
- Take [`--check`](/generator#check) out of your scripts. Before the JSON argument, Zapatos 6.6.1's CLI reads it as that argument, and stops with code 1; after it, the CLI ignores it, writes the files and exits with code 0, so the check always passes. [`check()`](/generator#check) too: Zapatos 6.6.1's `zapatos/generate` has no such export, which TypeScript refuses (2305); at run time, `require()` gives `undefined` and the call throws `TypeError: check is not a function`, and an ES module import fails before any code runs.
- Zapatos 6.6.1's CLI prints no usage for `--help` or `-h`: it reads them as the JSON argument, and stops with code 1.
- Regenerate with Zapatos 6.6.1. It ignores `typeEnumsAcrossSchemas`, `enumOrder`, `uniqueIndexConstraintsOnly`, `constraintNames`, `domainsTypedByContext`, `enumArraysTypedAsText`, `intervalsTypedAsObjects`, `domainsTypedAsUnions`, `valuesTypedAsAliases` and `moduleNames` in `zapatosconfig.json`, and writes again the `any` types, the sorted labels, the unprefixed comment lines, every unique index in `UniqueIndex`, any borrowed `UniqueIndex` name, each domain's placeholder in all five interfaces, an array of an enum as an array in `Selectable`, each `interval` as a string and each column's value union in full; a placeholder it finds holding `db.PostgresInterval` stays, though Zapatos 6.6.1's `db` has no such type: the placeholder fails to compile without `skipLibCheck` (TS2694), and under it the column is `any`, silently. Write `string` in it. So does a placeholder that names a domain's union, which Zapatos 6.6.1 no longer declares (TS2305, or TS2694 for one in a schema's namespace): write `string` there too. Its `generate()` doesn't know `rejectOnQueryError` either: TypeScript refuses it in an object literal (2353), and at run time a failed query ends the process again. Regeneration also removes each `Constraint` type that `constraintNames: true` generated.
- Each change of [Find the calls whose result changes](#find-the-calls-whose-result-changes) runs as it did, but the `jsonb` one, which finds nothing again.

::: warning Security
Code written or left as it is against pgcast's fixes gets Zapatos 6.6.1's results back: each row whose What to do is "nothing", the `not()` row and the `jsonb` row.

`db.deletes('roles', { character: db.conditions.isNotIn([db.param('The ferryman')]) })` deletes 11 roles under pgcast, and all 12 under Zapatos 6.6.1.

The holes that each release's security fixes closed are open again ([Fixes by release](/security#fixes-by-release)): a caller's string can splice SQL, a filter can match every row, and a key that other code added to `Object.prototype` can change a query.
:::

## See also

- [Read the 6.x warnings](#read-the-warnings) to find the call that triggers each code.
- [Versions](/versions): why pgcast fixes some things outright and others behind an option.
- [Security](/security): why a name or a `raw()` value can no longer splice SQL.
