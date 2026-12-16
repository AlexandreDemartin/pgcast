# 021 — A read cuts its page before it builds its JSON

- **Status**: proposed (2026-12-16). Waiting for the owner; nothing is built before.
- **Scope**: step [#1063](https://github.com/AlexandreDemartin/pgcast/issues/1063) of Epic [#1064](https://github.com/AlexandreDemartin/pgcast/issues/1064); `select()`, `selectRows()`, `selectOne()` and `selectExactlyOne()`.
- **In short**:
  - A sorted or paged read sorts and cuts its rows in a subquery, then builds the JSON and runs each `lateral` for the rows it kept.
  - `columns` gives a row turned into JSON by `to_json`, in place of `json_build_object`.
  - On a 735 MB database, large sorted, paged or `columns` reads run 1.2 to 176 times faster, and small indexed ones take about 0.01 to 0.04 ms more. The results are the same.
  - The SQL text changes and a few hand-written references break (§ 4), so it ships in 9.0, with no option.

## Context

- Today `ORDER BY`, `LIMIT` and `OFFSET` sit in the same `SELECT` as `to_json()` and the laterals. Postgres can then build the JSON of every row it sorts, and run each lateral for every row it skips.
- Principle 6 asks for the cheapest SQL that gives the same result and the same types, with the gain measured. Note [018](./018-json-output.md) made the JSON itself cheap; this note builds less of it.
- On a production app (static count, aggregate figures only), of 3033 reads: 236 have an `order` and a `limit` (`selectOne()` included), 158 an `offset`, 71 of those with a `lateral`, and 1551 a `columns`.

## 1. The SQL

Today:

```sql
-- select('films', { status: 'released' }, { order, limit: 20 })
SELECT to_json("films".*) AS result FROM "films" WHERE ("status" = $1) ORDER BY "release_year" DESC LIMIT $2
-- the same, with offset: 40 and lateral: { director: selectOne('people', { id: parent('director_id') }) }
SELECT to_json("row_films".*) AS result FROM (
  SELECT "films".*, "lateral_director".result AS "director" FROM "films"
  LEFT JOIN LATERAL (SELECT to_json("people".*) AS result FROM "people" WHERE ("id" = "films"."director_id") LIMIT $1) AS "lateral_director" ON true
  WHERE ("status" = $2) ORDER BY "films"."release_year" DESC LIMIT $3 OFFSET $4) AS "row_films"
-- select('films', all, { columns: ['id', 'title'] })
SELECT json_build_object($1::text, "id", $2::text, "title") AS result FROM "films"
```

Proposed:

```sql
SELECT to_json("row_films".*) AS result FROM (
  SELECT "films".* FROM "films" WHERE ("status" = $1) ORDER BY "release_year" DESC LIMIT $2) AS "row_films"

SELECT to_json("row_films".*) AS result FROM (
  SELECT "films".*, "lateral_director".result AS "director" FROM (
    SELECT "films".* FROM "films" WHERE ("status" = $1) ORDER BY "films"."release_year" DESC LIMIT $2 OFFSET $3) AS "films"
  LEFT JOIN LATERAL (SELECT to_json("people".*) AS result FROM "people" WHERE ("id" = "films"."director_id") LIMIT $4) AS "lateral_director" ON true
  ORDER BY "films"."release_year" DESC) AS "row_films"

SELECT to_json("row_films".*) AS result FROM (SELECT "id", "title" FROM "films") AS "row_films"
```

- **The page keeps the table's name**, so `parent()` and the laterals compile as today.
- **The order is written twice** with a lateral: Postgres promises no order after a join. The second sort is over the page alone.
- **`extras` are computed in the page**, before the cut: `count(*) OVER ()` still counts every row.

## 2. When the page is cut first

With no lateral, whenever there is an `order` or an `offset`. With laterals, when all of these hold; otherwise the laterals stay beside the table, as today:

- There is an `offset`, or an `order` with a `limit`.
- There is no `distinct`, `groupBy` nor `having`.
- Every lateral gives one row at most: a `select()`, an aggregate without `groupBy`, a `selectOne()` or `selectExactlyOne()` without `withTies`. A raw `sql` lateral may give several, which the limit counts today.
- No `where`, `order` or `extras` names a lateral's result, as in `"lateral_castSize".result` (`website/lateral.md`).

`columns` keeps `json_build_object` when a key cannot be a Postgres name: empty, or over 63 bytes.

## 3. The measures

8.2.0 from npm against a prototype, through `run()` on one client: medians of 9 (301 for the last four), interleaved, results deep-equal in every case. Simulated database: 500,000 orders, 2,000,000 lines, 100,000 documents of about 4 KB. The machine was loaded (load average 5 to 10), so the two runs differ by up to 90 %: read the ratios.

| Read (ms) | 19.0, run 1 | 19.0, run 2 | 17.3 |
|---|---|---|---|
| 50 of 100,000 documents, sort not indexed | 528 → 4.6 | 768 → 6.3 | 1203 → 6.8 |
| 50 after `offset: 100000`, 3 laterals, indexed sort | 2112 → 72 | 1317 → 38 | 1960 → 39 |
| The same, no lateral | 304 → 71 | 246 → 40 | 220 → 30 |
| 50 of 125,000 orders, sort not indexed | 132 → 22 | 103 → 18 | 248 → 49 |
| The same, 6 `columns` | 70 → 21 | 115 → 36 | 131 → 46 |
| 25 of 125,000 orders, 3 laterals | 46 → 17 | 55 → 16 | 46 → 16 |
| `selectOne()`, the first of 125,000, 3 laterals | 59 → 16 | 41 → 16 | 41 → 19 |
| 50 orders and `count(*) OVER ()` | 256 → 147 | 178 → 103 | 198 → 127 |
| 100,000 orders, 6 `columns`, no sort | 153 → 112 | 130 → 96 | 216 → 145 |
| 50,000 orders, sorted, no limit | 204 → 135 | 183 → 126 | 211 → 169 |
| 500 customers, their 5 last orders in a lateral | 11.5 → 8.5 | 11.6 → 9.6 | 53 → 31 |
| 2000 orders, 3 laterals, no limit | 30.7 → 29.7 | 28.8 → 27.8 | 39.2 → 41.9 |
| `selectOne()` by key, 3 laterals | 0.270 → 0.297 | 0.241 → 0.262 | 0.266 → 0.295 |
| First 20, indexed sort | 0.134 → 0.142 | 0.127 → 0.135 | 0.132 → 0.143 |
| The same, 3 laterals | 0.648 → 0.679 | 0.561 → 0.595 | 0.586 → 0.621 |
| 10 orders of a customer, sorted | 0.118 → 0.128 | 0.096 → 0.106 | 0.093 → 0.106 |

- **Small reads lose 0.01 to 0.04 ms**: about 5 µs more planning, and 3 to 26 µs more JS in the prototype, which builds both forms of a paged read. Sent under a name, as `prepared()` does, the query itself loses under 0.01 ms.
- **A long nested list gains nothing**: 2000 orders with 3 laterals and no limit, from 4 % faster to 7 % slower.
- **Parallel plans are not lost** where measured: 300,000 rows sorted go from 1192 to 771 ms, and the new form is the one that gets 2 workers.
- **60,000 random queries** (options drawn at random, Postgres 19.0) were compared. None gave a different result in silence. 604 that 8.2.0 refuses now run (`lock` beside a `lateral`, 0A000), and 64 fail with 42702 (§ 4).

## 4. What breaks

| Code that relies on | 8.2.0 | Proposed |
|---|---|---|
| `compile()`'s text or values, `pg_stat_statements` entries | today's SQL | new text; `columns` keys are no longer parameters |
| The order of rows equal on every `order` key | not promised | not promised, and may differ |
| An `extras` key named as a column that an `order` or a lateral reads, in a cut page | the table's column | 42702, ambiguous |
| A system column of the parent in a lateral, `"films".ctid` | read | 42703 |
| `select('app.films', …)` with no `alias`, and `"app"."films"."id"` by hand in a lateral | read | 42P01; `parent('id')` works |
| `columns` and a lateral, for a role granted those columns alone | read | 42501: the page reads every column |
| An error in a lateral, for a row outside the page | may be raised | not raised |
| A volatile `order`, such as `random()`, with a lateral | evaluated once | evaluated twice: a random page, in another random order |
| A nested read with `columns`, stored as text | `{"id" : 1}` | `{"id":1}` |

- Each ships with its migration entry in English and French (note [019](./019-one-behaviour.md) § 1).
- The 42702 of a plain `order: { by: 'year' }` can be avoided: the code sees both keys, and can keep today's form. The prototype does not; the step would, and leave only those inside a `sql` fragment or a `parent()`.
- `columns` gains: more than 50 keys run, where `json_build_object` refuses them.

## 5. Options weighed

| Option | For | Against |
|---|---|---|
| **A. Page first and `columns` as a row, in 9.0** (proposed) | every gain of § 3; one behaviour | a major; § 4 |
| B. Only the form with no lateral, in a minor | 528 → 4.6 ms without the breaks of § 4 that need a lateral | the text still changes; nothing for an `offset` with laterals, the largest loss |
| C. An option | no break | note 019 § 1: an option names its exit, so 9.0 all the same |
| D. Laterals as scalar subqueries | the parent row stays in scope | 45 against 17 ms for 50 of 125,000 rows; no `"lateral_<key>".result` to sort by |
| E. Nothing, and document the `sql` form | no work | the cheapest SQL is left to each caller, against principle 6 |
| F. A core in Rust | — | building and compiling a `selectOne()` is about 3 µs of a 46 to 65 µs local round trip; Postgres does the rest |

An outside review by Gemini 4 Neon agrees with A in a major and rejects D and F. Its objections on parallel plans and nested `selectOne()` did not show in the measures. Its points on a volatile `order`, and on errors outside the page, are in § 4.

## 6. Points for the owner

1. **The choice**: A, in 9.0.
2. **A lateral's result named in a fragment**: the prototype looks for `lateral_` or `result` in the compiled fragment, and keeps today's form when it finds one. The SQL then depends on what the fragment says, so `website/lateral.md` must state the rule. Without it, the sorts and filters that page documents fail. Proposed: keep it.
3. **What else 9.0 takes**: [#1039](https://github.com/AlexandreDemartin/pgcast/issues/1039) and [#1052](https://github.com/AlexandreDemartin/pgcast/issues/1052) wait for a major too. Proposed: take both, so that users migrate once.

## What follows

If A is accepted, two `high` steps, each with its `bench:runtime` scenarios and migration entries: the page first, then `columns` as a row. Documenting `pg`'s pipeline mode is independent: 10 reads sent together on one client went from 27 to 3.7 ms with 2 ms of simulated latency.
