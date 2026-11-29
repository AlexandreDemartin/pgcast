# SQL template

`sql` is the tagged template every query in pgcast is built from, the shortcuts included. This page lists what it takes, what each interpolation compiles to, and the `SQLFragment` it returns.
{.lede}

## `sql` {#sql}

```ts
db.sql<
  Interpolations = db.SQL,
  RunResult = pg.QueryResult['rows'],
  Constraint = never,
>`…`: SQLFragment<RunResult, Constraint>
```

Returns a [`SQLFragment`](#SQLFragment): the literal parts as you wrote them, each interpolation compiled as below, every value a numbered parameter. Nothing is sent until [`run()`](#run).

<CastPanel example="sql_template">

<<< ./examples/sql_template.ts{ts twoslash}

</CastPanel>

### Type arguments

| Argument | Default | What it sets |
|---|---|---|
| `Interpolations` | [`db.SQL`](#SQL): every table and column of the schema | what may be interpolated; `s.films.SQL` allows only the names of `films`, and `cols()` / `vals()` of any value |
| `RunResult` | `pg.QueryResult['rows']` (`any[]`) | what `run()` resolves to, and the type of the fragment as a `lateral` or `extras` value: without it, that key is `any`, with no error |
| `Constraint` | `never` | the value type a condition compares with; set by [`conditions`](/conditions#conditions), checked by a Whereable. You rarely give it. |

`RunResult` is not checked against the SQL: it is your word for what comes back. The shortcuts set it for you.

Written inline as a value of a shortcut's `where`, or of `update()`'s values, a fragment takes its `Constraint` from every table and view with a column of that name: TypeScript infers it before it knows the table. Where their types differ, the valid fragment fails to compile (TS2322): an `id` that is an `int4` here and a `uuid` there, or an enum here and another enum there; in `update()`, a view of `films`, whose `title` is nullable, makes `` { title: db.sql`upper(${db.self})` } `` fail. Give it a type argument, `` db.sql<db.SQL>`upper(${db.self})` ``, or declare it first.

A name outside `Interpolations` does not compile:

```ts twoslash
// @errors: 2345
import * as db from 'pgcast/db';
import type * as s from 'pgcast/schema';
// ---cut---
db.sql<s.films.SQL>`SELECT ${'name'} FROM ${'films'}`;
```

### Interpolations

Each value between `${…}` compiles by what it is. The SQL is the built library's `.compile()`.

| Value | Compiles to | Entry |
|---|---|---|
| a string | a quoted name: `'films'` → `"films"`<!-- probe: db.sql`${'films'}` -->, `'public.films'` → `"public"."films"`<!-- probe: db.sql`${'public.films'}` --> | [Identifiers](#identifiers) |
| `param(x, cast?)` | `$1`<!-- probe: db.sql`${db.param('x')}` -->, or `CAST($1 AS "timestamptz")`<!-- probe: db.sql`${db.param('x', 'timestamptz')}` -->; `x` in the values | [`param()`](#param) |
| `raw(s)` | `s`, as it is | [`raw()`](#raw) |
| `cols(o)` / `cols(a)` | the object's keys, sorted, or the array's items, quoted: `"film_id", "tag"`<!-- probe: db.sql`${db.cols({ tag: 'x', film_id: 1 })}` --> | [`cols()`](#cols) |
| `vals(o)` / `vals(a)` | the values, in the order of `cols(o)`, or the array's: `$1, $2`<!-- probe: db.sql`${db.vals({ tag: 'x', film_id: 1 })}` --> | [`vals()`](#vals) |
| any other object | a Whereable, the way to write a condition, typed by column: `("studio_id" = $1)`<!-- probe: db.sql`${{ studio_id: 1000 }}` -->, from its own enumerable keys, plain or not; `{}` → `TRUE`<!-- probe: db.sql`${{}}` -->; a built-in object, such as a `Date`, throws | [Whereable objects](#whereable) |
| `self` | the current column, in a Whereable's fragment value | [`self`](#self) |
| `parent(c?)` | the column of the parent query: `"studios"."id"`<!-- probe: db.select('studios', db.all, { lateral: { films: db.select('films', { studio_id: db.parent('id') }) } }) --> | [`parent()`](#parent) |
| `Default` | `DEFAULT`<!-- probe: db.sql`${db.Default}` --> | [`Default`](#Default) |
| a `sql` fragment | its own SQL, its parameters numbered on | [Nested fragments](#nested-fragments) |
| an array | each item in turn, nothing between; `[]` → nothing | [Arrays](#arrays) |

Anything else throws while compiling, so `run()` rejects before any query, and the type refuses it (`null` and `undefined` only with `strictNullChecks`): a number or a boolean (`Alien object while interpolating SQL: 42`<!-- message -->), `undefined`, a symbol such as [`all`](#all), and `null`: "Interpolating `null` has no meaning in SQL: for a `NULL` value, interpolate `db.param(null)`…"<!-- message -->. Zapatos 6.6.1 threw a `TypeError` on `null`.

The global object, which the type lets through, throws too: "Did you use `self` (the global object) where you meant `db.self` (the Zapatos value)?…"<!-- message -->.

## Identifiers {#identifiers}

An interpolated string is a table or column name. It is double-quoted, so its case is kept and a keyword is a name, and split on `.`. It can never close its quotes:

| String | Compiles to | |
|---|---|---|
| `'films'` | `"films"`<!-- probe: db.sql`${'films'}` --> | |
| `'public.films'` | `"public"."films"`<!-- probe: db.sql`${'public.films'}` --> | split on `.` |
| `'a"b'` | `"a""b"`<!-- probe: db.sql`${'a"b'}` --> | a `"` is doubled, as `quote_ident` does |
| `'a""b'` | `"a""b"`<!-- probe: db.sql`${'a""b'}` --> | already escaped by hand: as it is |
| `'"Films"."title"'` | `"Films"."title"`<!-- probe: db.sql`${'"Films"."title"'}` --> | already a well-formed quoted name: as it is |
| `'"films".title."x"'` | `"films".title."x"`<!-- probe: db.sql`${'"films".title."x"'}` --> | well-formed, ending with a quoted part: as it is |
| `'"films".title'` | `"""films"""."title"`<!-- probe: db.sql`${'"films".title'}` --> | not well-formed, as it ends unquoted: each `"` doubled, split on `.` |
| `'"a" \|\| "b"'` | `"""a"" \|\| ""b"""`<!-- probe: db.sql`${'"a" \x7c\x7c "b"'}` --> | not well-formed: one name |

- Well-formed: a quoted identifier, then quoted, `U&` quoted or unquoted ones after each `.`, with or without spaces around it, the last one quoted.
- The cost: a real column named `a""b` compiles to `"a""b"`<!-- probe: db.sql`${'a""b'}` -->, the column `a"b`.
- Zapatos 6.6.1 wrapped the string in `"` without escaping, and wrote as it is any string that started and ended with `"`: a name could splice SQL around it. The generated `Table` and `Column` types already refused such names; the why is in [Security](/security).

Interpolate names rather than writing them in the literal: they are type-checked, and they follow the schema when you regenerate it.

## `param()` {#param}

```ts
db.param<T>(value: T, cast?: boolean | string): Parameter<T>
```

A numbered parameter: `$1`, `$2`…, numbered across the whole query, and `value` at that place in the values. The value never enters the SQL text. It takes any value: for a condition on a column, a [Whereable](#whereable) is the typed form, `{ release_year: db.conditions.lt(2000) }`<!-- tsc: db.sql`${…}` -->.

<CastPanel example="sql_param">

<<< ./examples/sql_param.ts{ts twoslash}

</CastPanel>

The last two rows apply when [`castArrayParamsToJson`](/runtime-config#Config.castArrayParamsToJson) or [`castObjectParamsToJson`](/runtime-config#Config.castObjectParamsToJson) is on; both are off by default.

| `cast` | Compiles to | Value sent |
|---|---|---|
| none | `$1`<!-- probe: db.sql`${db.param('x')}` --> | `value`, as `pg` serialises it |
| `'timestamptz'` | `CAST($1 AS "timestamptz")`<!-- probe: db.sql`${db.param('x', 'timestamptz')}` --> | `value` |
| `'pg_catalog"."text'` | `CAST($1 AS "pg_catalog"."text")`<!-- probe: db.sql`${db.param('x', 'pg_catalog"."text')}` --> | `value` |
| `'public.crew_job'`, `'int4[]'` | `CAST($1 AS "public"."crew_job")`<!-- probe: db.sql`${db.param('x', 'public.crew_job')}` -->, `CAST($1 AS "int4"[])`<!-- probe: db.sql`${db.param([1], 'int4[]')}` --> | `value` |
| `true` | `CAST($1 AS "json")`<!-- probe: db.sql`${db.param([1], true)}` --> for an array or a plain object; `$1`<!-- probe: db.sql`${db.param('x', true)}` --> otherwise | `JSON.stringify(value)`; otherwise `value` |
| `false` | `$1`<!-- probe: db.sql`${db.param([1], false)}` --> | `value`, never as JSON |
| none, for an array with `castArrayParamsToJson` on, or a plain object with `castObjectParamsToJson` on | `CAST($1 AS "json")`<!-- probe: (db.setConfig({ castArrayParamsToJson: true }), db.sql`${db.param([1, 2])}`) --> | `JSON.stringify(value)` |
| a string, for an array or a plain object under its option | the cast, as above: `CAST($1 AS "jsonb")`<!-- probe: (db.setConfig({ castArrayParamsToJson: true }), db.sql`${db.param([1, 2], 'jsonb')}`) --> | `JSON.stringify(value)`; under `castArrayParamsToJson`, an array whose cast ends with `[]` or `[n]`, `CAST($1 AS "int4"[])`<!-- probe: (db.setConfig({ castArrayParamsToJson: true }), db.sql`${db.param([1, 2], 'int4[]')}`) -->, sends `value` |

- A string `cast` without a `"` is split on `.`, each part quoted; array bounds at its end, `[]` or `[n]`, follow the quotes: `'public.crew_job[]'` gives `CAST($1 AS "public"."crew_job"[])`<!-- probe: db.sql`${db.param(['writer'], 'public.crew_job[]')}` -->.
- With a `"`, it is written as `"cast"` if that is well-formed (quoted parts joined by `.`), or as it is if it is already quoted that way: a type whose own name holds a `.` is `'"crew.job"'`, as `'crew.job'` is type `job` in schema `crew`.
- Any other string with a `"` is one quoted name, any `"` doubled, so it cannot close its quotes: `'int4") || (SELECT 1) || ("int4'` gives `CAST($1 AS "int4"") || (SELECT 1) || (""int4")`<!-- probe: db.sql`${db.param(1, 'int4") || (SELECT 1) || ("int4')}` -->, a type that does not exist.
- Zapatos 6.6.1 wrote any `cast` as it is between quotes, so `'public.crew_job'` and `'int4[]'` named types that do not exist.
- Each part stays quoted, so a name only the SQL grammar knows is no type here: `'int'`, `'double precision'`, `'varchar(10)'` fail (42704). Give the type's own name (`'int4'`, `'float8'`, `'timestamptz'`), or write the cast in `sql`: `` db.sql`CAST(${db.param(x)} AS varchar(10))` ``.
- Without a `"`, a part left empty throws while compiling, so `.run()` rejects with a plain `Error` before any query: `''`, `'[]'`, `'public.'` and `'.crew_job'` would give `""`, which Postgres refuses (42601). The error names the cast and the name it gives: "param() cast '…' gives an empty name, …, which Postgres refuses: name each part of the type, as in 'int4' or 'public.mood', or leave the cast out"<!-- message -->. Zapatos 6.6.1 sent them, and Postgres refused them too, except where 6.6.1 dropped the cast: for `"json"` under `castArrayParamsToJson` or `castObjectParamsToJson`, and as a Whereable value.
- Under `castArrayParamsToJson` or `castObjectParamsToJson`, a string cast is the type written, and the value stays the JSON text the option sends (the last row of the table): `param({ a: 1 }, 'jsonb')` reaches `=` and `@>` on a `jsonb` column.
- Under `castArrayParamsToJson`, an array whose cast ends with `[]` or `[n]` goes as an array: `'_int4'` and a domain over an array still send JSON, which Postgres refuses as an array (22P02).
- Zapatos 6.6.1 dropped a string cast under either option for `CAST($1 AS "json")` ([#36](https://github.com/AlexandreDemartin/pgcast/issues/36)), so a cast that names another type than its target now applies: `param(arr, 'int4[]')` into a `json` column is refused (42804), into a `text` column stores `{1,2}` for `[1,2]`.
- Without a cast, `castArrayParamsToJson` makes `` db.sql`${db.param(ids)}::int4[]` `` `CAST($1 AS "json")::int4[]`<!-- probe: (db.setConfig({ castArrayParamsToJson: true }), db.sql`${db.param([1])}::int4[]`) -->, which Postgres rejects (42846): write `db.param(ids, 'int4[]')`, or pass `false`, which keeps the value out of JSON under either option: `$1::int4[]`<!-- probe: db.sql`${db.param([1], false)}::int4[]` -->.
- As a Whereable value or in `vals([…])` (so in [`isIn()`](/conditions#conditions.isIn)), a `Parameter` compiles as it is, with its cast: `{ title: db.param('x', 'text') }` gives `("title" = CAST($1 AS "text"))`<!-- probe: db.sql`${{ title: db.param('x', 'text') }}` -->. Zapatos 6.6.1 wrapped it in a second parameter, sent as JSON (`'{"value":"x","cast":"text"}'`).
- The types check a `Parameter` by its shape, as in Zapatos 6.6.1, so an object with a `value` key of the column's type passes as one, and is sent as one parameter, as JSON. With [`castObjectParamsToJson`](/runtime-config#Config.castObjectParamsToJson) off, the default, `{ runtime_minutes: { value: 3 } }` gives `("runtime_minutes" = $1)`<!-- probe: db.sql`${{ runtime_minutes: { value: 3 } }}` --> with `'{"value":3}'`, which an `INTEGER` column refuses (22P02) and a text column stores as it is. Wrap a value with `param()`. An object with a `toPostgres()` method is sent through that method, as `pg` does. The same holds for a `ParentColumn`: in a filter, `{ value: 'title' }` passes where a column name does, and is sent as JSON, not as [`parent('title')`](#parent).
- With `castObjectParamsToJson` on, the same filter gives `("runtime_minutes" = CAST($1 AS "json"))`<!-- probe: (db.setConfig({ castObjectParamsToJson: true }), db.sql`${{ runtime_minutes: { value: 3 } }}`) -->, which Postgres refuses (42883), and `update()` sets `ROW(CAST($1 AS "json"))`<!-- probe: (db.setConfig({ castObjectParamsToJson: true }), db.update('films', { runtime_minutes: { value: 3 } }, { id: 1 })) -->, which an `INTEGER` column refuses (42804). An object literal with its own `toPostgres()` method is then sent as `JSON.stringify()` writes it, not through the method; a class instance still is.

### `Parameter` {#Parameter}

```ts
class Parameter<T = any> { value: T; cast?: boolean | string }
```

What `param()` returns. The generated Whereable, Insertable and Updatable types take a `Parameter<T>` of the column's type wherever they take a `T`.

## `raw()` {#raw}

```ts
db.raw(sql: string): DangerousRawString
```

The string, written into the SQL as it is: for syntax a parameter cannot stand for, such as a keyword.

<CastPanel example="sql_raw">

<<< ./examples/sql_raw.ts{ts twoslash}

</CastPanel>

::: warning Security
Whatever reaches `raw()` runs as SQL. Never give it a caller's text; a value is a [`param()`](#param). How to keep hand-written SQL safe: [Raw SQL](/raw-sql).
:::

As a filter value, `raw()` throws while compiling, and so do `cols()` and `vals()`. As a Whereable value:

> `` `db.raw()`, `db.cols()` and `db.vals()` have no meaning as a value in a Whereable (a filter), nor in `isIn()`: to compare with SQL, use a `sql` fragment value, where `db.self` stands for the column; to compare with a value, give the value itself, or `db.param()`. ``<!-- message -->

In `isIn()` / `isNotIn()`, and as an item of `vals([…])` with a current column, a filter's or a write's ([`vals()`](#vals)):

> `` `db.raw()`, `db.cols()` and `db.vals()` have no meaning as an item of `vals([…])` in a column's value, in a filter (as `isIn()` writes it) or in a `sql` fragment value of `vals({…})`, so of `insert()`, `upsert()` or `update()`: for SQL, write it in a `sql` fragment value, outside `vals([…])` (in a filter or in `update()`, `db.self` there stands for the column); for a value, give the value itself, or `db.param()`. ``<!-- message -->

As the value of `eq()`, `add()` and the other [conditions](/conditions):

> `` `db.raw()`, `db.cols()` and `db.vals()` have no meaning as the value of `eq()`, `add()` and the other conditions: for SQL, write a `sql` fragment with `db.self` in place of the condition; for a value, give the value itself, or `db.param()`. ``<!-- message -->

In [`vals({…})`](#vals), so as an `insert()`, `upsert()` or `update()` value, and in a `sql` template of your own, in a `lateral` or not:

> `` `db.raw()`, `db.cols()` and `db.vals()` have no meaning as a value in `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, nor in a `sql` template of your own (`VALUES (…)` or a filter's `IN (…)`): to write SQL, use a `sql` fragment value (in `update()`, `db.self` there stands for the column); to write a value, give the value itself, or `db.param()`. ``<!-- message -->

The type refuses them there and as an `insert()` or `update()` value, on every column it types (a column typed `any`, as a `pgcast/custom` placeholder is, takes anything); it takes them in `vals({…})` of a `sql` template:

```ts twoslash
// @errors: 2345
import * as db from 'pgcast/db';
import type * as s from 'pgcast/schema';
// ---cut---
db.sql<s.films.SQL>`SELECT * FROM ${'films'} WHERE ${{ title: db.raw("'x'") }}`;
```

- To compare with SQL: a fragment value, `` { title: db.sql`${db.self} = ${db.raw("'x'")}` } ``.
- Zapatos 6.6.1 sent them there as one parameter, as JSON (`'{"value":…}'`): no row on a text or `jsonb` column, every row with `ne()` and `isNotIn()`, an error (22P02) on other types; as a write value, a text or `jsonb` column stored it.
- Outside a column's value, in a `sql` template of your own or in `upsert()`'s `updateValues`, `vals([db.raw('x')])` throws too, from 6.11.0, where Zapatos 6.6.1 sent the wrapper as JSON, `'{"value":"x"}'`, which a text column stored: "`` `db.raw()`, `db.cols()` and `db.vals()` have no meaning as an item of `vals([…])` outside a column's value, as in a `sql` template of your own or in `upsert()` `updateValues`: for SQL, write it outside `vals([…])` (in `updateValues`, as the value itself); for a value, give the value itself, or `db.param()`. ``<!-- message -->". In `updateValues`, `raw()` itself is SQL ([`upsert()`](/insert#upsert)).

### `DangerousRawString` {#DangerousRawString}

```ts
class DangerousRawString { value: string }
```

What `raw()` returns. A type-only member keeps it from passing as a `Parameter`, and an object of the same shape does not compile in its place (TS2741):

```ts twoslash
// @errors: 2741
import * as db from 'pgcast/db';
// ---cut---
const notRaw: db.DangerousRawString = { value: 'x' };
```

## `cols()` {#cols}

```ts
db.cols<T>(namesOrObject: T): ColumnNames<T>
```

A comma-separated list of quoted names:

- an object: its keys, sorted, `cols({ tag, film_id })` → `"film_id", "tag"`;
- an array: its items in their order, each an [identifier](#identifiers), `cols(['id', 'title'])` → `"id", "title"`.

With `vals()` of the same object, an `INSERT` in which keys and values line up:

<CastPanel example="sql_cols_vals">

<<< ./examples/sql_cols_vals.ts{ts twoslash}

</CastPanel>

With arrays, a `SELECT` of some columns and an `IN` list; `s.films.OnlyCols<…>` is the row type of those columns:

<CastPanel example="sql_cols_vals_arrays">

<<< ./examples/sql_cols_vals_arrays.ts{ts twoslash}

</CastPanel>

A template typed by table (`db.sql<s.tags.SQL>`) takes `cols()` and `vals()` of any value, as in Zapatos 6.6.1. The names of `cols()` and the keys of `vals()` are not checked against the table, and Postgres refuses a wrong one (42703). The template still refuses a wrong name interpolated on its own (`${'tagz'}`) and a Whereable written in place (`{ tagz: 'x' }`). To have the names checked, type the value, either with a type argument (`db.cols<s.tags.Column[]>([…])`, `db.vals<s.tags.Updatable>({…})`) or with `satisfies`:

<CastPanel example="sql_cols_unchecked">

<<< ./examples/sql_cols_unchecked.ts{ts twoslash}

</CastPanel>

This checks an array, and an object written in place. In an object held in a variable, the type argument lets an extra key through, since TypeScript refuses one only in an object written in place: type the variable, as `tag: s.tags.Insertable` is above. An array of names held in a variable needs a type too: `['film_id', 'tag']` held in a variable is a `string[]`, which `cols<s.tags.Column[]>` refuses. Type the variable `s.tags.Column[]`, and for a readonly one write `cols<readonly s.tags.Column[]>`. `Updatable` and `Insertable` leave out a `GENERATED ALWAYS` column, so give such a column's name with `Column[]`.

As a filter value, and as a value in `vals({…})` (so in a write), `cols()` throws, as [`raw()`](#raw) does.

`null`, a string or another primitive (a number, a boolean, `undefined`…) throws while compiling, so `run()` rejects before any query, the rows of `insert()`, `upsert()` and `update()` included ([`insert()`](/insert#insert)):

> `` `db.cols()` takes an object or an array, not `string`: for one column, write `db.cols([name])`; for a row of `insert()`, `upsert()` or `update()`, give an object. ``<!-- message -->

The type takes it, as Zapatos 6.6.1's did, so that a generic helper (`<T>(row: T) => db.cols(row)`) still compiles. In [`upsert()`](/insert#upsert-options) `updateValues`, it refuses a primitive (`null` and `undefined` only with `strictNullChecks`), and a `Date`, a `Buffer` or a [`PostgresInterval`](/value-types#PostgresInterval), unless the column is typed `any`, as a `pgcast/custom` placeholder left as generated is. Zapatos 6.6.1 compiled a string's character indexes, `cols('title')` to `"0", "1", "2", "3", "4"`, any other primitive to nothing, and threw a `TypeError` on `null`.

A built-in with no own enumerable key (a `Date`, a `Map`, a `Promise`…) throws while compiling too, and so does a `Buffer`:

> `` `db.cols()` takes an object or an array, not a built-in `…` with no own enumerable key, which would compile to nothing: for one column, write `db.cols([name])`; for a row of `insert()`, `upsert()` or `update()`, give a plain object. ``<!-- message -->

Zapatos 6.6.1 compiled such a built-in to nothing, so `` db.sql`SELECT ${db.cols(new Date())} FROM films` `` ran as `SELECT  FROM films` and returned rows with no column. It compiled a `Buffer` to its byte indexes, `"0", "1"` for two bytes. A built-in with own enumerable keys still compiles to them, as a plain object does. An `Error` given `code` and `path`, as Node's system errors are, gives `"code", "path"`<!-- probe: db.sql`${db.cols(Object.assign(new Error('x'), { code: 'ENOENT', path: 'films.csv' }))}` -->. A typed array other than a `Buffer` compiles to its indexes, unless it is empty and so has no own key; a class instance, a subclass of a built-in and a built-in of another realm compile to their own keys. A built-in row among the rows of `insert()` or `upsert()` is refused the same way ([`insert()`](/insert#insert)). For one value, give `db.param(value)`.

### `ColumnNames` {#ColumnNames}

```ts
class ColumnNames<T> { value: T }
```

What `cols()` returns. A type-only member keeps it from passing as a `Parameter`.

## `vals()` {#vals}

```ts
db.vals<T>(valuesOrObject: T): ColumnValues<T>
```

A comma-separated list of values. Each value compiles as follows.

| Value | In `vals({…})` | In `vals([…])` |
|---|---|---|
| a plain value | a parameter, `$1` | a parameter, `$1` |
| a `Parameter` | as it is, with its cast | as it is, with its cast |
| a `sql` fragment | its SQL, with its key as the current column (so [`self`](#self) works) | its SQL |
| `Default` | `DEFAULT` | `DEFAULT`; throws with a current column |
| `parent(c?)` | the [parent column](#parent), without `c` the column of its key; throws outside a nested query | the [parent column](#parent) |
| `raw()`, `cols()`, `vals()` | throw | throw; from 6.11.0, with no current column too |
| `self`, `all` | throw, from 6.11.0 | throw; from 6.11.0, with no current column too |

- An object's values come in the order of its sorted keys, as `cols()` lists them.
- In a template typed by table, its keys are not checked against the table, as [`cols()`](#cols) explains.
- `vals([…])` has a current column where a key gives it one: a filter's, in `isIn()` and `isNotIn()` and in a fragment value of a Whereable, or a write's, in a fragment value of `vals({…})`, as in the rows of `insert()` and `upsert()` and the values of `update()`. Compiling cannot tell the two apart, so each message names both:
  - `Default` throws "`` `db.Default` has no meaning as an item of `vals([…])` in a column's value… ``<!-- message -->";
  - `self` "`` `db.self` has no meaning as an item of `vals([…])` in a column's value… ``<!-- message -->";
  - `all` "`` `db.all` has no meaning as an item of `vals([…])` in a column's value… ``<!-- message -->";
  - `raw()`, `cols()` and `vals()` as [`raw()`](#raw) says.
- With no current column, in a `sql` template of your own or in `upsert()` `updateValues`, `Default` is `DEFAULT`, and from 6.11.0 `self`, `all`, `raw()`, `cols()` and `vals()` throw, with the messages that [`self`](#self), [`all`](#all) and [`raw()`](#raw) give. Zapatos 6.6.1 sent them as `'Symbol(self)'`, `'Symbol(all)'` and JSON.
- As a filter value itself, or a value in `vals({…})`, `vals()` throws, as [`raw()`](#raw) does.
- A built-in with no own enumerable key, or a `Buffer`, throws while compiling, as in [`cols()`](#cols): "`` `db.vals()` takes an object or an array, not a `Buffer`, whose bytes would compile as values, one parameter per byte: for one value, write `db.vals([value])`; for a row of `insert()`, `upsert()` or `update()`, give a plain object. ``<!-- message -->". Zapatos 6.6.1 compiled a `Date` to nothing. It compiled a `Buffer` to one parameter per byte, so a single byte was stored as its number (`'97'` in a text column for `Buffer.from('a')`), and in an `IN` list the bytes matched as numbers. A built-in with own enumerable keys still compiles to their values. A typed array other than a `Buffer` compiles to its elements, `$1, $2`<!-- probe: db.sql`${db.vals(new Int32Array([1, 2]))}` --> for `new Int32Array([1, 2])`, unless it is empty and so has no own key. A `Uint8Array` meant as bytes compiles to its elements too, `vals(new TextEncoder().encode('a'))` to `$1`<!-- probe: db.sql`${db.vals(new TextEncoder().encode('a'))}` --> with `97`: in an `IN` list its elements are as often the numbers meant, so only a `Buffer`, Node's type for bytes, is refused. For one value, write `db.vals([value])` or `db.param(value)`.
- `null`, a string or another primitive throws while compiling, as in [`cols()`](#cols): "`` `db.vals()` takes an object or an array, not `string`: for one value, write `db.vals([value])`; for a row of `insert()`, `upsert()` or `update()`, give an object. ``<!-- message -->". Zapatos 6.6.1 sent a string's characters, `vals('id')` as `$1, $2` with `'i'`, `'d'`: in an `IN` list, `vals('5')` found the rows equal to `'5'`, and now rejects, as [`isIn('5')`](/conditions#conditions.isIn) does.
- `insert()`, `upsert()` and `update()` compile their values with `vals({…})`, outside a nested query: `parent()`, `raw()`, `cols()`, `vals()`, `self` and `all` throw there, before any query.
- Zapatos 6.6.1 wrapped a `Parameter`, `Default` and `parent()` in a second parameter in an array: `'{"value":…}'`, `'Symbol(DEFAULT)'`, `'{"value":"id"}'`; and `parent()`, `raw()`, `cols()` and `vals()` in an object, which the writes stored on a text or `jsonb` column.

### `ColumnValues` {#ColumnValues}

```ts
class ColumnValues<T> { value: T }
```

What `vals()` returns. A type-only member keeps it from passing as a `Parameter`.

## Whereable objects {#whereable}

An object is a Whereable of the table: each own enumerable key a column, each value what it must match. The keys are sorted, each pair compiled as below, joined by `AND`, the whole in parentheses; there is no `WHERE`, which you write. An empty object is `TRUE`.

It is how to write a condition in `sql`: each value must be of its column's type, and in an object literal each key a column of the type argument, where a `param()` takes any value ([Raw SQL](/raw-sql#pass-each-value-as-a-parameter)).

<CastPanel example="sql_whereable">

<<< ./examples/sql_whereable.ts{ts twoslash}

</CastPanel>

| Value | Compiles to |
|---|---|
| a plain value, `null` and arrays included | `("title" = $1)`<!-- probe: db.sql`${{ title: 'x' }}` --> |
| a `Parameter` | `("title" = CAST($1 AS "text"))`<!-- probe: db.sql`${{ title: db.param('x', 'text') }}` -->, as it is |
| a `sql` fragment | `(…)`, compiled with the key as the current column: [`self`](#self) is the column |
| a [condition](/conditions) | the same: a condition is a fragment, `like('The%')` |
| `parent(c?)` | `("studio_id" = "studios"."id")`<!-- probe: db.select('studios', db.all, { lateral: { films: db.select('films', { studio_id: db.parent('id') }) } }) -->, in a `lateral` subquery |
| `Default`, `self`, `all` | throws |
| `raw()`, `cols()`, `vals()` | throws ([`raw()`](#raw)) |

- `null` is a parameter too, and `= NULL` matches no row: use [`conditions.isNull`](/conditions#conditions.isNull). So is `undefined`, sent as `NULL`, as [the write rule for `undefined`](/insert#undefined-values) leaves filters alone: `{ tagline: undefined }` gives `("tagline" = $1)`<!-- probe: db.sql`${{ tagline: undefined }}` -->, and no row: leaving the key out would widen the filter.
- `Default` throws "`` `db.Default` has no meaning in a Whereable (a filter): leave the key out, or compare with a value. `DEFAULT` is for INSERT and UPDATE values. ``<!-- message -->"; Zapatos 6.6.1 sent it as `'Symbol(DEFAULT)'`.
- The shortcuts take the same object as their `where` ([`select()`](/select#select)).

::: warning Security
An interpolated object that is not one of the other [interpolations](#interpolations) compiles as a Whereable, plain or not: a class instance `{ title }` gives `("title" = $1)`<!-- probe: db.sql`${new (class { title = 'x' })()}` -->, and one with no own enumerable key gives `TRUE`, even of a class that extends a built-in (`class Premiere extends Date {}`). Check what reaches a `where` at run time.
:::

A built-in object throws while compiling, before any query, even with own keys added (`Object.assign(new Date(0), { id: 1 })`): `Date`, `Map`, `Set`, `WeakMap`, `WeakSet`, `WeakRef`, `FinalizationRegistry`, `RegExp`, `Promise`, `Error` and its native subtypes (`TypeError`, `AggregateError`, …), `ArrayBuffer`, `SharedArrayBuffer`, a typed array, `Buffer`, `DataView`, the boxes `Number`, `String`, `Boolean`, `BigInt` and `Symbol`, the `Intl` objects (`Intl.Collator`, `Intl.DateTimeFormat`, `Intl.NumberFormat`, `Intl.Locale`, …) and the `Segments` object that `new Intl.Segmenter('en').segment(text)` returns, and, where the runtime has them, `SuppressedError`, `DisposableStack` and `AsyncDisposableStack` (Node 24) and the `Temporal` ones (Node 26: `Temporal.PlainDate`, `Temporal.Instant`, `Temporal.ZonedDateTime`, …), which the error names by their constructor (`PlainDate`; `Segments`, which has none, by its ECMA-402 name), and the namespace objects `Math`, `JSON`, `Reflect`, `Atomics`, `Intl` and, where the runtime has them, `Temporal` and `Temporal.Now`, which it names by their path (`Temporal.Now`):

> `` A built-in `…` has no meaning as a Whereable (a filter): it would compile to its own enumerable keys, and to `TRUE`, every row, when it has none. To compare with a value, give it as `db.param(…)`; to filter, give a plain object (`{ column: value }`); await a `Promise` first. ``<!-- message -->

Zapatos 6.6.1 compiled it as a Whereable of its own keys: `TRUE` for most, so `` db.sql`DELETE FROM ${'films'} WHERE ${new Date()}` `` was `DELETE FROM "films" WHERE TRUE` and deleted every row, as did `db.deletes('films', Temporal.Now as any)`, written instead of `Temporal.Now.plainDateISO()`; `("0" = $1 …)` for a typed array. A host object (`URL`, `Blob`, `Headers`, `AbortController`) or namespace (`console`, `WebAssembly`) is not refused: it compiles as a Whereable of its own keys, as a class instance does, so `TRUE` when it has none.

An iterator or a generator with no own enumerable key throws too, sync or async, named by its tag (`Set Iterator`, `Generator`): a `Set`'s `.values()`, a `Map`'s `.entries()`, `(function* () {})()`, `Iterator.from(…)`, a host one such as `new URLSearchParams().entries()` or `new Headers().entries()` (a `Headers` object itself is not refused), an ECMA-402 one such as `Intl.Segmenter`'s, and an instance of a class that extends `Iterator` with no own enumerable key. Each has `%IteratorPrototype%` or `%AsyncIteratorPrototype%` on its prototype chain. Zapatos 6.6.1 compiled `` db.deletes('films', ids.values() as any) ``, for a `Set` of ids, to `DELETE FROM "films" WHERE TRUE …`: to filter on the ids, give `{ id: db.conditions.isIn([...ids]) }`.

The type refuses most of them (TS2345), not where a column shares one of their members: `db.deletes('actors', new Error('x'))` type-checks, since `actors` has a `name` column.

Only the built-ins listed above throw, those of the realm that runs pgcast, matched by their exact prototype, or an iterator's on its chain, and a namespace object by identity. Anything else compiles as in Zapatos 6.6.1:

- a `Date`, an iterator or a namespace object from another realm, such as `vm.runInNewContext('new Date(0)')` or `vm.runInNewContext('Math')`, gives `TRUE`;
- an instance of a class that extends a built-in keeps its own keys: `new Frames(1)`, with `class Frames extends Uint8Array {}`, gives `("0" = $1)`;
- an iterator with own keys compiles them: a generator given `{ id: 1 }`, or a class that extends `Iterator` with a field `id = 1`, gives `("id" = $1)`;
- a `Temporal` or `Intl` object of a polyfill, other than a `Segments`, gives `TRUE` when the polyfill is installed on `globalThis` after `pgcast/db` is imported, or imported without installing it (`import { Temporal } from '@js-temporal/polyfill'`), as `pgcast/db` reads the prototypes and namespaces when it loads; installed before, it throws, and the native one it replaces, where the runtime has one, gives `TRUE`;
- a polyfill's `Segments` gives `TRUE` unless its prototype has no `constructor` of its own and inherits `Object.prototype` directly, as ECMA-402's does, which rules out a class-based polyfill. `pgcast/db` reads that prototype from the `Intl.Segmenter` present the first time a filter's prototype has no `constructor` of its own (never a plain object's, an array's or a class instance's), not when it loads: if such a polyfill is installed before then, its `Segments` throws, and the native one gives `TRUE`, as it does under a class-based one; if it is installed after, its `Segments` gives `TRUE`, and the native one throws;
- an object made from a namespace, `Object.create(Math)`, or one behind a `Proxy`, `new Proxy(Math, {})`, gives `TRUE`.

## `self` {#self}

```ts
db.self
```

The current column, in a Whereable's fragment value: `` { runtime_minutes: db.sql`${db.self} > ${db.param(100)}` } `` gives `(("runtime_minutes" > $1))`<!-- probe: db.sql`${{ runtime_minutes: db.sql`${db.self} > ${db.param(100)}` }}` -->. In a fragment value of `vals({…})`, the current column is its key: `` vals({ tag: db.sql`upper(${db.self})` }) `` gives `upper("tag")`<!-- probe: db.sql`${db.vals({ tag: db.sql`upper(${db.self})` })}` -->.

- Where there is no current column, it throws: "The 'self' column alias has no meaning here"<!-- message -->.
- As a filter value it throws: it is the column, not a value to compare with it. Zapatos 6.6.1 sent it as the string `'Symbol(self)'`.
  - As a Whereable value: "`` `db.self` has no meaning as a value in a Whereable (a filter), nor in `isIn()`: compare with a value, or use it in a `sql` fragment value, where it stands for the column. ``<!-- message -->"
  - In `isIn()` / `isNotIn()`, and in `vals([…])` within a filter ([`vals()`](#vals)): "`` `db.self` has no meaning as an item of `vals([…])` in a column's value, in a filter (as `isIn()` writes it) or in a `sql` fragment value of `vals({…})`, so of `insert()`, `upsert()` or `update()`: give a value; in a filter or in `update()`, write `db.self` in a `sql` fragment value, outside `vals([…])`, where it stands for the column. ``<!-- message -->"
  - As the value of `eq()`, `add()` and the other conditions: "`` `db.self` has no meaning as the value of `eq()`, `add()` and the other conditions: it is already the column on the left. To compare the column with itself, write a `sql` fragment with `db.self` on both sides. ``<!-- message -->"
- In `vals([…])` within a write's fragment value, a fragment value of `vals({…})` as in `insert()`, `upsert()` and `update()`, it throws the message of `isIn()` above while compiling.
- As a write value it throws while compiling, from 6.11.0, where Zapatos 6.6.1 sent or stored `'Symbol(self)'`. The type refuses it as an `insert()`, `upsert()` or `update()` value, `updateValues` included, except on a column typed `any`; a `vals()` in a `sql` template of your own takes it:
  - In `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, `updateValues` included, and in a `sql` template of your own: "`` `db.self` has no meaning as a value in `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, nor in a `sql` template of your own (`VALUES (…)` or a filter's `IN (…)`): give a value; in `update()`, write `db.self` in a `sql` fragment value, where it stands for the column; in `upsert()` `updateValues`, to read a column, qualify it with its table, `table.column`, or with `EXCLUDED` for the row proposed, `EXCLUDED.column`. ``<!-- message -->"
  - In `vals([…])` outside a column's value, in a `sql` template of your own or in `updateValues`: "`` `db.self` has no meaning as an item of `vals([…])` outside a column's value, as in a `sql` template of your own or in `upsert()` `updateValues`: give a value; in `updateValues`, to read a column, qualify it with its table, `table.column`, or with `EXCLUDED` for the row proposed, `EXCLUDED.column`. ``<!-- message -->"

### `SelfType` {#SelfType}

```ts
type SelfType = typeof self
```

The type of `db.self`, one of the [`GenericSQLExpression`](#GenericSQLExpression) types.

## `parent()` {#parent}

```ts
db.parent<T extends Column | undefined = Column | undefined>(x?: T): ParentColumn<T>
```

A column of the parent query's table, in a subquery given to `lateral` ([Joins](/lateral)), or, from 6.9.0, in the `where` of [`exists()`](/conditions#conditions.exists) and [`isInSelect()`](/conditions#conditions.isInSelect), whose `parent` option names that table: `"<parent table or alias>"."<column>"`.

<CastPanel example="sql_parent">

<<< ./examples/sql_parent.ts{ts twoslash}

</CastPanel>

- Without a column, the column of the filter it sits in: `{ film_id: db.parent() }`, in a `lateral` of `roles`, gives `("film_id" = "roles"."film_id")`<!-- probe: db.select('roles', db.all, { lateral: { film: db.selectOne('films', { film_id: db.parent() }) } }) -->. With no filter, it throws before writing anything: "`db.parent()` with no column has no meaning here: name the column, `db.parent('id')`…"<!-- message -->. Zapatos 6.6.1 wrote the table and its `.`, then threw "Alien object while interpolating SQL: undefined".
- It works as a Whereable value, in a `sql` fragment, in `eq()` and in `vals([…])`, so in `isIn()`: `{ film_id: isIn([db.parent()]) }` gives `(("film_id" IN ("roles"."film_id")))`<!-- probe: db.select('roles', db.all, { lateral: { film: db.selectOne('films', { film_id: db.conditions.isIn([db.parent()]) }) } }) -->. In `vals([…])`, Zapatos 6.6.1 sent it as JSON: `isIn([parent('id')])` compared with `'{"value":"id"}'`.
- In `vals({…})` too, where without a column it takes the column of its key: `` db.sql`SELECT ${db.vals({ name: db.parent() })} AS result` ``, in a `lateral` of `studios`, gives `SELECT "studios"."name" AS result`<!-- probe: db.select('studios', db.all, { lateral: { n: db.sql`SELECT ${db.vals({ name: db.parent() })} AS result` } }) -->. Zapatos 6.6.1 sent it there as JSON too.
- Outside a nested query, it throws "The 'parent' table alias has no meaning here"<!-- message -->, so `run()` rejects before any query. So does every `insert()`, `upsert()` or `update()` value, where Zapatos 6.6.1 stored `{"value":"id"}` on a text column, and the `where` of `exists()` or `isInSelect()` without `parent`, inside a `lateral` too.

### `ParentColumn` {#ParentColumn}

```ts
class ParentColumn<T extends string | undefined = string | undefined> { value?: T & (Column | undefined) }
```

What `parent()` returns. A type-only member keeps `cols()` and `vals()` from passing as a `ParentColumn`. `value` is a column, as in Zapatos 6.6.1, but, from 7.2.0, `T` takes any string, so that a Whereable column, which takes a bare `ParentColumn`, relates no generic column to every column of the schema.

- A value typed with the bare `ParentColumn`, such as `const start = new ParentColumn()`, is no longer assignable to a `ParentColumn<Column | undefined>`, written by hand or emitted in the `.d.ts` of a library built against an earlier version: write the bare `ParentColumn` instead, or rebuild the library.
- `new ParentColumn()` written where a `ParentColumn<Column | undefined>` is expected takes its type argument from there, and compiles, as `parent()` does.

## `Default` {#Default}

```ts
db.Default
```

The keyword `DEFAULT`: a column's default, in an `INSERT` or `UPDATE` value, alone or in `vals()`.

<CastPanel example="sql_default">

<<< ./examples/sql_default.ts{ts twoslash}

</CastPanel>

- In a filter it throws while compiling.
  - As a Whereable value ([above](#whereable)): "`` `db.Default` has no meaning in a Whereable (a filter): leave the key out, or compare with a value. `DEFAULT` is for INSERT and UPDATE values. ``<!-- message -->"
  - In `isIn()` / `isNotIn()`, and in `vals([…])` within a filter ([`vals()`](#vals)): "`` `db.Default` has no meaning as an item of `vals([…])` in a column's value, in a filter (as `isIn()` writes it) or in a `sql` fragment value of `vals({…})`, so of `insert()`, `upsert()` or `update()`: in a filter, leave the key out, or compare with a value; in a write, give `db.Default` as the value itself, `{ column: db.Default }`. ``<!-- message -->"
  - As the value of `eq()`, `add()` and the other conditions: "`` `db.Default` has no meaning as the value of `eq()`, `add()` and the other conditions: compare with a value. To set a column to its default in an UPDATE, give `db.Default` as the value itself: `{ n: db.Default }`. ``<!-- message -->"
- In `vals([…])` within a write's fragment value, a fragment value of `vals({…})` as in `insert()`, `upsert()` and `update()`, it throws the message of `isIn()` above while compiling.
- For `add()` and `subtract()`, set the column itself: `{ booked_at: db.Default }`.
- Zapatos 6.6.1 sent it as the string `'Symbol(DEFAULT)'` in all of these, and in `vals([…])`, where it is now `DEFAULT`.

### `DefaultType` {#DefaultType}

```ts
type DefaultType = typeof Default
```

The type of `db.Default`, which the generated `Insertable` and `Updatable` accept for a column that is nullable or has a default.

## Nested fragments {#nested-fragments}

A `sql` fragment interpolated in another compiles in place. Its parameters are numbered on from the outer ones, and it inherits the outer parent table and current column. A fragment that compiles to nothing, or an empty array, lets a query grow by condition:

<CastPanel example="sql_nested">

<<< ./examples/sql_nested.ts{ts twoslash}

</CastPanel>

A nested fragment's `RunResult` and `runResultTransform` are not used: only the outer fragment's `run()` counts.

## Arrays {#arrays}

An array's items compile one after the other, each as if interpolated alone, with nothing between them: ``[db.sql`a`, ' ', 'b']`` gives `a" ""b"`<!-- probe: db.sql`${[db.sql`a`, ' ', 'b']}` -->, the string `' '` being a name. An empty array compiles to nothing. To put something between the items, [`mapWithSeparator()`](#mapWithSeparator).

## `mapWithSeparator()` {#mapWithSeparator}

```ts
db.mapWithSeparator<TIn, TSep, TOut>(
  arr: readonly TIn[],
  separator: TSep,
  cb: (x: TIn, i: number, a: readonly TIn[]) => TOut,
): (TOut | TSep)[]
```

Maps `arr` with `cb`, `separator` between each two results; `[]` for no items. A plain array, so it compiles as [one](#arrays):

<CastPanel example="sql_map_with_separator">

<<< ./examples/sql_map_with_separator.ts{ts twoslash}

</CastPanel>

## `all` {#all}

```ts
db.all
```

The `where` of `select()`, `count()` and the other selects that matches every row: `db.select('films', db.all)` writes no `WHERE` ([`select()`](/select#select)). It is not an interpolation: in `sql`, the type refuses it, and it throws `Alien object while interpolating SQL: Symbol(all)`<!-- message -->. Zapatos 6.6.1 threw a `TypeError`, "Cannot convert a Symbol value to a string", there and as the `where` of `deletes()` or `update()`.

- As the `where` of `deletes()` or `update()` it throws while compiling, and the type refuses it: a filter that falls back to `db.all` for a read never deletes or updates every row. `{}` and `` db.sql`TRUE` `` do: "`` `db.all` has no meaning as the filter of `deletes()` or `update()`: it is the filter of `select()` and its kin, refused in a write so that a filter that falls back to it for a read never deletes or updates every row. To delete or update every row on purpose, give db.sql`TRUE` as the filter. ``<!-- message -->"

- As a filter value it throws while compiling, and the type refuses it: it is a whole filter, not a value to compare with. Zapatos 6.6.1 sent it as the string `'Symbol(all)'`, so `deletes('films', { title: db.conditions.isNotIn([db.all]) })` deleted every film with a title.
  - As a Whereable value ([above](#whereable)): "`` `db.all` has no meaning as a value in a Whereable (a filter), nor in `isIn()`: leave the key out, or compare with a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`. ``<!-- message -->"
  - In `isIn()` / `isNotIn()`, and in `vals([…])` within a filter ([`vals()`](#vals)): "`` `db.all` has no meaning as an item of `vals([…])` in a column's value, in a filter (as `isIn()` writes it) or in a `sql` fragment value of `vals({…})`, so of `insert()`, `upsert()` or `update()`: in a filter, leave the key out, or compare with a value; in a write, give a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`. ``<!-- message -->"
  - As the value of `eq()`, `add()` and the other conditions, and in the array of an array condition: "`` `db.all` has no meaning as the value of `eq()`, `add()` and the other conditions: compare with a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`. ``<!-- message -->"
- In `vals([…])` within a write's fragment value, a fragment value of `vals({…})` as in `insert()`, `upsert()` and `update()`, it throws the message of `isIn()` above while compiling.
- As a write value it throws while compiling, from 6.11.0, where Zapatos 6.6.1 sent or stored `'Symbol(all)'`. The type refuses it as an `insert()`, `upsert()` or `update()` value, `updateValues` included, except on a column typed `any`; a `vals()` in a `sql` template of your own takes it:
  - In `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, `updateValues` included, and in a `sql` template of your own: "`` `db.all` has no meaning as a value in `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, nor in a `sql` template of your own (`VALUES (…)` or a filter's `IN (…)`): give a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`. ``<!-- message -->"
  - In `vals([…])` outside a column's value, in a `sql` template of your own or in `updateValues`: "`` `db.all` has no meaning as an item of `vals([…])` outside a column's value, as in a `sql` template of your own or in `upsert()` `updateValues`: give a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`. ``<!-- message -->"

### `AllType` {#AllType}

```ts
type AllType = typeof all
```

The type of `db.all`, which the `where` of `select()`, `count()` and the other selects accepts, as do `exists()` and `isInSelect()`.

## `SQLFragment` {#SQLFragment}

```ts
class SQLFragment<RunResult = pg.QueryResult['rows'], Constraint = never>
```

What `sql` and every shortcut return: a query, or part of one, not yet compiled. You never construct one with `new`.

| Member | What it is |
|---|---|
| [`run(queryable, force?)`](#run) | compiles, runs, and resolves to `RunResult` |
| [`compile()`](#compile) | `{ text, values }`, the query `run()` sends |
| [`runResultTransform`](#runResultTransform) | turns `pg`'s result into `RunResult` |
| [`prepared(name?)`](#prepared) | makes it a prepared statement |
| [`copy(override?)`](#copy) | a shallow copy, some properties replaced |
| `noop`, `noopResult` | set by `insert()` and `upsert()` given `[]`: `run()` sends nothing and resolves to `noopResult` |
| `parentTable` | set on a `lateral` subquery by its parent, and, from 6.9.0, on the subquery of `exists()` and `isInSelect()` by their `parent` option, for [`parent()`](#parent) |
| `preparedName` | set by `prepared()` |
| `compileExpression()` | used by `compile()`, internal |

### `run()` {#run}

```ts
fragment.run(queryable: QueryableLike, force = false): Promise<RunResult>
```

1. Compiles the fragment ([`compile()`](#compile)); an error there rejects, before any query.
2. Calls [`queryListener`](/runtime-config#Config.queryListener) with the query and the transaction's id, if set.
3. Sends the query to `queryable` ([`QueryableLike`](#QueryableLike)) as `pg`'s query object, `{ text, values, name? }`, and passes what comes back through [`runResultTransform`](#runResultTransform). A `noop` fragment sends nothing and gives `noopResult`, unless `force` is `true`.
4. Calls [`resultListener`](/runtime-config#Config.resultListener) with the result, the transaction's id, the time taken and the query, if set.

A `noop` fragment still compiles, its SQL behind a comment. `force` sends it, and it inserts nothing: `.run()` gives `[]`.

<CastPanel example="sql_run_force">

<<< ./examples/sql_run_force.ts{ts twoslash}

</CastPanel>

A text of several statements, `` db.sql`CREATE TABLE festivals (id int); INSERT INTO festivals VALUES (1)` ``, goes to Postgres whole when it has no values and no [`prepared()`](#prepared) name: `pg` sends it as one simple query ([Security](/security#values-never-enter-the-sql)). With a value, or prepared, Postgres refuses the text: "cannot insert multiple commands into a prepared statement" (42601).

Outside a transaction, Postgres runs the statements as one transaction, unless the text holds its own `BEGIN` or `COMMIT`: a statement that fails rejects with its error, and undoes those before it. A `COMMIT` in the text keeps what came before it. A `BEGIN` with no `COMMIT` leaves the connection inside that transaction: on a pool, the next query to get that connection runs in it. A statement that cannot run in a transaction block, such as `VACUUM` or `CREATE INDEX CONCURRENTLY`, makes Postgres refuse the whole text, wherever it stands: "VACUUM cannot run inside a transaction block" (25001).

When they run, `pg` returns an array of results, one per statement, where the default `runResultTransform` finds no `rows`: `run()` resolves `undefined`, not the rows its type promises, and `resultListener` gets `undefined`. To read them, give the fragment a [`runResultTransform`](#runResultTransform) that takes the array.

### `compile()` {#compile}

```ts
fragment.compile(): SQLQuery
```

The query as `pg` takes it ([`SQLQuery`](/runtime-config#SQLQuery)): `text`, its parameters numbered from `$1`, and `values`, in their order; `name` too, once [prepared](#prepared). It sends nothing, and throws where an interpolation has no meaning. Its arguments are for its own recursion: call it with none.

The text is not a stable API: a minor version may change it, as long as the result does not ([Testing](/testing#the-sql-text-is-not-a-stable-api)).

<CastPanel example="sql_compile">

<<< ./examples/sql_compile.ts{ts twoslash}

</CastPanel>

### `runResultTransform` {#runResultTransform}

```ts
fragment.runResultTransform: (qr: pg.QueryResult) => any  // default: qr => qr.rows
```

Applied by `run()` to what `pg` returns. `qr` is typed `pg.QueryResult`, but a [`QueryableLike`](#QueryableLike) promises `rows` only: `rowCount`, `command` and `fields` are `pg`'s. The shortcuts set their own (`selectOne()` takes the first row's `result`). Assign one to return something else; `RunResult` must then be the type it returns:

<CastPanel example="sql_run_result_transform">

<<< ./examples/sql_run_result_transform.ts{ts twoslash}

</CastPanel>

An embedded fragment supplies SQL. Only the outer fragment transforms the result. From 8.0.0. On a [`select()`](/select#select) run on its own or as the main query of `withCTEs()`, your transform receives one row per result. The default, `qr.rows.map(r => r.result)`, collects them into an array ([8.0 migration](/switching#from-8-0-topLevelSelectAsRows)).

### `prepared()` {#prepared}

```ts
fragment.prepared(name = `_zapatos_prepared_${n}`): this
```

Sets the `name` that `compile()` adds to the query, so that Postgres prepares the statement once per connection and runs it by name after ([node-postgres](https://node-postgres.com/features/queries#prepared-statements)). Without a name, `_zapatos_prepared_0`, `_1`… in the order of the calls.

The values are parameters, not part of the text, so one name serves every call of a query function whose text does not change; without a name, each call prepares another statement:

<<< ./examples/plain/sql_prepared.ts{ts twoslash}

A name stands for one text: on a connection that has prepared `'p'`, a fragment of another text named `'p'` makes `pg` reject with "Prepared statements must be unique - 'p' was used for a different statement".

From 8.1.0, only the fragment you run sends its name. A query that nests a prepared fragment is not itself prepared, even when its text is the fragment's: it runs as any query with its values does. A template, lateral or extras query that nests a prepared fragment, or a copy of it, runs unnamed, `` db.sql`${p}` `` included, unless you call `prepared()` on it too. Before, it went under the nested name, which `pg` rejected once that fragment had run on the connection.

### `copy()` {#copy}

```ts
fragment.copy(override?: { literals?, expressions?, parentTable?, preparedName?, noop?, noopResult? }): SQLFragment<RunResult, Constraint>
```

A new fragment on the same literals and expressions. For a query with one SQL form, it keeps `runResultTransform`, `parentTable`, `preparedName`, `noop` and `noopResult`, except those `override` gives. So a copied shortcut resolves to what the shortcut does, as its type says: `count('films', all).copy().run(pool)` gives `4` on the docs schema, where Zapatos 6.6.1 gave the copy the default transform, so the rows: `[{ result: '4' }]`.

A copy compiles as a nested fragment. A copy of `selectExactlyOne()` keeps `LIMIT $1`<!-- probe: db.selectExactlyOne('films', db.all).copy() --> with `1`, and run on its own rejects on no rows. `lateral` gives a copy of each subquery its parent's `parentTable`.

From 8.0.0. A copy of `select()`, including the main query of `withCTEs()`, runs its `coalesce(json_agg(result), '[]')`<!-- probe: db.select('films', db.all).copy() --> and reads the array from the single row. You can assign a transform to that copy. If the select is prepared, its copies share a separate name, drawn by `prepared()`, and a copy given other `literals`, `expressions`, `parentTable` or `noop` draws its own. To choose the name, use `q.copy({ preparedName: 'films_agg' })`<!-- tsc: (q => …)(db.select('films', db.all).prepared('films_p')) -->.

## `withCTEs()` {#withCTEs}

```ts
withCTEs<Q extends SQLFragment<any, any>>(ctes: { [name: string]: SQLFragment<any, any> }, query: Q): Q
```

From 6.11.0. Puts CTEs before a query and keeps its result: with `recent` a `sql` fragment that selects films after 1990, `db.withCTEs({ recent }, db.count('films', …))` gives `WITH "recent" AS (SELECT "id" FROM "films" WHERE (("release_year" > $1))) SELECT count(*) AS result FROM "films"`<!-- probe: db.withCTEs({ recent: db.sql`SELECT ${'id'} FROM ${'films'} WHERE ${{ release_year: db.conditions.gt(1990) }}` }, db.count('films', db.sql`${'id'} IN (SELECT id FROM recent)`)) --> and resolves to a number.

- **Order**: the object's, so a CTE reads those before it; an integer key comes first, as `Object.keys` gives it.
- **Names**: each key is one name, never split on `.`, quoted as an [identifier](#identifiers) is: `'a.b'` gives `"a.b"`<!-- probe: db.withCTEs({ 'a.b': db.sql`SELECT 1` }, db.sql`SELECT 2`) -->, a `"` is doubled, and a key escaped by hand is kept, so `'a""b'` and `'a"b'` both name the CTE `a"b`. Two keys that Postgres reads as one name, such as these, or two equal in their first 63 characters, throw as the query compiles, before any query. Postgres keeps a name's first 63 bytes in the database's encoding, which pgcast does not know: two names equal only in those bytes, such as 32 `é` then `x` and 32 `é` then `y` in UTF-8, are left to Postgres, which refuses them (42712).
- **No CTE**: `withCTEs({}, query)` gives a copy of `query`, its own SQL, so a list built at run time needs no branch.
- **The result**: a [`copy()`](#copy) of `query`, of its type. It resolves to what `query` does, nested in a `lateral` or `extras` too, and is written in parentheses as an `extras` or `insert()` value where `query` is.
- **A no-op**: an `insert()` or `upsert()` of no row, as the query or as a CTE, is written `SELECT NULL::json AS result WHERE false`<!-- probe: db.withCTEs({ a: db.sql`SELECT 1` }, db.insert('films', [])) --> (`NULL::jsonb` through 7.x), a query of no row on any table, and the result is not a no-op, so its CTEs run; as the query, it resolves to `[]`.
- **`selectExactlyOne()`**: the result asks for one row, `LIMIT $1`<!-- probe: db.withCTEs({ a: db.sql`SELECT 1` }, db.selectExactlyOne('films', db.all)) --> with `1`, plus any ties with `withTies: true`, and rejects on none, as the shortcut alone does. Through 7.x, [`selectExactlyOneChecksForSecondRow`](/runtime-config#Config.selectExactlyOneChecksForSecondRow) made it ask for a second row at the top level and reject on one.
- **`select()`**: the result is still its rows query, `SELECT to_json("films".*) AS result FROM "films"`<!-- probe: db.withCTEs({ a: db.sql`SELECT 1` }, db.select('films', db.all)) --> after the `WITH`, and resolves to the same array. As a CTE or nested, it keeps its `json_agg`.
- **One `WITH`**: from 8.0.0, around another `withCTEs()` result, or a copy of one, its CTEs come after these in the same list, `WITH "a" AS (SELECT 1), "b" AS (SELECT 2) SELECT 3`<!-- probe: db.withCTEs({ a: db.sql`SELECT 1` }, db.withCTEs({ b: db.sql`SELECT 2` }, db.sql`SELECT 3`)) -->, and a name at both levels throws as the query compiles; through 7.x, two `WITH`s, refused (42601). A `sql` fragment that starts with a `WITH` of its own, or a [`truncate()`](/insert#truncate), Postgres refuses (42601).
- **Prepared**: never, nor are the CTEs and the query it nests, `{}` included, as a [name](#prepared) stands for one text. Call `prepared()` on the result. Over a list built at run time, one name would cover a text per list: name each text apart, or leave it unprepared.

Step by step, with an `insert()` as a CTE: [Put a CTE before a shortcut](/raw-sql#put-a-cte-before-a-shortcut).

## `RunResultForSQLFragment` {#RunResultForSQLFragment}

```ts
type RunResultForSQLFragment<F extends SQLFragment<any, any>>
```

The `RunResult` of `F`, with `undefined` read as `null`: a fragment nested as a `lateral` or `extras` value comes back as JSON, where a missing row is `null`. So `selectOne()`'s `crew.JSONSelectable | undefined` becomes `crew.JSONSelectable | null` there:

```ts twoslash
import * as db from 'pgcast/db';
import type pg from 'pg';
declare const pool: pg.Pool;
// ---cut---
const mentor = db.selectOne('crew', { id: db.parent('mentor_id') }, { alias: 'mentor' });

type Mentor = db.RunResultForSQLFragment<typeof mentor>;
const nameOf = (row: Mentor) => row?.name ?? 'no mentor';

const crew = await db.select('crew', db.all, { lateral: { mentor } }).run(pool);
const mentors = crew.map(member => nameOf(member.mentor));
```

## `Queryable` {#Queryable}

```ts
type Queryable = pg.ClientBase | pg.Pool
```

What `run()` takes from `pg`: a pool, a client, or the client a [`transaction()`](/transaction#transaction) gives its callback. Typed so, a query function runs on any of them:

<<< ./examples/plain/sql_queryable.ts{ts twoslash}

`Queryable` takes a transaction's client whatever its level: a function that needs `SERIALIZABLE` takes `pg.Pool | TxnClientForSerializable` instead ([`TxnClientForSerializable`](/transaction#TxnClientForSerializable), [Book inside a larger transaction](/retries#book-inside-a-larger-transaction)).

A function that runs queries on a client of another driver too takes a [`QueryableLike`](#QueryableLike).

## `QueryableLike` {#QueryableLike}

```ts
interface QueryableLike {
  query: (query: SQLQuery) => PromiseLike<{ rows: any[] }>
}
```

What `run()` takes, from 6.12.0: a [`Queryable`](#Queryable), or a client of any other driver whose `query()` takes `pg`'s query object, `{ text, values, name? }`, and resolves to the rows in `rows`, such as a migration tool's client or a test's fake. It needs no cast:

```ts twoslash
import * as db from 'pgcast/db';
// ---cut---
const migrationClient = {
  query: async (query: { text: string; values?: unknown[] }) => ({ rows: [] as any[] }),
};
const films = await db.select('films', db.all).run(migrationClient);
```

- The SQL is the same as on a `pg` pool, and so is the type `run()` resolves to, which assumes values parsed as `pg` parses them (`json` and `jsonb` to objects): a driver that returns `jsonb` as text resolves `select()` to a string, typed as its rows. `runResultTransform` gets what `query()` gives, as it comes.
- A driver that ignores `name` runs a prepared fragment unprepared.
- A `query()` that takes the text alone, as PGlite's `query(text, params)` does, does not compile, nor does a driver with no `query()`, as postgres.js: each needs an adapter, which pgcast has for both ([Drivers](/drivers)).
- [`transaction()`](/transaction#transaction) takes a `Queryable`, a `TxnClient`, or a [`PoolLike`](/transaction#PoolLike), whose client is a `QueryableLike` whose result also has a `command`, with a `release()` ([Another driver's pool](/transaction#another-drivers-pool)).
- `Queryable` is unchanged, and so, where `run`'s type is `SQLFragment`'s own, is a function typed for it assigned to `run`, overriding it, or given as a value typed `typeof fragment.run` or a `Pick<db.SQLFragment<…>, 'run'>` literal. Where TypeScript infers or reads `run`'s parameter instead, it is `QueryableLike`, and a body that reads a `pg` member on it no longer compiles: `query('SELECT 1')` with a string (TS2345), `rowCount` (TS2339), `query()`'s result returned as `run`'s `Promise` (TS2739). The paths:
  - an untyped arrow assigned to `run`, `fragment.run = async queryable => …`, or given as a value typed `typeof fragment.run`, a `Pick<db.SQLFragment<…>, 'run'>` literal or Vitest's `vi.spyOn(fragment, 'run').mockImplementation()`: typing the parameter `db.Queryable` keeps the type of Zapatos 6.6.1, except in the spy;
  - a generic or an `infer` that reads `run`'s parameter, `Parameters<typeof fragment.run>[0]` included: `.connect()` on it gives TS2339. Name `db.Queryable` instead of reading it off `run`;
  - a copy of `run`'s type as a function type, in Vitest's `mockImplementation()` or in a library's `.d.ts` that re-exports `run`: under `strictFunctionTypes`, a function typed for `Queryable` no longer compiles there (TS2345, TS2322). Cast in the body, `(queryable as db.Queryable).query('SELECT 1')`, or type the parameter `db.QueryableLike`.

## `SQL` {#SQL}

```ts
type SQL = SQLExpression | SQLExpression[]
```

The default `Interpolations` of `sql`: an expression, or an array of them. Each table of the generated schema has its own, `s.films.SQL`, which takes the names and Whereables of that table only; `cols()` and `vals()` of any value, as in Zapatos 6.6.1. From 6.11.0, once the schema is generated again, this holds on a table with a column named like a member of `String`, of a type that member fits (`length` a number): its `SQL` refuses any other string (2345), where one generated before takes any.

So `` db.sql<s.films.SQL>`INSERT INTO ${'films'} (${db.cols({ seat: 1 })}) VALUES (${db.vals({ seat: 1 })})` `` type-checks, and fails only in Postgres (42703: `films` has no `seat`).

`db.SQL` takes the Whereable of every table, so in a schema with a column named like a member of `String`, of a type that member fits (`length`, a number), it takes any string, as the Whereable of such a table given as `Interpolations` does. This is by design: a check in `db.SQL` refused a generic <code v-pre>${{ ...where, id }}</code> in `db.sql` on TypeScript 4.1, and one on `Interpolations` a forwarder `<I>(…) => db.sql<I>(…)` ([#674](https://github.com/AlexandreDemartin/pgcast/issues/674)). Give the table's `SQL`, which refuses it.

### `SQLExpression` {#SQLExpression}

```ts
type SQLExpression = Table | ColumnNames<Updatable | (keyof Updatable)[]> | ColumnValues<Updatable | any[]>
  | Whereable | Column | ParentColumn | GenericSQLExpression
```

One interpolation: a table or column name of any table, a Whereable, `parent()`, `cols()` / `vals()` of an Updatable, or a [`GenericSQLExpression`](#GenericSQLExpression), which takes `cols()` / `vals()` of any value.

### `GenericSQLExpression` {#GenericSQLExpression}

```ts
type GenericSQLExpression = SQLFragment<any, any> | Parameter | DefaultType | DangerousRawString
  | SelfType | ColumnNames<any> | ColumnValues<any>
```

The interpolations whose type is the same for every table: they fit in any table's `SQL`. `ColumnNames<any>` and `ColumnValues<any>` are among them, so the keys of `cols()` and `vals()` are not checked against the table.
