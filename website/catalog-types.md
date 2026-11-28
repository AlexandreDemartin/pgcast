# The catalog

Every type pgcast gives you is read from your database; none is written by hand. This page is about how that works: what the generator asks Postgres, why each table comes out as five types rather than one, and how the type of a query's result follows the options you give it.
{.lede}

<AtAGlance>

- The generator reads your database's catalog and writes `zapatos/schema.d.ts`; your code is checked against that file alone.
- Each table comes out five times, once per context a value travels in: `Selectable`, `JSONSelectable`, `Whereable`, `Insertable`, `Updatable`.
- A shortcut's result is JSON that Postgres builds, and its type is worked out from the call, never declared.

</AtAGlance>

## Postgres describes itself

A Postgres database knows its own shape, and keeps it in its catalog: the system tables of `pg_catalog`, and the standard views of `information_schema` built over them.

When you run `npx pgcast`, the generator asks those tables a handful of questions for each schema, and writes the answers down as TypeScript in `zapatos/schema.d.ts`. It doesn't connect again: from then on, your code is checked against that file alone.

<CatalogFlow />

| It reads | From | It becomes |
|---|---|---|
| each relation, its kind, and whether it takes an `INSERT` | `information_schema.tables`, `pg_matviews` | a namespace per table, view, foreign table or materialised view |
| each column's type, or its domain and the domain's base type | `information_schema.columns`; `pg_attribute` and `pg_type` for a materialised view | the column's TypeScript type, once per context ([below](#one-column-five-types)) |
| whether the column may be `NULL` | `is_nullable`; `attnotnull` for a materialised view | `\| null`, and optional in `Insertable` |
| its default, identity or generated value | `column_default`, `identity_generation`, `is_generated` | optional in `Insertable`; a `GENERATED ALWAYS` column is left out of `Insertable` and `Updatable` |
| its `COMMENT ON COLUMN` | `pg_description` | the JSDoc your editor shows for the column, with its Postgres type and default |
| each enum and its labels | `pg_enum` | a union of strings, and the tuple `every.<name>` |
| each unique index, and the constraint it belongs to | `pg_indexes`, `pg_namespace`, `pg_class`, `pg_index`, `pg_constraint` | `UniqueIndex`, the names [`constraint()`](/insert#constraint) takes |
| with [`constraintNames`](/generator#generate.constraintNames), each relation's primary key, unique, foreign key, check and exclusion constraint names, and its unique index names | `pg_constraint` and the unique indexes above | the relation's `Constraint` type |
| each domain over `text`, its `CHECK` and its `COMMENT ON DOMAIN`, from 8.0.0, and through 7.x with [`domainsTypedAsUnions`](/generator#generate.domainsTypedAsUnions) | `pg_type`, `pg_constraint`, `pg_description` | the union of the values the `CHECK` lists, and the tuple `every.<name>` |

The generator reads each enum in its own schema, and the first label of `every.crew_job` is `director`, as in `CREATE TYPE crew_job`: the 7.0 defaults, and from 8.0 the only behaviour. See [`typeEnumsAcrossSchemas`](/generator#generate.typeEnumsAcrossSchemas) and [`enumOrder`](/generator#generate.enumOrder).

To watch the queries themselves, set [`debugListener`](/generator#generate.debugListener). A domain, such as `seat_label`, and a type the generator has no mapping for, such as `point`, each get a placeholder in `zapatos/custom/`, yours to fill in ([Custom types](/custom-types)).

And what the catalog can't see, such as a column a trigger fills in, you say in the config: [`columnOptions`](/generator#generate.columnOptions) leaves it out of `Insertable` or `Updatable`, or makes it optional in `Insertable`.

### What the generator doesn't read

The generator reads names, types, nullability and defaults. Postgres also keeps each foreign key and `CHECK` constraint, in `pg_constraint`, but Zapatos 6.6.1 never read that table, nor the SQL inside views and functions. pgcast reads it to tell a unique index that `ON CONFLICT ON CONSTRAINT` takes from one it refuses ([`uniqueIndexConstraintsOnly`](/generator#generate.uniqueIndexConstraintsOnly)); the values a domain's `CHECK` lists ([domains of values](/generator#generate.domainsTypedAsUnions)); and, with [`constraintNames`](/generator#generate.constraintNames), the names the table above lists.

So `ratings.stars`, `CHECK (stars BETWEEN 1 AND 5)`, is a `number`; a `seat_label` matching `'^[A-Z][0-9]{1,2}$'` is a `string`; and nothing tells TypeScript that `films.studio_id` points at a studio.

A view is typed as Postgres reports it, and Postgres reports every column of a view as nullable, whatever the tables underneath say, unless its type is a `NOT NULL` domain.

A view of the `id` and `title` of `films` types both as `| null`, and gets an `Insertable` with every column optional, since Postgres can write through it. A view over a join, which it can't write through, gets an `Insertable` and an `Updatable` that take nothing (`[key: string]: never`).

```sql
CREATE VIEW film_titles AS SELECT id, title FROM films;
```

```ts
// zapatos/schema.d.ts, its JSDoc left out
export namespace film_titles {
  export type Table = 'film_titles';
  export interface Selectable {
    id: number | null;
    title: string | null;
  }
  …
}
```

A materialised view keeps no `NOT NULL` at all, not even a domain's, so its columns are nullable too.

For views, pgcast keeps to what Postgres states, as Zapatos did: a nullability the database doesn't state would be a guess, and a guess is the one thing a generated type mustn't be. Some gaps in what the generator reads are known, and described here as they are today:

- `UniqueIndex` lists constraints usable with `ON CONFLICT ON CONSTRAINT … DO UPDATE`. Through 7.x, [`uniqueIndexConstraintsOnly: false`](/generator#generate.uniqueIndexConstraintsOnly) restored all of the relation's unique indexes; 8.0 removes it, and [`constraintNames`](/generator#generate.constraintNames) lists them in `Constraint`.
- A domain over `int8`, `numeric`, `bytea`, `money` or a date, or over an array of one, follows its base type in each context while its placeholder holds the generated type.
- A nested domain or an array of domains follows the innermost domain's base type if the generator recognises it. Through 7.x, [`domainsTypedByContext: false`](/generator#generate.domainsTypedByContext) restored the placeholder type in all five interfaces; 8.0 removes it.
- A column's `NOT NULL` applies to the array itself. Even with a `NOT NULL` domain as the element type, an assignment past the end, such as `a[3] = 3` on `{1}`, stores `{1,NULL,3}`. As in Zapatos 6.6.1, pgcast types `int4[] NOT NULL` as `number[]`, but `pg` reads `{1,NULL}` as `[1, null]`.
- An enum array is text in `Selectable` and a label array in shortcut JSON. [`enumArraysTypedAsText: false`](/generator#generate.enumArraysTypedAsText) suits a parser that returns an array.
- A domain over `text` whose `CHECK` lists its values, `CHECK (VALUE IN ('U', 'PG', '12'))`, is their union from 8.0.0, unless an enum or another such domain of its schema takes its TypeScript name; it stays a `string`, its placeholder's type as generated, when the `CHECK` takes another form, `VALUE ~ '^[A-Z]'` ([what it reads](/generator#generate.domainsTypedAsUnions)). Through 7.x, it was a `string` unless [`domainsTypedAsUnions`](/generator#generate.domainsTypedAsUnions) was on.
- An `interval` is a [`PostgresInterval`](/value-types#PostgresInterval) in a raw row and text in JSON. [`intervalsTypedAsObjects: false`](/generator#generate.intervalsTypedAsObjects) suits a parser that returns text.

::: info Coming
Reading more of the catalog, as a separate tool: the result types of hand-written SQL ([#62](https://github.com/AlexandreDemartin/pgcast/issues/62)).
:::

## One column, five types

A value isn't the same thing everywhere it goes. A `timestamptz` read by a plain `SELECT` reaches you as a `Date`, because `pg` parses it; read through JSON, it's a string; in a filter it may be either, or some SQL; in a new row, it may be required, or left to its default.

So the generator writes each table five times, once per context, each column typed for that context. Here are two columns of `screenings`, from the generated schema:

| Type | What it describes | `starts_at`, `timestamptz NOT NULL` | `subtitled`, a nullable `boolean` |
|---|---|---|---|
| `Selectable` | a row as `pg` returns it, from your own `sql` query | `Date` | `boolean \| null` |
| `JSONSelectable` | a row as the shortcuts return it | `TimestampTzString` | `boolean \| null` |
| `Whereable` | a filter: every key optional | `TimestampTzString \| Date` | `boolean`, never `null` |
| `Insertable` | a new row | required: `TimestampTzString \| Date` | optional: `boolean`, `null` or `DEFAULT` |
| `Updatable` | changes to a row: every key optional | `TimestampTzString \| Date` | `boolean`, `null` or `DEFAULT` |

Wherever a value goes in, it may also be a [`param()`](/sql-template#param) or a [`sql`](/sql-template#sql) fragment, and in a filter a [`parent()`](/sql-template#parent) column.

A `Whereable` refuses `null` because `"subtitled" = NULL` is never true in SQL. Given one anyway (the type lets it through when `strictNullChecks` is off), the filter compiles to `"subtitled" = $1`<!-- probe: db.sql`${{ subtitled: null }}` -->, with `null` as `$1`, and finds nothing. [`conditions.isNull`](/conditions#conditions.isNull) writes the `IS NULL`<!-- probe: db.sql`${{ subtitled: db.conditions.isNull }}` --> you meant.

The first does not compile (TS2322, with `strict` on); the second is the filter you meant:

```ts twoslash
// @errors: 2322
import * as db from 'zapatos/db';
// ---cut---
db.select('screenings', { subtitled: null });
db.select('screenings', { subtitled: db.conditions.isNull });
```

The `seat_label` domain is a string in all five interfaces. For a domain over `bigint`, the generator [types by context](/generator#generate.domainsTypedByContext): it keeps the string from `pg` in `Selectable` and gives a number in `JSONSelectable` with the default JSON parser. With `customJSONParsingForLargeNumbers: true` and the matching parser, narrow `number | db.Int8String` first. Editing the placeholder to another type gives the column that type in all five interfaces.

The same row, asked for twice, shows the first two side by side:

<<< ./examples/plain/catalog_types_contexts.ts{ts twoslash}

In a session whose `TimeZone` is `UTC`, the first is the `Date` `2030-03-01T19:30:00.000Z`, the second the string `'2030-03-01T19:30:00+00:00'`. In the `sql` query, `s.screenings.Selectable[]` is your word for what `SELECT *` returns; the shortcut works out its own.

## Why the shortcuts return JSON

Each shortcut is one query, and Postgres builds its result itself: each row as one JSON value, with `to_json()` or `json_build_object()`, each `lateral` nested inside it, and for `select()` nested, the rows gathered into one array with `json_agg()`; on its own, `select()` sends one row per result, which `.run()` gathers.

That's how `select()` brings back films with their cast already in place, in one round trip, with nothing to assemble in JavaScript afterwards.

The price is that every value travels as JSON, and JSON has no dates, no bytes and one kind of number. `JSONSelectable` says what arrives instead:

- a date or a time, as the ISO 8601 string `to_json()` writes; a `timestamptz` with the session's offset, `+00:00` in `UTC` and `+05:30` in `Asia/Kolkata`;
- a `bytea`, as its hex string (with the default `bytea_output`), `'\xdeadbeef'`, where `pg` gives a `Buffer`;
- an `int8` or a `numeric`, as a JSON number, where `pg` gives a string. A large one loses precision as `JSON.parse()` reads it: the `int8` `9007199254740993` arrives as `9007199254740992`. The generator warns when a schema has such columns, and [`customJSONParsingForLargeNumbers`](/generator#generate.customJSONParsingForLargeNumbers) types them for a parser that keeps them whole.

Zapatos returned JSON from every shortcut that returns rows, even those that could do without it, "in the interests of consistency", as its docs put it: one shortcut's row is the same type as another's.

And it typed the strings rather than converting them behind your back: [`TimestampTzString`](/value-types#TimestampTzString) and its siblings check a string's shape, and [`toDate()`](/value-types#toDate) turns one into a `Date` when you choose to, saying in which time zone to read a string that carries none ([Dates and times](/value-types#dates-and-times)).

## How a result type follows the query

A shortcut's result type is never declared: TypeScript works it out from the call.

- The table gives its `JSONSelectable`.
- `columns` keeps only those keys, as `returning` does for [`insert()` and the other writes](/insert#insert-options).
- Each `extras` key adds the type of its column, or of its `sql` fragment.
- Each `lateral` key adds the result type of its subquery, worked out the same way, one level down. A `lateral` given as [one subquery](/lateral#keep-only-the-far-side) replaces the row with its result instead.

Then the shortcut sets the shape: an array for `select()`, the row or `undefined` for `selectOne()`, the row for `selectExactlyOne()`, a number for `count()`. Hover `films` to see what came of this one:

<CastPanel example="catalog_types_result">

<<< ./examples/catalog_types_result.ts{ts twoslash}

</CastPanel>

Three things in that type are worth a closer look:

- **`studio` may be `null`, not `undefined`.** `selectOne()` can find nothing, and in a nested query nothing is JSON's `null`, so the type turns the `undefined` into `null`.
- **`hours` is a `number` because you said so.** A `sql` fragment's type is its second type argument, here `number`, and pgcast doesn't parse your SQL to check it ([Type arguments](/sql-template#type-arguments)). `year`, a column, takes its type from the schema.
- **`roles` is a `number`**, the type of `count()`, though Postgres counts in `int8`: like Zapatos, pgcast assumes no count comes near `Number.MAX_SAFE_INTEGER`.

Here `studio` is never missing, as `films.studio_id` is `NOT NULL REFERENCES studios`; but the generator doesn't infer a join or its nullability from a foreign key, so say so yourself with `selectExactlyOne()`, and `studio` loses its `| null`. Zapatos's docs list this among their limitations; [Add the row it points to](/lateral#add-the-row-it-points-to) says when a key rules the missing row out.

All of this needs `strictNullChecks`, or `strict`. Without it, `columns`, `extras`, `lateral` and `returning` leave the type at the table's full `JSONSelectable`, and `films[0].studio` doesn't compile ([`select()` options](/select#options)).

## What pgcast kept, and what it changes

The generator is Zapatos 6.6.1's, its version canary still at 104 ([`SchemaVersionCanary`](/generated-files#SchemaVersionCanary)). Its fixes change `schema.d.ts` where 6.6.1's was wrong: a table's `UniqueIndex` lists only its own unique indexes, each line of a multi-line column comment gets its `*`, and each column of an `Insertable` takes `db.SQLFragment<any>`, a `sql` fragment whose result is typed, where 6.6.1 wrote `db.SQLFragment` ([changelog](/changelog)).

What pgcast changes on the way in is in the run-time library, not in the generated types. [`raw()`](/sql-template#raw), [`cols()`](/sql-template#cols) and [`vals()`](/sql-template#vals) no longer type-check as a value of a `Whereable`, `Insertable` or `Updatable`, where 6.6.1 took them for a `Parameter`, an object of the same shape (`{ value }`).

From 7.0, writes treat an `undefined` value as a missing key, and from 8.0 always. See [`undefinedMeansMissing`](/runtime-config#Config.undefinedMeansMissing) ([An `undefined` value](/insert#undefined-values)). Through 7.x, `typeEnumsAcrossSchemas: false` and `enumOrder: 'alphabetical'` looked up enums in the relation's schema and sorted their labels alphabetically, as in pgcast 6.x; 8.0 removes both ([Versions](/versions)).

What pgcast refuses is a second source of truth: a model class, a schema written in TypeScript, a type declared beside the table it describes. The database has the last word, and the cost is a habit: run the generator again after each migration, and let TypeScript point at the queries that no longer fit ([First query](/first-query#when-the-schema-changes)).

## Further reading

- The entries this page talks about: [`select()` options](/select#options), [`JSONOnlyColsForTable`](/select#JSONOnlyColsForTable), [`ExtrasResult`](/select#ExtrasResult), [`LateralResult`](/select#LateralResult), [`RunResultForSQLFragment`](/sql-template#RunResultForSQLFragment), the [value types](/value-types).
- The generator, its options and the files it writes: [Generator](/generator).
- Filling in a placeholder: [Custom types](/custom-types).
