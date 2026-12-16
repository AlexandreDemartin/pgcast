# pgcast

**The Postgres you know, with the full power of TypeScript.**

Maintained by [Alexandre Demartin](https://github.com/AlexandreDemartin)

[![npm](https://img.shields.io/npm/v/@pgcast/pgcast.svg)](https://www.npmjs.com/package/@pgcast/pgcast)
[![CI](https://github.com/AlexandreDemartin/pgcast/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/AlexandreDemartin/pgcast/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](https://github.com/AlexandreDemartin/pgcast/blob/master/LICENCE)

> **Status:** published on npm as [`@pgcast/pgcast`](https://www.npmjs.com/package/@pgcast/pgcast), each release and its security fixes in the [changelog](https://pgcast.dev/changelog).

## Why pgcast

- **Postgres is the source of the types.** The codegen reads the catalog and writes them; none is written by hand. No ORM, no models, no hidden state: you stay in full control.
- **SQL you can read.** Each shortcut compiles to one predictable query, and the `sql` template is always there: the SQL you write is the SQL that runs.
- **Values are parameters, and names cannot break out.** Every value is sent as `$1`, `$2`, …; a table, column or key that may come from outside is quoted with its `"` doubled.
- **Fast by construction.** Each shortcut writes the cheapest SQL Postgres offers for the same result and the same types, and each gain is measured, not assumed ([Performance](https://pgcast.dev/performance)).

The goal is the last mile: the conditions Postgres offers and raw SQL each get a typed form, so that real code never has to fall back on `db.raw`, hand-written row types or casts. Foreign-key joins have theirs: a [lateral](https://pgcast.dev/lateral), its parent column checked by `db.parent<s.films.Column>('id')`. A function stays a `sql` fragment, its result's type written by hand ([Call a Postgres function](https://pgcast.dev/raw-sql#call-a-postgres-function)), and a CTE goes before a shortcut through `db.withCTEs()` ([Put a CTE before a shortcut](https://pgcast.dev/raw-sql#put-a-cte-before-a-shortcut)).

## At a glance

A film and its cast: the `films` and `roles` tables, where `roles.film_id` references `films.id`. The TypeScript you write:

```typescript
import * as db from 'pgcast/db';
import pool from './pgPool';

const films = await db.select('films', db.all, {
  lateral: {
    cast: db.select('roles', { film_id: db.parent('id') }, {
      order: { by: 'billing', direction: 'ASC' },
    }),
  },
}).run(pool);
```

It imports `pgcast/db`, with pgcast installed under the `pgcast` alias ([Install](#install)). A project switching from Zapatos keeps the `zapatos` alias and its `zapatos/*` imports, with `moduleNames: 'zapatos'` from 8.0.

The SQL it runs, in one round trip:

```sql
SELECT to_json("row_films".*) AS result
FROM (
  SELECT "films".*, "lateral_cast".result AS "cast"
  FROM "films"
  LEFT JOIN LATERAL (
    SELECT coalesce(json_agg(result), '[]') AS result
    FROM (
      SELECT to_json("roles".*) AS result
      FROM "roles"
      WHERE ("film_id" = "films"."id")
      ORDER BY "billing" ASC
    ) AS "sq_roles"
  ) AS "lateral_cast" ON true
) AS "row_films"
-- values: []
```

The type you get, with no annotation (`s` is `pgcast/schema`, the generated module):

```typescript
const films: (s.films.JSONSelectable & { cast: s.roles.JSONSelectable[] })[]
// s.films.JSONSelectable is { genres: string[]; id: number; release_year: number;
//   runtime_minutes: number; studio_id: number; tagline: string | null; title: string }
```

## Install

- `pg` is required. From 7.0, projects that check types must [declare any missing dev dependencies](https://pgcast.dev/install#requirements) (`typescript` 4.1 or later and `@types/pg`). pgcast still reads `zapatosconfig.json`.
- From 6.7.0, a new project installs pgcast under its own name, `npm install pgcast@npm:@pgcast/pgcast pg` (`pnpm add pgcast@npm:@pgcast/pgcast pg`, `yarn add pgcast@npm:@pgcast/pgcast@^8 pg`, `bun add pgcast@npm:@pgcast/pgcast@^8 pg`), and imports `pgcast/db` and `pgcast/schema`, the generator's default from 8.0.0; through 7.x, it set [`moduleNames: 'pgcast'`](https://pgcast.dev/generator#generate.moduleNames) in `pgcastconfig.json` ([decision 002](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/002-module-names.md)). 6.6.2 ignores the option and the file. Installed as plain `@pgcast/pgcast`, neither name resolves.
- From 6.8.0, `npx pgcast --check` compares the files the generator would write with yours and writes nothing, for CI: it exits with code 1 if one differs or is missing ([`--check`](https://pgcast.dev/generator#check)).

Coming from Zapatos 6.6.1, pgcast 6.x or 7.x? Follow the [migration guides](https://pgcast.dev/switching).

## What's new

- What pgcast adds, one line each, with its version: [What's new](https://pgcast.dev/whats-new).
- Each release and its fixes, with the calls a fix changes and what to write instead: the [changelog](https://pgcast.dev/changelog).
- The security holes closed, each with its advisory: [fixes by release](https://pgcast.dev/security#fixes-by-release).
- From one major to the next: the [migration guides](https://pgcast.dev/switching).
- What the characterisation of Zapatos 6.6.1 found, and what became of each finding: [its report](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/CHARACTERISATION-REPORT.md).

## Versions

- Compatibility is best effort: a minor or a patch keeps what working code relies on, bar the fixes of [decision 003](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/003-fixes-and-deprecation.md); a major may change behaviour, SQL text or types when that buys better performance or typing, and comes with a migration guide in English and French. The types stay derived from the database ([decision 019](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/019-one-behaviour.md)).
- **8.0** keeps one behaviour per option, the best ([decision 019](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/019-one-behaviour.md)): it removes the 7.x old values, `rejectOnQueryError: false` included, and makes [`shortcutsUseJson`](https://pgcast.dev/switching#from-8-0-shortcutsUseJson), [`topLevelSelectAsRows`](https://pgcast.dev/switching#from-8-0-topLevelSelectAsRows) and the generator's [`valuesTypedAsAliases`](https://pgcast.dev/generator#generate.valuesTypedAsAliases) and `domainsTypedAsUnions` the only behaviour; `selectExactlyOneChecksForSecondRow` goes, `selectExactlyOne()` always `LIMIT 1`. A removed key throws, unless set to the value 8.0 always behaves as, `null` or `undefined` ([8.0 migration](https://pgcast.dev/switching#from-8-0)). `enumArraysTypedAsText` and `intervalsTypedAsObjects` stay, as they say how your `pg` parses, and so does the generator's addition `constraintNames`, off by default.
- **6.x** and **7.0**, their opt-ins, their defaults and their warnings: [Versions](https://pgcast.dev/versions).
- Releases follow the [milestones](https://github.com/AlexandreDemartin/pgcast/milestones).

## Documentation

pgcast's documentation, in English and French: <https://pgcast.dev/>, built from `master`. A tutorial, a reference with an entry for every export of `pgcast/db` and every option, how-to guides, recipes and explanations.

## Roadmap

The plan lives in GitHub issues: one [epic](https://github.com/AlexandreDemartin/pgcast/issues?q=label%3A%22type%3A%20epic%22) per chapter, one sub-issue per step, each closed by its pull request. Steps come in order of how much of the last mile they cover, their value for their risk, and what they depend on.

1. Done: [Fix what the characterisation found](https://github.com/AlexandreDemartin/pgcast/issues/18): the surprises of 6.6.1, fixed outright, behind an opt-in, or documented.
2. Done: [Type the schema and the conditions real code writes by hand](https://github.com/AlexandreDemartin/pgcast/issues/19): `--check`, conditions, domains.
3. Done: [Run on any driver, with savepoints, RLS context and cursors](https://github.com/AlexandreDemartin/pgcast/issues/20).
4. Done: [Infer the types of raw SQL](https://github.com/AlexandreDemartin/pgcast/issues/21).
5. Done: [Give pgcast its own documentation](https://github.com/AlexandreDemartin/pgcast/issues/85), alongside the others: a site in the spirit of Zapatos's docs, then docs that move with the code.
6. Done: [Make the opt-in fixes the default (7.0)](https://github.com/AlexandreDemartin/pgcast/issues/766).
7. Done: [Ready pgcast for its first users](https://github.com/AlexandreDemartin/pgcast/issues/850).
8. Done: [Publish the fixes made since 7.1.0](https://github.com/AlexandreDemartin/pgcast/issues/875).
9. Done: [Show what pgcast can do in its docs](https://github.com/AlexandreDemartin/pgcast/issues/891).
10. Done: [Keep type-checking cheap on large schemas](https://github.com/AlexandreDemartin/pgcast/issues/919).
11. Done: [Make large and nested reads and writes cheap, with the same types](https://github.com/AlexandreDemartin/pgcast/issues/942).
12. Done: [Ship 8.0 with one behaviour per option, the best](https://github.com/AlexandreDemartin/pgcast/issues/963).
13. [Make paged reads cheap: cut the page first, build its JSON after](https://github.com/AlexandreDemartin/pgcast/issues/1064).

## Credits

- pgcast started as a fork of [Zapatos](https://github.com/jawj/zapatos) 6.6.1, created by [George MacKerron](https://github.com/jawj). Zapatos is his work: its design, its code and its documentation. pgcast keeps his copyright, his module names and his voice.
- pgcast continues Zapatos's version numbers: 6.6.2 follows Zapatos 6.6.1.
- **6.x** is a drop-in replacement for Zapatos 6.6.1: the opt-ins stay off.
- Fixes made upstream are brought over when they apply; fixes found here, the security ones first, are offered upstream.
- Maintainer: [Alexandre Demartin](https://github.com/AlexandreDemartin).

## Contributing and security

- How to contribute: [CONTRIBUTING.md](https://github.com/AlexandreDemartin/pgcast/blob/master/CONTRIBUTING.md).
- To report a vulnerability, never a public issue: [Report a flaw](https://pgcast.dev/security#report-a-flaw).

## Development

```bash
npm ci
npm run lint && npm run typecheck && npm test && npm run test:types && npm run build
```

Contributor and agent guidelines: [AGENTS.md](https://github.com/AlexandreDemartin/pgcast/blob/master/AGENTS.md).

## Licence

MIT. Copyright © 2020 - 2025 George MacKerron (Zapatos); fork copyright © 2026 Alexandre Demartin. See [LICENCE](https://github.com/AlexandreDemartin/pgcast/blob/master/LICENCE).
