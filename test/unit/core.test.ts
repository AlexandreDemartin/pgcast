// Copyright (C) 2026 Alexandre Demartin
//
// Characterization of src/db/core.ts, compilation only (no database): the
// `text` + `values` of each branch of compileExpression, as Zapatos 6.6.1
// produces them. Execution: test/integration/core.test.ts.
// Hostile inputs are the subject of step 1.4 (test/unit/injection.test.ts).

import { isDeepStrictEqual } from 'node:util';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as db from '../../src/db';
import { sql, param, raw, cols, vals, parent, self, Default } from '../../src/db';
import { builtinObjects } from '../helpers/builtinObjects';
import { resetConfig } from '../helpers/config';

/** Compiles one interpolated expression on its own. */
const one = (expression: db.SQL) => sql`${expression}`.compile();

/** What calling `f` throws, or 'compiled'. */
const thrown = (f: () => unknown) => {
  try { f(); return 'compiled'; } catch (err) { return (err as Error).message; }
};

/** The class name and message of what calling `f` throws, or 'compiled'. */
const failure = (f: () => unknown) => {
  try { f(); return 'compiled'; } catch (err) { return { name: (err as Error).constructor.name, message: (err as Error).message }; }
};

const
  nullMessage = 'Interpolating `null` has no meaning in SQL: for a `NULL` value, interpolate `db.param(null)`; to filter on `NULL`, use `{ column: db.conditions.isNull }`; to match every row, give `db.all` as the whole filter of `select()` and its kin.',
  parentMessage = "`db.parent()` with no column has no meaning here: name the column, `db.parent('id')`, or give it as the value of a Whereable or `vals({…})` key, whose column it then takes.";

afterEach(resetConfig);

describe('identifiers (strings)', () => {
  it('quotes a simple identifier', () => {
    expect(one('users')).toMatchInlineSnapshot(`
      {
        "text": ""users"",
        "values": [],
      }
    `);
  });

  it('passes an already quoted identifier through unchanged', () => {
    expect(one('"OrderLines"')).toMatchInlineSnapshot(`
      {
        "text": ""OrderLines"",
        "values": [],
      }
    `);
  });

  it('splits a dotted identifier on every dot', () => {
    expect(one('public.users')).toMatchInlineSnapshot(`
      {
        "text": ""public"."users"",
        "values": [],
      }
    `);
    expect(one('a.b.c')).toMatchInlineSnapshot(`
      {
        "text": ""a"."b"."c"",
        "values": [],
      }
    `);
  });

  it('doubles an embedded double quote', () => {
    // as quote_ident: `a"b` compiles to `"a""b"`, not `"a"b"` as in 6.6.1 (injection matrix: test/unit/injection.test.ts)
    expect(one('a"b')).toMatchInlineSnapshot(`
      {
        "text": ""a""b"",
        "values": [],
      }
    `);
    expect(one('s.a"b')).toEqual({ text: '"s"."a""b"', values: [] });
  });

  it('writes a string as before if 6.6.1 compiled it to quoted identifiers only', () => {
    // a hand-escaped `a""b` named the column `a"b` under 6.6.1, and still does
    expect(one('a""b')).toEqual({ text: '"a""b"', values: [] });
    expect(one('s.a""b')).toEqual({ text: '"s"."a""b"', values: [] });
    expect(one('a"."b')).toEqual({ text: '"a"".""b"', values: [] });
  });

  it('writes a string that is already a well-formed quoted name as is', () => {
    // `"; DROP TABLE t; --"` is one quoted name too, the column `; DROP TABLE t; --`, as under 6.6.1
    for (const name of ['"a"', '"a"."b"', '"a""b"', '"a.b"', '"a" . "b"', '"a"\n.\n"b"', '"s"."t"."c"', '"; DROP TABLE t; --"'])
      expect(one(name), name).toEqual({ text: name, values: [] });
    // after the first part, a part may also be unquoted or `U&` quoted, as Postgres lexes it
    for (const name of ['"s".t."c"', '"s" . t . "c"', '"s".a$1.é."c"', '"t".U&"c"', '"t".u&"c"', '"s".t.U&"c"', '"t".U&"\\0063"'])
      expect(one(name), name).toEqual({ text: name, values: [] });
  });

  it('quotes any other string that starts and ends with a double quote like any other name', () => {
    // 6.6.1 wrote each of these as is, as it did anything that started and ended with `"`
    expect(one('"a" FROM t; DROP TABLE t; SELECT "a"')).toEqual({ text: '"""a"" FROM t; DROP TABLE t; SELECT ""a"""', values: [] });
    expect(one('"a" || "b"')).toEqual({ text: '"""a"" || ""b"""', values: [] });
    expect(one('"a"/**/."b"')).toEqual({ text: '"""a""/**/"."""b"""', values: [] });
    // a `UESCAPE` clause, a space after `U&` (`U & "b"`, an expression) or an unquoted part that is not an identifier
    expect(one(`"t".U&"c" UESCAPE '!' || "d"`)).toEqual({ text: `"""t"""."U&""c"" UESCAPE '!' || ""d"""`, values: [] });
    expect(one('"t".U& "c"')).toEqual({ text: '"""t"""."U& ""c"""', values: [] });
    expect(one('"t".$1."c"')).toEqual({ text: '"""t"""."$1"."""c"""', values: [] });
    expect(one('"')).toEqual({ text: '""""', values: [] });
    // as for `a""b`, a name that compiles to quoted names only is written so: `""` gives the column `"`
    expect(one('""')).toEqual({ text: '""""', values: [] });
  });
});

describe('raw and arrays', () => {
  it('inlines a raw string as is', () => {
    expect(one(raw('now() - interval \'1 day\''))).toMatchInlineSnapshot(`
      {
        "text": "now() - interval '1 day'",
        "values": [],
      }
    `);
  });

  it('compiles the elements of an array one after the other, with no separator', () => {
    expect(one(['users', raw(' / '), param(1), sql` + ${param(2)}`])).toMatchInlineSnapshot(`
      {
        "text": ""users" / $1 + $2",
        "values": [
          1,
          2,
        ],
      }
    `);
  });

  it('compiles an empty array to nothing', () => {
    expect(sql`SELECT 1${[]}`.compile()).toMatchInlineSnapshot(`
      {
        "text": "SELECT 1",
        "values": [],
      }
    `);
  });
});

describe('param', () => {
  it('numbers the placeholders from $1, across nested fragments', () => {
    expect(sql`${param('a')}, ${sql`${param('b')}, ${param('c')}`}, ${param('d')}`.compile()).toMatchInlineSnapshot(`
      {
        "text": "$1, $2, $3, $4",
        "values": [
          "a",
          "b",
          "c",
          "d",
        ],
      }
    `);
  });

  it('without a cast: a plain placeholder, the value untouched (arrays and objects included)', () => {
    const date = new Date(0);
    expect(sql`${param(1)}, ${param(null)}, ${param(undefined)}, ${param([1, 2])}, ${param({ a: 1 })}, ${param(date)}`.compile())
      .toMatchInlineSnapshot(`
        {
          "text": "$1, $2, $3, $4, $5, $6",
          "values": [
            1,
            null,
            undefined,
            [
              1,
              2,
            ],
            {
              "a": 1,
            },
            1970-01-01T00:00:00.000Z,
          ],
        }
      `);
  });

  it('with a text cast: CAST($n AS "type"), each part of the type quoted, its array bounds after it', () => {
    expect(one(param('2026-01-01', 'date'))).toMatchInlineSnapshot(`
      {
        "text": "CAST($1 AS "date")",
        "values": [
          "2026-01-01",
        ],
      }
    `);
    expect(one(param('ok', 'public.mood'))).toEqual({ text: 'CAST($1 AS "public"."mood")', values: ['ok'] });
    expect(one(param([1], 'int4[]'))).toEqual({ text: 'CAST($1 AS "int4"[])', values: [[1]] });
    expect(one(param([[1]], 'int4[3][]'))).toEqual({ text: 'CAST($1 AS "int4"[3][])', values: [[[1]]] });
    expect(one(param(['ok'], 'public.mood[]'))).toEqual({ text: 'CAST($1 AS "public"."mood"[])', values: [['ok']] });
    expect(one(param([1], 'pg_catalog"."int4[]'))).toEqual({ text: 'CAST($1 AS "pg_catalog"."int4"[])', values: [[1]] });
    // a type already quoted is written as is, so a name that holds a `.` stays reachable
    expect(one(param('ok', '"public"."mood"'))).toEqual({ text: 'CAST($1 AS "public"."mood")', values: ['ok'] });
    expect(one(param('x', '"a.b"'))).toEqual({ text: 'CAST($1 AS "a.b")', values: ['x'] });
    // no part is written unquoted, so the grammar's aliases are not types: `"int"` does not exist, `"char"` is not char(1)
    expect(one(param([1], 'int[]'))).toEqual({ text: 'CAST($1 AS "int"[])', values: [[1]] });
    expect(one(param('x', 'char'))).toEqual({ text: 'CAST($1 AS "char")', values: ['x'] });
  });

  it('with a text cast outside that grammar: one quoted identifier, its bounds after it only as `[]` or `[n]`', () => {
    const text = (cast: string) => one(param(1, cast)).text;
    expect(text('double precision')).toBe('CAST($1 AS "double precision")');
    expect(text('timestamp with time zone')).toBe('CAST($1 AS "timestamp with time zone")');
    expect(text('varchar(10)')).toBe('CAST($1 AS "varchar(10)")');
    expect(text('int4 ARRAY')).toBe('CAST($1 AS "int4 ARRAY")');
    expect(text('int4 []')).toBe('CAST($1 AS "int4 "[])');
    expect(text('int4[ ]')).toBe('CAST($1 AS "int4[ ]")');
    expect(text('int4[-1]')).toBe('CAST($1 AS "int4[-1]")');
    expect(text('int4[0x10]')).toBe('CAST($1 AS "int4[0x10]")');
    expect(text('int4[[]]')).toBe('CAST($1 AS "int4[[]]")');
    expect(text('int4[]x')).toBe('CAST($1 AS "int4[]x")');
  });

  it('with a text cast that is well-formed once quoted: written as is, as in 6.6.1', () => {
    expect(one(param('1', 'pg_catalog"."int4'))).toEqual({ text: 'CAST($1 AS "pg_catalog"."int4")', values: ['1'] });
    // with a `"`, `.` does not split: the cast is one name, `"` doubled, unless it is well-formed as above
    expect(one(param('1', 's.a"b'))).toEqual({ text: 'CAST($1 AS "s.a""b")', values: ['1'] });
    // well-formed once quoted comes before already quoted: `""""` is the type `""`, as in 6.6.1, not the type `"`
    expect(one(param('1', '""""'))).toEqual({ text: 'CAST($1 AS """""")', values: ['1'] });
  });

  describe('with a text cast that leaves a part of the name empty', () => {
    // Postgres refuses `""` (42601, zero-length delimited identifier), wherever it stands; 6.6.1 wrote
    // CAST($1 AS "") and CAST($1 AS "public.") (42704), unless castArrayParamsToJson or castObjectParamsToJson
    // dropped the cast for "json", which #36 changed
    const emptyName = (cast: string, type: string) => ({
      name: 'Error',
      message: `param() cast '${cast}' gives an empty name, ${type}, which Postgres refuses: name each part of the type, as in 'int4' or 'public.mood', or leave the cast out`,
    });

    it('throws while compiling, naming the cast and the name it gives', () => {
      expect(failure(() => one(param(1, '')))).toEqual(emptyName('', '""'));
      expect(failure(() => one(param([1], '[]')))).toEqual(emptyName('[]', '""[]'));
      expect(failure(() => one(param([1], '[3]')))).toEqual(emptyName('[3]', '""[3]'));
      expect(failure(() => one(param('ok', 'public.')))).toEqual(emptyName('public.', '"public".""'));
      expect(failure(() => one(param(1, '.int4')))).toEqual(emptyName('.int4', '""."int4"'));
      expect(failure(() => one(param(1, 'pg_catalog..int4')))).toEqual(emptyName('pg_catalog..int4', '"pg_catalog".""."int4"'));
      expect(failure(() => one(param(1, '.')))).toEqual(emptyName('.', '"".""'));
      expect(failure(() => one(param([1], '.int4[]')))).toEqual(emptyName('.int4[]', '""."int4"[]'));
      expect(failure(() => one(new db.Parameter(1, '')))).toEqual(emptyName('', '""'));
    });

    it('throws under castArrayParamsToJson and castObjectParamsToJson too, on a scalar, an array and a plain object', () => {
      db.setConfig({ castArrayParamsToJson: true, castObjectParamsToJson: true });
      for (const value of [1, [1, 2], { a: 1 }]) {
        expect(failure(() => one(param(value, '')))).toEqual(emptyName('', '""'));
        expect(failure(() => one(param(value, '[]')))).toEqual(emptyName('[]', '""[]'));
        expect(failure(() => one(param(value, 'public.')))).toEqual(emptyName('public.', '"public".""'));
      }
    });

    it('a name of spaces or of quotes is not empty, and compiles as before', () => {
      expect(one(param(1, ' '))).toEqual({ text: 'CAST($1 AS " ")', values: [1] });
      expect(one(param(1, 'public .mood'))).toEqual({ text: 'CAST($1 AS "public "."mood")', values: [1] });
      expect(one(param(1, '"public."'))).toEqual({ text: 'CAST($1 AS "public.")', values: [1] });
      expect(one(param(1, '""'))).toEqual({ text: 'CAST($1 AS """")', values: [1] });
    });

    it('building the query does not throw; .run() rejects before any query', async () => {
      const queryable = { query: vi.fn() };
      const q = db.select('users', { display_name: param('Ada', '') });
      await expect(q.run(queryable as any)).rejects.toThrow(emptyName('', '""').message);
      const err = await sql`SELECT ${param(1, 'public.')}`.run(queryable as any).catch((e: unknown) => e);
      // a plain Error, not pg's DatabaseError: no SQLSTATE code
      expect((err as Error).constructor).toBe(Error);
      expect((err as { code?: string }).code).toBeUndefined();
      expect(queryable.query).not.toHaveBeenCalled();
    });
  });

  it('with true: arrays and plain objects are JSON-stringified and cast to json', () => {
    expect(sql`${param([1, 'a'], true)}, ${param({ a: [1] }, true)}`.compile()).toMatchInlineSnapshot(`
      {
        "text": "CAST($1 AS "json"), CAST($2 AS "json")",
        "values": [
          "[1,"a"]",
          "{"a":[1]}",
        ],
      }
    `);
  });

  it('characterization: with true, a scalar or a non-plain object is neither stringified nor cast', () => {
    // characterization: cast `true` only acts on arrays and POJOs; anything else is a plain placeholder
    expect(sql`${param('a', true)}, ${param(1, true)}, ${param(new Date(0), true)}, ${param(null, true)}`.compile())
      .toMatchInlineSnapshot(`
        {
          "text": "$1, $2, $3, $4",
          "values": [
            "a",
            1,
            1970-01-01T00:00:00.000Z,
            null,
          ],
        }
      `);
  });

  it('with false: never JSON, whatever the config', () => {
    db.setConfig({ castArrayParamsToJson: true, castObjectParamsToJson: true });
    expect(sql`${param([1], false)}, ${param({ a: 1 }, false)}`.compile()).toMatchInlineSnapshot(`
      {
        "text": "$1, $2",
        "values": [
          [
            1,
          ],
          {
            "a": 1,
          },
        ],
      }
    `);
  });

  it('castArrayParamsToJson: arrays only', () => {
    db.setConfig({ castArrayParamsToJson: true });
    expect(sql`${param([1, 2])}, ${param({ a: 1 })}`.compile()).toMatchInlineSnapshot(`
      {
        "text": "CAST($1 AS "json"), $2",
        "values": [
          "[1,2]",
          {
            "a": 1,
          },
        ],
      }
    `);
  });

  it('castObjectParamsToJson: plain objects only', () => {
    db.setConfig({ castObjectParamsToJson: true });
    expect(sql`${param([1, 2])}, ${param({ a: 1 })}, ${param(new Date(0))}`.compile()).toMatchInlineSnapshot(`
      {
        "text": "$1, CAST($2 AS "json"), $3",
        "values": [
          [
            1,
            2,
          ],
          "{"a":1}",
          1970-01-01T00:00:00.000Z,
        ],
      }
    `);
  });

  it('a string cast wins over castArrayParamsToJson: an array type sends the array', () => {
    // 6.6.1 dropped the cast: CAST($1 AS "json") with '[1,2]', which `int4[] =` and `@>` refuse
    db.setConfig({ castArrayParamsToJson: true });
    expect(one(param([1, 2], 'int4[]'))).toEqual({ text: 'CAST($1 AS "int4"[])', values: [[1, 2]] });
  });

  it('a string cast wins over castArrayParamsToJson: any other type keeps the JSON', () => {
    // 6.6.1: CAST($1 AS "json"), the same value
    db.setConfig({ castArrayParamsToJson: true });
    expect(one(param([1, 2], 'jsonb'))).toEqual({ text: 'CAST($1 AS "jsonb")', values: ['[1,2]'] });
  });

  it('a string cast wins over castObjectParamsToJson, and keeps the JSON', () => {
    // 6.6.1: CAST($1 AS "json"), the same value, which `jsonb =` and `@>` refuse
    db.setConfig({ castObjectParamsToJson: true });
    expect(one(param({ a: 1 }, 'jsonb'))).toEqual({ text: 'CAST($1 AS "jsonb")', values: ['{"a":1}'] });
  });

  it('an array cast on a plain object keeps the JSON under castObjectParamsToJson', () => {
    db.setConfig({ castArrayParamsToJson: true, castObjectParamsToJson: true });
    expect(one(param({ a: 1 }, 'jsonb[]'))).toEqual({ text: 'CAST($1 AS "jsonb"[])', values: ['{"a":1}'] });
  });

  it('castArrayParamsToJson alone, with a string cast: an array follows it, a plain object is sent as it is', () => {
    db.setConfig({ castArrayParamsToJson: true, castObjectParamsToJson: false });
    expect(sql`${param([1, 2], 'jsonb')}, ${param([1, 2], 'int4[]')}, ${param({ a: 1 }, 'jsonb')}, ${param({ a: 1 }, 'jsonb[]')}`.compile())
      .toEqual({
        text: 'CAST($1 AS "jsonb"), CAST($2 AS "int4"[]), CAST($3 AS "jsonb"), CAST($4 AS "jsonb"[])',
        values: ['[1,2]', [1, 2], { a: 1 }, { a: 1 }],
      });
  });

  it('castObjectParamsToJson alone, with a string cast: a plain object follows it, an array is sent as it is', () => {
    db.setConfig({ castArrayParamsToJson: false, castObjectParamsToJson: true });
    expect(sql`${param([1, 2], 'jsonb')}, ${param([1, 2], 'int4[]')}, ${param({ a: 1 }, 'jsonb')}, ${param({ a: 1 }, 'jsonb[]')}`.compile())
      .toEqual({
        text: 'CAST($1 AS "jsonb"), CAST($2 AS "int4"[]), CAST($3 AS "jsonb"), CAST($4 AS "jsonb"[])',
        values: [[1, 2], [1, 2], '{"a":1}', '{"a":1}'],
      });
  });

  it('a string cast with no config, true, false and no cast are unchanged by the config', () => {
    db.setConfig({ castArrayParamsToJson: true, castObjectParamsToJson: true });
    expect(sql`${param([1])}, ${param([1], true)}, ${param([1], false)}, ${param({ a: 1 })}, ${param('x', 'text')}`.compile())
      .toEqual({ text: 'CAST($1 AS "json"), CAST($2 AS "json"), $3, CAST($4 AS "json"), CAST($5 AS "text")', values: ['[1]', '[1]', [1], '{"a":1}', 'x'] });
    db.setConfig({ castArrayParamsToJson: false, castObjectParamsToJson: false });
    expect(sql`${param([1, 2], 'jsonb')}, ${param({ a: 1 }, 'jsonb')}`.compile())
      .toEqual({ text: 'CAST($1 AS "jsonb"), CAST($2 AS "jsonb")', values: [[1, 2], { a: 1 }] });
  });
});

describe('Default, self, parent', () => {
  it('Default compiles to DEFAULT', () => {
    expect(one(Default)).toMatchInlineSnapshot(`
      {
        "text": "DEFAULT",
        "values": [],
      }
    `);
  });

  it('self compiles to the current column of a Whereable', () => {
    expect(one({ display_name: sql`lower(${self}) = ${param('ada')}` })).toMatchInlineSnapshot(`
      {
        "text": "((lower("display_name") = $1))",
        "values": [
          "ada",
        ],
      }
    `);
  });

  it('parent(column) and parent() compile against the parent table of a nested query', () => {
    const nested = sql`${{ owner_id: parent('id') }} AND ${{ id: parent() }}`.copy({ parentTable: 'users' });
    expect(nested.compile()).toMatchInlineSnapshot(`
      {
        "text": "("owner_id" = "users"."id") AND ("id" = "users"."id")",
        "values": [],
      }
    `);
  });

  it('parent() inside a fragment of a Whereable takes the current column', () => {
    const nested = sql`${{ manager_id: sql`${self} = ${parent()}` }}`.copy({ parentTable: 'users' });
    expect(nested.compile()).toMatchInlineSnapshot(`
      {
        "text": "(("manager_id" = "users"."manager_id"))",
        "values": [],
      }
    `);
  });
});

describe('cols and vals', () => {
  it('cols of an array: quoted names, in array order', () => {
    expect(one(cols(['email', 'display_name', 'public.users']))).toMatchInlineSnapshot(`
      {
        "text": ""email", "display_name", "public"."users"",
        "values": [],
      }
    `);
  });

  it('cols of an object: its keys, sorted', () => {
    expect(one(cols({ zeta: 1, alpha: 2, Mid: 3 }))).toMatchInlineSnapshot(`
      {
        "text": ""Mid", "alpha", "zeta"",
        "values": [],
      }
    `);
  });

  it('vals of an object: values in the sorted key order; SQLFragment, Parameter and Default kept', () => {
    const values = { zeta: 1, alpha: sql`now()`, mid: param('x', 'text'), beta: Default, gamma: sql`${self} + 1` };
    expect(sql`(${cols(values)}) = (${vals(values)})`.compile()).toMatchInlineSnapshot(`
      {
        "text": "("alpha", "beta", "gamma", "mid", "zeta") = (now(), DEFAULT, "gamma" + 1, CAST($1 AS "text"), $2)",
        "values": [
          "x",
          1,
        ],
      }
    `);
  });

  it('vals of an array: plain values become parameters, SQLFragments are kept', () => {
    expect(one(vals([1, 'a', sql`now()`, null]))).toMatchInlineSnapshot(`
      {
        "text": "$1, $2, now(), $3",
        "values": [
          1,
          "a",
          null,
        ],
      }
    `);
  });

  it('vals of an array compiles a Parameter as it is, and Default as DEFAULT', () => {
    // as vals of an object does; 6.6.1 wrapped both in another parameter, sent as '{"value":1}' and 'Symbol(DEFAULT)'
    expect(one(vals([param(1), param('a', 'text'), Default, 2]))).toMatchInlineSnapshot(`
      {
        "text": "$1, CAST($2 AS "text"), DEFAULT, $3",
        "values": [
          1,
          "a",
          2,
        ],
      }
    `);
  });

  it('vals of an array throws on Default in a Whereable: a filter has no default', () => {
    expect(() => one({ id: db.conditions.isIn([1, Default]) })).toThrowErrorMatchingInlineSnapshot(`[Error: \`db.Default\` has no meaning as an item of \`vals([…])\` in a column's value, in a filter (as \`isIn()\` writes it) or in a \`sql\` fragment value of \`vals({…})\`, so of \`insert()\`, \`upsert()\` or \`update()\`: in a filter, leave the key out, or compare with a value; in a write, give \`db.Default\` as the value itself, \`{ column: db.Default }\`.]`);
  });

  it('vals of an array throws on raw, cols and vals within a column\'s value, a filter\'s or a write\'s: they are no values', () => {
    // 6.6.1 sent them as JSON ('{"value":"1"}'): no row on a text column, every row with isNotIn, 22P02 on the
    // others; so does vals([…]) in a fragment value of vals of an object, as for Default
    expect(new Set([raw('1'), cols('x'), vals('x')].flatMap(value => [
      () => sql`${{ owner_id: db.conditions.isIn([1, value]) }}`.copy({ parentTable: 'users' }).compile(),
      () => one({ owner_id: db.conditions.isNotIn([value]) }),
      () => one(vals({ role: sql`${vals([value])}` })),
    ].map(thrown)))).toMatchInlineSnapshot(`
      Set {
        "\`db.raw()\`, \`db.cols()\` and \`db.vals()\` have no meaning as an item of \`vals([…])\` in a column's value, in a filter (as \`isIn()\` writes it) or in a \`sql\` fragment value of \`vals({…})\`, so of \`insert()\`, \`upsert()\` or \`update()\`: for SQL, write it in a \`sql\` fragment value, outside \`vals([…])\` (in a filter or in \`update()\`, \`db.self\` there stands for the column); for a value, give the value itself, or \`db.param()\`.",
      }
    `);
  });

  it('vals of an array throws on raw, cols and vals outside a column\'s value too: a template\'s, an updateValues\'', () => {
    // 6.6.1 and pgcast until #665 sent them as JSON: `{"value":"now()"}` stored in a text column, left by #108
    const wrapperInBareVals = '`db.raw()`, `db.cols()` and `db.vals()` have no meaning as an item of `vals([…])` outside a column\'s value, as in a `sql` template of your own or in `upsert()` `updateValues`: for SQL, write it outside `vals([…])` (in `updateValues`, as the value itself); for a value, give the value itself, or `db.param()`.';
    expect(new Set([raw('now()'), cols(['a']), vals([1])].flatMap(value => [
      () => one(vals([1, value])),
      () => sql`INSERT INTO "users" ("display_name") VALUES (${vals([value])})`.compile(),
    ].map(thrown)))).toEqual(new Set([wrapperInBareVals]));
  });

  it('vals of an array compiles parent() as the parent column, as a Whereable value does', () => {
    // 6.6.1 wrapped it in a parameter, sent as '{"value":"id"}' (#107); parent() takes the column of the filter
    const c = db.conditions;
    const nested = sql`${{ owner_id: c.isIn([parent('id'), 2]), id: c.isNotIn([parent()]), manager_id: sql`${self} IN (${vals([parent('id')])})` }}`;
    expect(nested.copy({ parentTable: 'users' }).compile()).toMatchInlineSnapshot(`
      {
        "text": "(("id" NOT IN ("users"."id")) AND ("manager_id" IN ("users"."id")) AND ("owner_id" IN ("users"."id", $1)))",
        "values": [
          2,
        ],
      }
    `);
    expect(sql`${vals([1, parent('id')])}`.copy({ parentTable: 'users' }).compile()).toMatchInlineSnapshot(`
      {
        "text": "$1, "users"."id"",
        "values": [
          1,
        ],
      }
    `);
  });

  it('vals of an object compiles parent() as the parent column in a nested query, as vals of an array does', () => {
    // 6.6.1 wrapped it in a parameter, sent as '{"value":"id"}' (#259); parent() takes the column of its key
    expect(sql`(${vals({ a: parent('id'), b: parent(), c: 1 })})`.copy({ parentTable: 'users' }).compile()).toMatchInlineSnapshot(`
      {
        "text": "("users"."id", "users"."b", $1)",
        "values": [
          1,
        ],
      }
    `);
  });

  it('vals of an object throws on parent() outside a nested query, as vals of an array does', () => {
    // 6.6.1 sent it as JSON ('{"value":"id"}', '{}'), the writes of insert(), upsert() and update() included (#259)
    expect(new Set([parent('id'), parent()].map(value => thrown(() => one(vals({ a: 1, b: value })))))).toMatchInlineSnapshot(`
      Set {
        "The 'parent' table alias has no meaning here",
      }
    `);
  });

  it('vals of an object throws on raw, cols and vals, in a nested query or not: they are no values', () => {
    // 6.6.1 sent each as JSON ('{"value":…}'), the writes of insert(), upsert() and update() included (#259)
    expect(new Set([raw('now()'), cols(['a']), cols({ a: 1 }), vals([1]), vals({ a: 1 })].flatMap(value => [
      () => one(vals({ a: value })),
      () => sql`${vals({ a: 1, b: value })}`.copy({ parentTable: 'users' }).compile(),
      () => one({ id: sql`${vals({ a: value })}` }),
    ].map(thrown)))).toMatchInlineSnapshot(`
      Set {
        "\`db.raw()\`, \`db.cols()\` and \`db.vals()\` have no meaning as a value in \`vals({…})\`, so as an \`insert()\`, \`upsert()\` or \`update()\` value, nor in a \`sql\` template of your own (\`VALUES (…)\` or a filter's \`IN (…)\`): to write SQL, use a \`sql\` fragment value (in \`update()\`, \`db.self\` there stands for the column); to write a value, give the value itself, or \`db.param()\`.",
      }
    `);
  });

  it('vals of an array throws on self within a column\'s value, a filter\'s or a write\'s: self is the column, not a value', () => {
    // 6.6.1 sent 'Symbol(self)'; so does vals([self]) in a fragment value of vals of an object, as for Default
    expect(() => one({ display_name: db.conditions.isIn(['Ada', self]) })).toThrowErrorMatchingInlineSnapshot(`[Error: \`db.self\` has no meaning as an item of \`vals([…])\` in a column's value, in a filter (as \`isIn()\` writes it) or in a \`sql\` fragment value of \`vals({…})\`, so of \`insert()\`, \`upsert()\` or \`update()\`: give a value; in a filter or in \`update()\`, write \`db.self\` in a \`sql\` fragment value, outside \`vals([…])\`, where it stands for the column.]`);
    expect(() => one(vals({ role: sql`${vals([self])}` }))).toThrowErrorMatchingInlineSnapshot(`[Error: \`db.self\` has no meaning as an item of \`vals([…])\` in a column's value, in a filter (as \`isIn()\` writes it) or in a \`sql\` fragment value of \`vals({…})\`, so of \`insert()\`, \`upsert()\` or \`update()\`: give a value; in a filter or in \`update()\`, write \`db.self\` in a \`sql\` fragment value, outside \`vals([…])\`, where it stands for the column.]`);
  });

  it('vals([self]) and vals({ a: self }) throw outside a filter too, so as a write value', () => {
    // 6.6.1 and pgcast until #665 sent 'Symbol(self)', stored in a text column; left by #106
    expect({ vals: thrown(() => one(vals([self]))), valsObject: thrown(() => one(vals({ a: self }))) }).toEqual({
      vals: '`db.self` has no meaning as an item of `vals([…])` outside a column\'s value, as in a `sql` template of your own or in `upsert()` `updateValues`: give a value; in `updateValues`, to read a column, qualify it with its table, `table.column`, or with `EXCLUDED` for the row proposed, `EXCLUDED.column`.',
      valsObject: '`db.self` has no meaning as a value in `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, nor in a `sql` template of your own (`VALUES (…)` or a filter\'s `IN (…)`): give a value; in `update()`, write `db.self` in a `sql` fragment value, where it stands for the column; in `upsert()` `updateValues`, to read a column, qualify it with its table, `table.column`, or with `EXCLUDED` for the row proposed, `EXCLUDED.column`.',
    });
  });

  it('characterization: param(self), param(Default) and, outside a column\'s value, vals([Default]) are kept', () => {
    // param() is a parameter the caller asked for: pg sends 'Symbol(self)' and 'Symbol(DEFAULT)'; vals([Default])
    // with no current column is `DEFAULT`, as in a query that inserts by hand (#106, #665)
    expect({ param: one(param(self)), paramDefault: one(param(Default)), valsDefault: one(vals([1, Default])) }).toEqual({
      param: { text: '$1', values: [self] }, paramDefault: { text: '$1', values: [Default] },
      valsDefault: { text: '$1, DEFAULT', values: [1] },
    });
  });

  it('vals of an array throws on Default in a fragment value of vals of an object, whose key sets the current column', () => {
    // the fragment is compiled with its key as the current column, as in a Whereable; 6.6.1 sent 'Symbol(DEFAULT)'
    expect(() => one(vals({ role: sql`${vals([Default])}` }))).toThrowErrorMatchingInlineSnapshot(`[Error: \`db.Default\` has no meaning as an item of \`vals([…])\` in a column's value, in a filter (as \`isIn()\` writes it) or in a \`sql\` fragment value of \`vals({…})\`, so of \`insert()\`, \`upsert()\` or \`update()\`: in a filter, leave the key out, or compare with a value; in a write, give \`db.Default\` as the value itself, \`{ column: db.Default }\`.]`);
  });

  // 6.6.1 compiled a primitive as the object it boxes to: a string to its character indexes as names ("0", "1")
  // or to its characters as values ('i', 'd'), any other primitive to nothing; undefined threw a TypeError (#244)
  const
    primitives: Record<string, unknown> = {
      string: 'id', oneCharacter: '5', emptyString: '', number: 42, zero: 0, boolean: true,
      bigint: (globalThis as any).BigInt(10), symbol: Symbol('s'), undefined: undefined,
    },
    colsMessage = (kind: string) => `\`db.cols()\` takes an object or an array, not \`${kind}\`: for one column, write \`db.cols([name])\`; for a row of \`insert()\`, \`upsert()\` or \`update()\`, give an object.`,
    valsMessage = (kind: string) => `\`db.vals()\` takes an object or an array, not \`${kind}\`: for one value, write \`db.vals([value])\`; for a row of \`insert()\`, \`upsert()\` or \`update()\`, give an object.`;

  it('cols and vals of a primitive throw, in a sql template, a nested fragment and a lateral subquery', () => {
    const outcomes: string[] = [];
    for (const [name, x] of Object.entries(primitives))
      for (const [fn, wrap, message] of [['cols', cols, colsMessage], ['vals', vals, valsMessage]] as const) {
        const places = {
          template: () => sql`SELECT ${wrap(x)}`.compile(),
          nested: () => sql`SELECT ${sql`(${wrap(x)})`}`.compile(),
          lateral: () => db.select('users', db.all, { lateral: { n: sql`SELECT ${wrap(x)}` } }).compile(),
        };
        for (const [place, f] of Object.entries(places)) {
          const outcome = failure(f);
          if (JSON.stringify(outcome) !== JSON.stringify({ name: 'Error', message: message(typeof x) }))
            outcomes.push(`${fn} ${name} ${place}: ${JSON.stringify(outcome)}`);
        }
      }
    expect(outcomes).toEqual([]);
  });

  it('cols and vals of a primitive throw before writing anything for it', () => {
    const result = { text: '', values: [] };
    expect(failure(() => sql`SELECT ${param(1)}, ${vals('id')}`.compile(result))).toEqual({ name: 'Error', message: valsMessage('string') });
    expect(result).toEqual({ text: 'SELECT $1, ', values: [1] });
  });

  it('rejects run() on a string row of insert(), upsert() and update(), or in updateValues, with no query sent', async () => {
    const queryable = { query: vi.fn() } as any;
    const queries = {
      insert: db.insert('users', 'ab' as any),
      upsert: db.upsert('users', 'ab' as any, 'email'),
      update: db.update('users', 'ab' as any, { id: 1 }),
      updateValuesCols: db.upsert('users', { email: 'a@b', display_name: 'A' }, 'email', { updateValues: { display_name: cols('display_name') } }),
      updateValuesVals: db.upsert('users', { email: 'a@b', display_name: 'A' }, 'email', { updateValues: { display_name: vals('display_name') } }),
    };
    const outcomes: Record<string, string> = {};
    for (const [name, q] of Object.entries(queries))
      outcomes[name] = await q.run(queryable).then(() => 'ran', (err: Error) => err.message);
    expect(outcomes).toEqual({
      insert: colsMessage('string'), upsert: colsMessage('string'), update: colsMessage('string'),
      updateValuesCols: colsMessage('string'), updateValuesVals: valsMessage('string'),
    });
    expect(queryable.query).not.toHaveBeenCalled();
  });

  it('rejects run() on a string or another primitive as the columns of an aggregate, with no query sent', async () => {
    // 6.6.1 sent count("0", "1"), or count() for 42; columnsRefusal refuses it in its own terms before cols() does (#469)
    const queryable = { query: vi.fn() } as any;
    const queries = {
      // @ts-expect-error a string columns
      count: db.count('users', db.all, { columns: 'id' }),
      // @ts-expect-error a string columns
      sum: db.sum('accounts', db.all, { columns: 'balance' }),
      // @ts-expect-error a string columns
      avg: db.avg('accounts', db.all, { columns: 'balance' }),
      // @ts-expect-error a string columns
      min: db.min('accounts', db.all, { columns: 'balance' }),
      // @ts-expect-error a string columns
      max: db.max('accounts', db.all, { columns: 'balance' }),
      // @ts-expect-error a number columns
      countNumber: db.count('users', db.all, { columns: 42 }),
      // @ts-expect-error a string columns
      inLateral: db.select('users', db.all, { lateral: { n: db.count('users', db.all, { columns: 'id' }) } }),
    };
    const outcomes: Record<string, string> = {};
    for (const [name, q] of Object.entries(queries))
      outcomes[name] = await q.run(queryable).then(() => 'ran', (err: Error) => err.message);
    const aggregateMessage = (aggregate: string, kind: string) =>
      `${aggregate}() takes columns as an array, not ${kind}: pass columns: ['column']${aggregate === 'count' ? ' (leave columns out for count(*))' : ''}`;
    expect(outcomes).toEqual({
      count: aggregateMessage('count', 'string'), sum: aggregateMessage('sum', 'string'), avg: aggregateMessage('avg', 'string'),
      min: aggregateMessage('min', 'string'), max: aggregateMessage('max', 'string'), countNumber: aggregateMessage('count', 'number'),
      inLateral: aggregateMessage('count', 'string'),
    });
    expect(queryable.query).not.toHaveBeenCalled();
  });

  it('cols and vals of an object, an array, a function or a boxed string compile as before', () => {
    // a function and a String object are objects, not primitives: their own enumerable keys, as in 6.6.1
    const f = () => null;
    expect({
      colsObject: one(cols({ id: 1 })), valsObject: one(vals({ id: 1 })),
      colsArray: one(cols(['id'])), valsArray: one(vals(['id'])),
      colsFunction: one(cols(f)), valsFunction: one(vals(f)),
      colsBoxedString: one(cols(new String('id'))), valsBoxedString: one(vals(new String('id'))),
    }).toEqual({
      colsObject: { text: '"id"', values: [] }, valsObject: { text: '$1', values: [1] },
      colsArray: { text: '"id"', values: [] }, valsArray: { text: '$1', values: ['id'] },
      colsFunction: { text: '', values: [] }, valsFunction: { text: '', values: [] },
      colsBoxedString: { text: '"0", "1"', values: [] }, valsBoxedString: { text: '$1, $2', values: ['i', 'd'] },
    });
  });

  // 6.6.1 threw a TypeError from Object.keys(null), "Cannot convert undefined or null to object" (#341)
  it('cols and vals of null throw, in a sql template, a nested fragment, an IN list, a lateral subquery and updateValues', () => {
    const outcomes: Record<string, unknown> = {};
    for (const [fn, wrap] of [['cols', cols], ['vals', vals]] as const) {
      const places = {
        template: () => sql`SELECT ${wrap(null)}`.compile(),
        nested: () => sql`SELECT ${sql`(${wrap(null)})`}`.compile(),
        inList: () => sql`SELECT 1 WHERE ${'id'} IN (${wrap(null)})`.compile(),
        lateral: () => db.select('users', db.all, { lateral: { n: sql`SELECT ${wrap(null)}` } }).compile(),
        updateValues: () => db.upsert('users', { email: 'a@b', display_name: 'A' }, 'email', { updateValues: { display_name: wrap(null) } }).compile(),
      };
      for (const [place, f] of Object.entries(places)) outcomes[`${fn} ${place}`] = failure(f);
    }
    const c = { name: 'Error', message: colsMessage('null') }, v = { name: 'Error', message: valsMessage('null') };
    expect(outcomes).toEqual({
      'cols template': c, 'cols nested': c, 'cols inList': c, 'cols lateral': c, 'cols updateValues': c,
      'vals template': v, 'vals nested': v, 'vals inList': v, 'vals lateral': v, 'vals updateValues': v,
    });
  });

  it('cols and vals of null throw before writing anything for it', () => {
    const result = { text: '', values: [] };
    expect(failure(() => sql`SELECT ${param(1)}, ${cols(null)}`.compile(result))).toEqual({ name: 'Error', message: colsMessage('null') });
    expect(result).toEqual({ text: 'SELECT $1, ', values: [1] });
  });

  it('vals() of an array holding cols(null) throws as for any wrapper there, before cols(null) is compiled', () => {
    // a wrapper in an array outside a filter was a JSON parameter (#259), as in 6.6.1; it throws since #665
    expect(thrown(() => one(vals([cols(null)])))).toMatch(/^`db\.raw\(\)`, `db\.cols\(\)` and `db\.vals\(\)` have no meaning as an item of `vals\(\[…\]\)` outside a column's value/);
  });

  // 6.6.1 compiled a built-in as an object of its own enumerable keys: with none, to nothing (`SELECT  FROM users`,
  // which Postgres runs, or `ROW()`); a Buffer to its byte indexes as names and its bytes as values, so that a
  // one-byte Buffer was stored as `97`. Both now throw (#529). A built-in with own enumerable keys, a typed array's
  // indexes included, still compiles to them, as a plain object does
  const
    builtinColsMessage = (name: string) => `\`db.cols()\` takes an object or an array, not a built-in \`${name}\` with no own enumerable key, which would compile to nothing: for one column, write \`db.cols([name])\`; for a row of \`insert()\`, \`upsert()\` or \`update()\`, give a plain object.`,
    builtinValsMessage = (name: string) => `\`db.vals()\` takes an object or an array, not a built-in \`${name}\` with no own enumerable key, which would compile to nothing: for one value, write \`db.vals([value])\`; for a row of \`insert()\`, \`upsert()\` or \`update()\`, give a plain object.`,
    bufferColsMessage = '`db.cols()` takes an object or an array, not a `Buffer`, whose byte indexes would compile as names, one per byte: for one column, write `db.cols([name])`; for a row of `insert()`, `upsert()` or `update()`, give a plain object.',
    bufferValsMessage = '`db.vals()` takes an object or an array, not a `Buffer`, whose bytes would compile as values, one parameter per byte: for one value, write `db.vals([value])`; for a row of `insert()`, `upsert()` or `update()`, give a plain object.';

  it('cols and vals of a built-in with no own enumerable key, or of a Buffer, throw, in a sql template, a nested fragment, an IN list, a lateral subquery and updateValues, and cols in groupBy and count() columns', () => {
    const outcomes: string[] = [];
    for (const [name, x] of Object.entries(builtinObjects()))
      for (const [fn, wrap] of [['cols', cols], ['vals', vals]] as const) {
        const
          message = Buffer.isBuffer(x) ? (fn === 'cols' ? bufferColsMessage : bufferValsMessage) :
            Object.keys(x).length > 0 ? undefined :
              fn === 'cols' ? builtinColsMessage(name) : builtinValsMessage(name),
          places = {
            template: () => sql`SELECT ${wrap(x)}`.compile(),
            nested: () => sql`SELECT ${sql`(${wrap(x)})`}`.compile(),
            inList: () => sql`SELECT 1 WHERE ${'id'} IN (${wrap(x)})`.compile(),
            lateral: () => db.select('users', db.all, { lateral: { n: sql`SELECT ${wrap(x)}` } }).compile(),
            updateValues: () => db.upsert('users', { email: 'a@b', display_name: 'A' }, 'email', { updateValues: { display_name: wrap(x as any) } }).compile(),
            // both hand an object to cols(): 6.6.1 compiled `GROUP BY ` and `count()` for a Date
            ...fn === 'cols' && {
              groupBy: () => db.select('users', db.all, { groupBy: x as any }).compile(),
              count: () => db.count('users', db.all, { columns: x as any }).compile(),
            },
          };
        for (const [place, f] of Object.entries(places)) {
          const outcome = failure(f);
          if (JSON.stringify(outcome) !== JSON.stringify(message === undefined ? 'compiled' : { name: 'Error', message }))
            outcomes.push(`${fn} ${name} ${place}: ${JSON.stringify(outcome)}`);
        }
        // one with own enumerable keys compiles as a plain object of them does
        if (message === undefined && !isDeepStrictEqual(one(wrap(x)), one(wrap({ ...x }))))
          outcomes.push(`${fn} ${name}: ${one(wrap(x)).text}`);
      }
    expect(outcomes).toEqual([]);
  });

  it('cols of a Date, and vals of a one-byte Buffer, throw, saying what to do', () => {
    // 6.6.1: `SELECT  FROM "users"`, which ran; `UPDATE "users" SET "display_name" = $1` with 97, stored as '97'
    expect(failure(() => sql`SELECT ${cols(new Date(0))} FROM ${'users'}`.compile()))
      .toEqual({ name: 'Error', message: builtinColsMessage('Date') });
    expect(failure(() => sql`UPDATE ${'users'} SET ${'display_name'} = ${vals(Buffer.from('a'))}`.compile()))
      .toEqual({ name: 'Error', message: bufferValsMessage });
    expect(failure(() => sql`SELECT ${cols(Buffer.from('ab'))} FROM ${'users'}`.compile()))
      .toEqual({ name: 'Error', message: bufferColsMessage });
  });

  it('cols and vals of a Buffer throw even with own keys added, and of an empty Buffer as of a Buffer', () => {
    const x = Object.assign(Buffer.from('a'), { display_name: 'A' });
    expect({ cols: failure(() => one(cols(x))), vals: failure(() => one(vals(x))), empty: failure(() => one(vals(Buffer.alloc(0)))) })
      .toEqual({
        cols: { name: 'Error', message: bufferColsMessage }, vals: { name: 'Error', message: bufferValsMessage },
        empty: { name: 'Error', message: bufferValsMessage },
      });
  });

  it('cols and vals of an empty typed array throw, as it has no own key', () => {
    // 6.6.1: `SELECT  FROM "users"`, which ran, rows with no column
    expect({ cols: failure(() => one(cols(new Int32Array(0)))), vals: failure(() => one(vals(new Float64Array(0)))) })
      .toEqual({
        cols: { name: 'Error', message: builtinColsMessage('Int32Array') }, vals: { name: 'Error', message: builtinValsMessage('Float64Array') },
      });
  });

  it('cols and vals of a Buffer throw before its keys, one per byte, are listed', () => {
    // Object.keys() of a 10 MB Buffer lists 10 million indexes: master took seconds to compile one
    const x = Buffer.from('ab'), keys = vi.spyOn(Object, 'keys');
    try {
      expect({ cols: failure(() => one(cols(x))), vals: failure(() => one(vals(x))) })
        .toEqual({ cols: { name: 'Error', message: bufferColsMessage }, vals: { name: 'Error', message: bufferValsMessage } });
      expect(keys.mock.calls.filter(([arg]) => arg === x)).toEqual([]);
    } finally {
      keys.mockRestore();
    }
  });

  it('cols and vals of a built-in throw before writing anything for it, and before reading its values', () => {
    const result = { text: '', values: [] };
    expect(failure(() => sql`SELECT ${param(1)}, ${vals(Buffer.from('a'))}`.compile(result))).toEqual({ name: 'Error', message: bufferValsMessage });
    expect(result).toEqual({ text: 'SELECT $1, ', values: [1] });
  });

  it('rejects run() on a built-in with no own enumerable key or a Buffer, in a sql template, a row of insert(), upsert() and update(), and updateValues, with no query sent', async () => {
    const queryable = { query: vi.fn() } as any;
    const queries = {
      selectCols: sql`SELECT ${cols(new Date(0))} FROM ${'users'}`,
      updateVals: sql`UPDATE ${'users'} SET ${'display_name'} = ${vals(Buffer.from('a'))} WHERE ${'id'} = 1`,
      inList: sql`SELECT ${'id'} FROM ${'users'} WHERE ${'id'} IN (${vals(Buffer.from('ab'))})`,
      iterator: sql`SELECT ${cols(new Set(['id']).values())} FROM ${'users'}`,
      insert: db.insert('users', Buffer.from('a') as any),
      upsert: db.upsert('users', Buffer.from('a') as any, 'email'),
      update: db.update('users', Buffer.from('a') as any, { id: 1 }),
      updateValues: db.upsert('users', { email: 'a@b', display_name: 'A' }, 'email', { updateValues: { display_name: vals(new Map() as any) } }),
    };
    const outcomes: Record<string, string> = {};
    for (const [name, q] of Object.entries(queries))
      outcomes[name] = await q.run(queryable).then(() => 'ran', (err: Error) => err.message);
    expect(outcomes).toEqual({
      selectCols: builtinColsMessage('Date'), updateVals: bufferValsMessage, inList: bufferValsMessage,
      iterator: builtinColsMessage('Set Iterator'), insert: bufferColsMessage, upsert: bufferColsMessage,
      update: bufferColsMessage, updateValues: builtinValsMessage('Map'),
    });
    expect(queryable.query).not.toHaveBeenCalled();
  });

  it('cols and vals of a built-in with own enumerable keys, a subclass, a class instance, a Proxy of an object or a built-in of another realm compile as before', () => {
    // as in 6.6.1: a Node system error is an Error with own enumerable keys, which a row of insert() may hold
    class Stamp extends Date {}
    class Interval { hours = 2; toPostgres() { return '2 hours'; } }
    const
      systemError = Object.assign(new Error('ENOENT'), { errno: -2, code: 'ENOENT', syscall: 'open', path: 'films.csv' }),
      dated = Object.assign(new Date(0), { display_name: 'A' }),
      mapped = Object.assign(new Map(), { display_name: 'A' });
    expect({
      systemErrorCols: one(cols(systemError)).text, systemErrorVals: one(vals(systemError)),
      dated: one(vals(dated)), mapped: one(cols(mapped)).text,
      typedArray: one(vals(new Int32Array([1, 2]))), typedArrayCols: one(cols(new Int32Array([1, 2]))).text,
      subclass: one(cols(new Stamp(0))).text, interval: one(vals(new Interval())),
      proxy: one(cols(new Proxy({ display_name: 'A' }, {}))).text, realm: one(cols(runInNewContext('new Date(0)'))).text,
      // no ArrayBuffer view, so told from a Proxy row only by its prototype, which a row with own keys never has read
      proxyBuffer: one(cols(new Proxy(Buffer.from('a'), {}))).text,
    }).toEqual({
      systemErrorCols: '"code", "errno", "path", "syscall"', systemErrorVals: { text: '$1, $2, $3, $4', values: ['ENOENT', -2, 'films.csv', 'open'] },
      dated: { text: '$1', values: ['A'] }, mapped: '"display_name"',
      typedArray: { text: '$1, $2', values: [1, 2] }, typedArrayCols: '"0", "1"',
      subclass: '', interval: { text: '$1', values: [2] },
      proxy: '"display_name"', realm: '', proxyBuffer: '"0"',
    });
  });

  it('cols and vals of a Proxy of a built-in with no own key throw, as the Proxy hands on its prototype', () => {
    expect(failure(() => one(cols(new Proxy(new Date(0), {}))))).toEqual({ name: 'Error', message: builtinColsMessage('Date') });
  });

  it('a row with own keys behind a Proxy has its prototype read no more than on master: never, in a row of insert(), upsert() and update(), and in cols() and vals()', () => {
    // isBuiltin() reads the prototype, which a Proxy's getPrototypeOf trap sees: only a row with no own key reaches it
    let reads = 0;
    const row = () => new Proxy({ email: 'a@b', display_name: 'A' }, { getPrototypeOf: (target) => { reads++; return Reflect.getPrototypeOf(target); } });
    db.insert('users', row()).compile();
    db.upsert('users', row(), 'email').compile();
    db.update('users', row(), { id: 1 }).compile();
    sql`SELECT ${cols(row())}, ${vals(row())}`.compile();
    expect(reads).toBe(0);
  });

  it('a primitive keeps its own message, a String box with its characters its keys', () => {
    expect({ primitive: failure(() => one(cols('id'))), box: one(vals(new String('id'))) })
      .toEqual({ primitive: { name: 'Error', message: colsMessage('string') }, box: { text: '$1, $2', values: ['i', 'd'] } });
  });
});

describe('Whereable', () => {
  it('an empty Whereable compiles to TRUE', () => {
    expect(one({})).toMatchInlineSnapshot(`
      {
        "text": "TRUE",
        "values": [],
      }
    `);
  });

  it('keys sorted, joined by AND, values as parameters', () => {
    expect(one({ mood: 'ok', display_name: 'Bob', id: 2 })).toMatchInlineSnapshot(`
      {
        "text": "("display_name" = $1 AND "id" = $2 AND "mood" = $3)",
        "values": [
          "Bob",
          2,
          "ok",
        ],
      }
    `);
  });

  it('a fragment value is wrapped in parentheses, with self bound to the key', () => {
    expect(one({ id: sql`${self} > ${param(1)}`, display_name: 'Bob' })).toMatchInlineSnapshot(`
      {
        "text": "("display_name" = $1 AND ("id" > $2))",
        "values": [
          "Bob",
          1,
        ],
      }
    `);
  });

  it('characterization: null and undefined values compile to `= $n`', () => {
    // characterization: `{ col: null }` or `{ col: undefined }` gives `"col" = NULL`, which matches no row
    expect(one({ manager_id: null, mood: undefined })).toMatchInlineSnapshot(`
      {
        "text": "("manager_id" = $1 AND "mood" = $2)",
        "values": [
          null,
          undefined,
        ],
      }
    `);
  });

  it('a Parameter value compiles as it is, with its cast', () => {
    // 6.6.1 wrapped it in another parameter, sent as '{"value":1}'
    expect(one({ id: param(1), display_name: param('Ada', 'text'), settings: param({ theme: 'dark' }, true) })).toMatchInlineSnapshot(`
      {
        "text": "("display_name" = CAST($1 AS "text") AND "id" = $2 AND "settings" = CAST($3 AS "json"))",
        "values": [
          "Ada",
          1,
          "{"theme":"dark"}",
        ],
      }
    `);
  });

  it('a Parameter value follows castObjectParamsToJson, and is compiled once', () => {
    // param(param(x)) stays one parameter whose value is the inner Parameter, as in sql`${param(param(x))}`;
    // an array holding a Parameter is one value, as before
    db.setConfig({ castObjectParamsToJson: true });
    expect(one({ settings: param({ theme: 'dark' }), display_name: param(param('Ada')), tags: [param('a')] })).toMatchInlineSnapshot(`
      {
        "text": "("display_name" = $1 AND "settings" = CAST($2 AS "json") AND "tags" = $3)",
        "values": [
          Parameter {
            "cast": undefined,
            "value": "Ada",
          },
          "{"theme":"dark"}",
          [
            Parameter {
              "cast": undefined,
              "value": "a",
            },
          ],
        ],
      }
    `);
  });

  it('a Default value throws: a filter has no default', () => {
    // 6.6.1 sent 'Symbol(DEFAULT)', which matched no row
    expect(() => one({ display_name: Default })).toThrowErrorMatchingInlineSnapshot(`[Error: \`db.Default\` has no meaning in a Whereable (a filter): leave the key out, or compare with a value. \`DEFAULT\` is for INSERT and UPDATE values.]`);
  });

  it('a raw, cols or vals value throws: compare with a sql fragment value, or with a value', () => {
    // 6.6.1 sent them as JSON ('{"value":"\'ok\'"}'): no row on a text or jsonb column, every row with isNotIn,
    // 22P02 on the others; raw(x) is not compiled as SQL there, where it was a parameter, so raw(input) stays harmless
    expect(new Set([raw("'ok'"), cols('Ada'), vals(['admin'])].flatMap(value => [
      () => one({ mood: value }),
      () => one({ id: 1, mood: value }),
      () => one(db.conditions.and({ mood: value })),
      () => one(db.conditions.not({ mood: value })),
      () => sql`${{ owner_id: value }}`.copy({ parentTable: 'users' }).compile(),
    ].map(thrown)))).toMatchInlineSnapshot(`
      Set {
        "\`db.raw()\`, \`db.cols()\` and \`db.vals()\` have no meaning as a value in a Whereable (a filter), nor in \`isIn()\`: to compare with SQL, use a \`sql\` fragment value, where \`db.self\` stands for the column; to compare with a value, give the value itself, or \`db.param()\`.",
      }
    `);
  });

  it('raw in a fragment value is SQL, and a plain { value } object is a value', () => {
    expect({ fragment: one({ mood: sql`${self} = ${raw("'ok'")}` }), plain: one({ settings: { value: 'Ada' } }) }).toMatchInlineSnapshot(`
      {
        "fragment": {
          "text": "(("mood" = 'ok'))",
          "values": [],
        },
        "plain": {
          "text": "("settings" = $1)",
          "values": [
            {
              "value": "Ada",
            },
          ],
        },
      }
    `);
  });

  it('a self value throws: self is the column, not a value to compare it with', () => {
    // 6.6.1 sent 'Symbol(self)': no row on a text column, 22P02 on the others
    expect(() => one({ display_name: self })).toThrowErrorMatchingInlineSnapshot(`[Error: \`db.self\` has no meaning as a value in a Whereable (a filter), nor in \`isIn()\`: compare with a value, or use it in a \`sql\` fragment value, where it stands for the column.]`);
  });

  it('self in a fragment value is the column, as before', () => {
    expect(one({ display_name: sql`${self} = ${self}`, id: sql`${self} > 0` })).toMatchInlineSnapshot(`
      {
        "text": "(("display_name" = "display_name") AND ("id" > 0))",
        "values": [],
      }
    `);
  });
});

describe('db.all', () => {
  const
    allInWhereable = '`db.all` has no meaning as a value in a Whereable (a filter), nor in `isIn()`: leave the key out, or compare with a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`.',
    allInVals = '`db.all` has no meaning as an item of `vals([…])` in a column\'s value, in a filter (as `isIn()` writes it) or in a `sql` fragment value of `vals({…})`, so of `insert()`, `upsert()` or `update()`: in a filter, leave the key out, or compare with a value; in a write, give a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`.';

  it('as a Whereable value, in isIn() or isNotIn(), or in vals([…]) within a column\'s value, throws as the query compiles', () => {
    // 6.6.1 sent 'Symbol(all)': no row on a text column, every row with isNotIn(), 22P02 on the others (#633)
    const builds = {
      value: () => one({ display_name: db.all }),
      beside: () => one({ id: 1, display_name: db.all }),
      and: () => one(db.conditions.and({ id: 1 }, { display_name: db.all })),
      not: () => one(db.conditions.not({ display_name: db.all })),
      lateral: () => db.select('users', db.all, { lateral: { n: db.count('accounts', { owner_id: db.all }) } }).compile(),
      isIn: () => one({ display_name: db.conditions.isIn([db.all]) }),
      isNotIn: () => one({ display_name: db.conditions.isNotIn(['Ada', db.all]) }),
      deletes: () => db.deletes('users', { display_name: db.conditions.isNotIn([db.all]) }).compile(),
      valsInFragment: () => one(vals({ role: sql`${vals([db.all])}` })),
      upsertObject: () => db.upsert('users', { email: 'a@b', display_name: 'A' }, 'email', { updateValues: { settings: { theme: db.all } as any } }).compile(),
    };
    // isIn() and isNotIn() compile their list as vals([…]), as a write's fragment value may (#660)
    const viaVals = ['isIn', 'isNotIn', 'deletes', 'valsInFragment'];
    expect(Object.fromEntries(Object.entries(builds).map(([name, f]) => [name, thrown(f)])))
      .toEqual(Object.fromEntries(Object.keys(builds).map(name => [name, viaVals.includes(name) ? allInVals : allInWhereable])));
  });

  it('outside a filter, vals([all]), vals({ a: all }), in a template of your own too, and an insert() value throw; param(all) is kept', () => {
    // 6.6.1 and pgcast until #665 sent 'Symbol(all)', stored in a text column; left by #633. param() is a
    // parameter the caller asked for
    const
      allInBareVals = '`db.all` has no meaning as an item of `vals([…])` outside a column\'s value, as in a `sql` template of your own or in `upsert()` `updateValues`: give a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`.',
      allAsValue = '`db.all` has no meaning as a value in `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, nor in a `sql` template of your own (`VALUES (…)` or a filter\'s `IN (…)`): give a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`.',
      selfAsValue = '`db.self` has no meaning as a value in `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, nor in a `sql` template of your own (`VALUES (…)` or a filter\'s `IN (…)`): give a value; in `update()`, write `db.self` in a `sql` fragment value, where it stands for the column; in `upsert()` `updateValues`, to read a column, qualify it with its table, `table.column`, or with `EXCLUDED` for the row proposed, `EXCLUDED.column`.',
      wrapperAsValue = '`db.raw()`, `db.cols()` and `db.vals()` have no meaning as a value in `vals({…})`, so as an `insert()`, `upsert()` or `update()` value, nor in a `sql` template of your own (`VALUES (…)` or a filter\'s `IN (…)`): to write SQL, use a `sql` fragment value (in `update()`, `db.self` there stands for the column); to write a value, give the value itself, or `db.param()`.';
    expect({
      vals: thrown(() => one(vals([db.all]))), valsObject: thrown(() => one(vals({ a: db.all }))),
      insert: thrown(() => db.insert('users', { email: 'a@b', display_name: db.all as any }).compile()),
      param: one(param(db.all)).values,
      // a vals({…}) of a query you write, as a write's VALUES and in a filter's IN (…)
      valsInValues: thrown(() => sql`INSERT INTO ${'users'} (${db.cols({ email: db.all })}) VALUES (${vals({ email: db.all })})`.compile()),
      valsInFilter: thrown(() => sql`SELECT ${'id'} FROM ${'users'} WHERE ${'email'} IN (${vals({ email: db.all })})`.compile()),
      selfInFilter: thrown(() => sql`SELECT ${'id'} FROM ${'users'} WHERE ${'email'} IN (${vals({ email: db.self })})`.compile()),
      rawInValues: thrown(() => sql`INSERT INTO ${'users'} (${db.cols({ email: 1 })}) VALUES (${vals({ email: db.raw("'x'") })})`.compile()),
      rawInFilter: thrown(() => sql`SELECT ${'id'} FROM ${'users'} WHERE ${'email'} IN (${vals({ email: db.raw("'x'") })})`.compile()),
    }).toEqual({
      vals: allInBareVals, valsObject: allAsValue, insert: allAsValue, param: [db.all],
      valsInValues: allAsValue, valsInFilter: allAsValue, selfInFilter: selfAsValue,
      rawInValues: wrapperAsValue, rawInFilter: wrapperAsValue,
    });
  });

  it('as the whole filter of `select()` and its kin, or of exists() and isInSelect(), still means every row: no WHERE', () => {
    // each compiles as on master before #633, which refuses db.all only as a value
    const c = db.conditions;
    expect({
      select: db.select('users', db.all, { columns: ['id'] }).compile().text,
      selectDefault: db.select('users', undefined as any, { columns: ['id'] }).compile().text,
      selectOne: db.selectOne('users', db.all, { columns: ['id'] }).compile().text,
      count: db.count('users', db.all).compile().text,
      sum: db.sum('accounts', db.all, { columns: ['balance'] }).compile().text,
      lateral: db.select('users', db.all, { columns: ['id'], lateral: { n: db.count('accounts', db.all) } }).compile().text,
      exists: one({ id: c.exists('accounts', db.all) }).text,
      isInSelect: one({ id: c.isInSelect('accounts', db.all, 'owner_id') }).text,
      noNullUpdateColumns: db.upsert('users', { email: 'a@b', display_name: 'A' }, 'email', { noNullUpdateColumns: db.all }).compile().text,
    }).toMatchInlineSnapshot(`
      {
        "count": "SELECT count(*) AS result FROM "users"",
        "exists": "((EXISTS (SELECT 1 FROM "accounts")))",
        "isInSelect": "(("id" IN (SELECT "owner_id" FROM "accounts")))",
        "lateral": "SELECT json_build_object($1::text, "id", $2::text, "lateral_n".result) AS result FROM "users" LEFT JOIN LATERAL (SELECT count(*) AS result FROM "accounts") AS "lateral_n" ON true",
        "noNullUpdateColumns": "INSERT INTO "users" ("display_name", "email") VALUES ($1, $2) ON CONFLICT ("email") DO UPDATE SET ("email", "display_name") = ROW(CASE WHEN EXCLUDED."email" IS NULL THEN "users"."email" ELSE EXCLUDED."email" END, CASE WHEN EXCLUDED."display_name" IS NULL THEN "users"."display_name" ELSE EXCLUDED."display_name" END) RETURNING (SELECT to_json("row_users".*) FROM (SELECT "users".*, CASE xmax WHEN 0 THEN 'INSERT' ELSE 'UPDATE' END AS "$action") AS "row_users") AS result",
        "select": "SELECT json_build_object($1::text, "id") AS result FROM "users"",
        "selectDefault": "SELECT json_build_object($1::text, "id") AS result FROM "users"",
        "selectOne": "SELECT json_build_object($1::text, "id") AS result FROM "users" LIMIT $2",
        "sum": "SELECT sum("balance") AS result FROM "accounts"",
      }
    `);
  });
});

describe('Default, self, all, raw(), cols() and vals() in vals([…]) within a column\'s value (#660)', () => {
  // a filter's key (isIn(), a fragment value of a Whereable) and a write's key (a fragment value of vals({…}), so of
  // insert(), upsert() and update()) both set the current column, so these messages name both places
  const
    where = 'as an item of `vals([…])` in a column\'s value, in a filter (as `isIn()` writes it) or in a `sql` fragment value of `vals({…})`, so of `insert()`, `upsert()` or `update()`',
    inVals = {
      Default: `\`db.Default\` has no meaning ${where}: in a filter, leave the key out, or compare with a value; in a write, give \`db.Default\` as the value itself, \`{ column: db.Default }\`.`,
      self: `\`db.self\` has no meaning ${where}: give a value; in a filter or in \`update()\`, write \`db.self\` in a \`sql\` fragment value, outside \`vals([…])\`, where it stands for the column.`,
      all: `\`db.all\` has no meaning ${where}: in a filter, leave the key out, or compare with a value; in a write, give a value. To match every row, give \`db.all\` as the whole filter of \`select()\` and its kin: \`select(table, db.all)\`.`,
      wrapper: `\`db.raw()\`, \`db.cols()\` and \`db.vals()\` have no meaning ${where}: for SQL, write it in a \`sql\` fragment value, outside \`vals([…])\` (in a filter or in \`update()\`, \`db.self\` there stands for the column); for a value, give the value itself, or \`db.param()\`.`,
    },
    // the Whereable branch is always a filter: its messages stay
    inWhereable = {
      Default: '`db.Default` has no meaning in a Whereable (a filter): leave the key out, or compare with a value. `DEFAULT` is for INSERT and UPDATE values.',
      self: '`db.self` has no meaning as a value in a Whereable (a filter), nor in `isIn()`: compare with a value, or use it in a `sql` fragment value, where it stands for the column.',
      all: '`db.all` has no meaning as a value in a Whereable (a filter), nor in `isIn()`: leave the key out, or compare with a value. To match every row, give `db.all` as the whole filter of `select()` and its kin: `select(table, db.all)`.',
      wrapper: '`db.raw()`, `db.cols()` and `db.vals()` have no meaning as a value in a Whereable (a filter), nor in `isIn()`: to compare with SQL, use a `sql` fragment value, where `db.self` stands for the column; to compare with a value, give the value itself, or `db.param()`.',
    },
    values = { Default, self, all: db.all, raw: raw('1'), cols: cols(['x']), vals: vals(['x']) } as Record<string, any>,
    kind = (name: string) => name === 'raw' || name === 'cols' || name === 'vals' ? 'wrapper' : name as keyof typeof inVals;

  it.each(Object.keys(values))('%s in vals([…]) names a filter and a write, in each', name => {
    const v = values[name];
    expect({
      isIn: thrown(() => db.select('users', { display_name: db.conditions.isIn(['Ada', v]) }).compile()),
      isNotIn: thrown(() => db.deletes('users', { display_name: db.conditions.isNotIn([v]) }).compile()),
      whereableFragment: thrown(() => db.select('users', { display_name: sql`${self} IN (${vals([v])})` }).compile()),
      insert: thrown(() => db.insert('users', { email: 'a@b', display_name: sql`${vals([v])}` }).compile()),
      insertRows: thrown(() => db.insert('users', [{ email: 'a@b', display_name: 'A' }, { email: 'c@d', display_name: sql`${vals([v])}` }]).compile()),
      update: thrown(() => db.update('users', { tags: sql`ARRAY[${vals([v])}]` }, { id: 1 }).compile()),
      upsert: thrown(() => db.upsert('users', { email: 'a@b', display_name: sql`${vals([v])}` }, 'email').compile()),
      filterInWrite: thrown(() => db.insert('users', { email: 'a@b', display_name: sql`(SELECT ${'display_name'} FROM ${'users'} WHERE ${{ id: db.conditions.isIn([v]) }})` }).compile()),
    }).toEqual({
      isIn: inVals[kind(name)], isNotIn: inVals[kind(name)], whereableFragment: inVals[kind(name)], insert: inVals[kind(name)],
      insertRows: inVals[kind(name)], update: inVals[kind(name)], upsert: inVals[kind(name)], filterInWrite: inVals[kind(name)],
    });
  });

  it.each(Object.keys(values))('%s as a Whereable value keeps the filter message, upsert() updateValues objects included', name => {
    // an object in updateValues is compiled as a Whereable, as in Zapatos 6.6.1
    const v = values[name];
    expect({
      whereable: thrown(() => db.select('users', { display_name: v }).compile()),
      upsertObject: thrown(() => db.upsert('users', { email: 'a@b', display_name: 'A' }, 'email', { updateValues: { settings: { theme: v } as any } }).compile()),
    }).toEqual({ whereable: inWhereable[kind(name)], upsertObject: inWhereable[kind(name)] });
  });
});

describe('errors', () => {
  it('refuses the global object (`self` instead of `db.self`)', () => {
    expect(() => one(globalThis as any)).toThrowErrorMatchingInlineSnapshot(`[Error: Did you use \`self\` (the global object) where you meant \`db.self\` (the Zapatos value)? The global object cannot be embedded in a query.]`);
  });

  it('refuses an alien value', () => {
    expect(() => one(42 as any)).toThrowErrorMatchingInlineSnapshot(`[Error: Alien object while interpolating SQL: 42]`);
    expect(() => one(true as any)).toThrowErrorMatchingInlineSnapshot(`[Error: Alien object while interpolating SQL: true]`);
    expect(() => one(undefined as any)).toThrowErrorMatchingInlineSnapshot(`[Error: Alien object while interpolating SQL: undefined]`);
  });

  it('names a symbol in the alien value message, db.all included, where it threw a TypeError (#637)', () => {
    // 6.6.1 and master threw "TypeError: Cannot convert a Symbol value to a string" from inside the message
    expect({
      symbol: failure(() => one(Symbol('mood') as any)),
      unnamed: failure(() => one(Symbol() as any)),
      all: failure(() => one(db.all as any)),
      having: failure(() => db.select('users', db.all, { groupBy: 'id', having: db.all as any }).compile()),
    }).toEqual({
      symbol: { name: 'Error', message: 'Alien object while interpolating SQL: Symbol(mood)' },
      unnamed: { name: 'Error', message: 'Alien object while interpolating SQL: Symbol()' },
      all: { name: 'Error', message: 'Alien object while interpolating SQL: Symbol(all)' },
      having: { name: 'Error', message: 'Alien object while interpolating SQL: Symbol(all)' },
    });
  });

  it('refuses null with an Error that says what to give instead', () => {
    // 6.6.1: typeof null === 'object', then Object.keys(null) threw a TypeError (R58)
    expect(failure(() => one(null as any))).toEqual({ name: 'Error', message: nullMessage });
  });

  it('refuses null in an array, a condition and the where of a shortcut', () => {
    expect(failure(() => one([param(1), null] as any))).toEqual({ name: 'Error', message: nullMessage });
    expect(failure(() => one(db.conditions.not(null as any)))).toEqual({ name: 'Error', message: nullMessage });
    expect(failure(() => db.select('users', null as any).compile())).toEqual({ name: 'Error', message: nullMessage });
  });

  it('refuses null before writing anything for it', () => {
    const result = { text: '', values: [] };
    expect(failure(() => sql`SELECT ${param(1)}, ${null as any}`.compile(result))).toEqual({ name: 'Error', message: nullMessage });
    expect(result).toEqual({ text: 'SELECT $1, ', values: [1] });
  });

  it('rejects run() on null, with no query sent', async () => {
    const queryable = { query: vi.fn() } as any;
    await expect(db.select('users', null as any).run(queryable)).rejects.toThrow(nullMessage);
    expect(queryable.query).not.toHaveBeenCalled();
  });

  it('null as a value is still a NULL parameter, as in 6.6.1', () => {
    expect([
      one({ display_name: null }),
      one(vals({ display_name: null })),
      one(vals([1, null])),
      one(param(null)),
      one(param(null, 'text')),
      one({ display_name: db.conditions.eq(null) }),
      one({ display_name: db.conditions.isIn([null]) }),
    ]).toMatchInlineSnapshot(`
      [
        {
          "text": "("display_name" = $1)",
          "values": [
            null,
          ],
        },
        {
          "text": "$1",
          "values": [
            null,
          ],
        },
        {
          "text": "$1, $2",
          "values": [
            1,
            null,
          ],
        },
        {
          "text": "$1",
          "values": [
            null,
          ],
        },
        {
          "text": "CAST($1 AS "text")",
          "values": [
            null,
          ],
        },
        {
          "text": "(("display_name" = $1))",
          "values": [
            null,
          ],
        },
        {
          "text": "(("display_name" IN ($1)))",
          "values": [
            null,
          ],
        },
      ]
    `);
  });

  it('refuses self outside a Whereable', () => {
    expect(() => one(self)).toThrowErrorMatchingInlineSnapshot(`[Error: The 'self' column alias has no meaning here]`);
  });

  it('refuses parent outside a nested query', () => {
    expect(() => one(parent('id'))).toThrowErrorMatchingInlineSnapshot(`[Error: The 'parent' table alias has no meaning here]`);
    expect(() => one(parent())).toThrow("The 'parent' table alias has no meaning here");
  });

  it('refuses parent in vals of an array outside a nested query, in a filter or not', () => {
    // 6.6.1 sent '{"value":"id"}' (#107)
    expect(() => one({ id: db.conditions.isIn([parent('id')]) })).toThrowErrorMatchingInlineSnapshot(`[Error: The 'parent' table alias has no meaning here]`);
    expect(() => one({ id: db.conditions.isNotIn([1, parent()]) })).toThrowErrorMatchingInlineSnapshot(`[Error: The 'parent' table alias has no meaning here]`);
    expect(() => one(vals([1, parent('id')]))).toThrowErrorMatchingInlineSnapshot(`[Error: The 'parent' table alias has no meaning here]`);
  });

  it('refuses parent() with no column and no current column, saying to name the column', () => {
    // 6.6.1 threw "Alien object while interpolating SQL: undefined" (R58)
    const q = sql`${parent()}`.copy({ parentTable: 'users' });
    expect(failure(() => q.compile())).toEqual({ name: 'Error', message: parentMessage });
  });

  it('refuses parent() with no column before writing the parent table', () => {
    // 6.6.1 wrote `"users".` first
    const result = { text: '', values: [] };
    expect(failure(() => sql`SELECT ${parent()}`.copy({ parentTable: 'users' }).compile(result))).toEqual({ name: 'Error', message: parentMessage });
    expect(result.text).toBe('SELECT ');
  });

  it('refuses parent(null), and parent() in vals([…]) outside a filter, in a lateral subquery', () => {
    expect(failure(() => sql`${parent(null as any)}`.copy({ parentTable: 'users' }).compile())).toEqual({ name: 'Error', message: parentMessage });
    expect(failure(() => sql`${vals([parent()])}`.copy({ parentTable: 'users' }).compile())).toEqual({ name: 'Error', message: parentMessage });
    expect(failure(() => db.select('users', db.all, { lateral: { n: sql`SELECT ${parent()} AS result` } }).compile()))
      .toEqual({ name: 'Error', message: parentMessage });
  });

  it('rejects run() on parent() with no column, with no query sent', async () => {
    const queryable = { query: vi.fn() } as any;
    await expect(db.select('users', db.all, { lateral: { n: sql`SELECT ${parent()} AS result` } }).run(queryable)).rejects.toThrow(parentMessage);
    expect(queryable.query).not.toHaveBeenCalled();
  });

  it('parent() with a column or a current column compiles as before', () => {
    const nested = sql`${parent('id')}, ${parent('')}, ${{ id: parent() }}, ${{ id: db.conditions.eq(parent()) }}, ${vals({ id: parent() })}`
      .copy({ parentTable: 'users' });
    expect(nested.compile()).toMatchInlineSnapshot(`
      {
        "text": ""users"."id", "users"."", ("id" = "users"."id"), (("id" = "users"."id")), "users"."id"",
        "values": [],
      }
    `);
  });
});

describe('SQLFragment', () => {
  it('prepared(): a generated name by default, or the given one; mutates and returns the fragment', () => {
    const q = sql`SELECT 1`;
    expect(q.prepared()).toBe(q);
    expect(q.compile().name).toMatch(/^_zapatos_prepared_\d+$/);
    expect(sql`SELECT 1`.prepared('mine').compile()).toMatchInlineSnapshot(`
      {
        "name": "mine",
        "text": "SELECT 1",
        "values": [],
      }
    `);
  });

  // #1010: a fragment compiled on its own sends its name; null, as undefined, is no result handed in
  it('prepared(): compile(null) and compile(undefined) compile on their own, with the name', () => {
    const q = sql`SELECT ${param(1)}`.prepared('mine');
    expect(q.compile(null as any)).toEqual({ text: 'SELECT $1', values: [1], name: 'mine' });
    expect(q.compile(undefined)).toEqual({ text: 'SELECT $1', values: [1], name: 'mine' });
  });

  it('noop: a comment is prepended to the text', () => {
    const q = sql`SELECT 1`;
    q.noop = true;
    expect(q.compile()).toMatchInlineSnapshot(`
      {
        "text": "/* marked no-op: won't hit DB unless forced -> */ SELECT 1",
        "values": [],
      }
    `);
  });

  it('copy(): keeps literals, expressions and flags unless overridden', () => {
    const q = sql`SELECT ${param(1)}`.prepared('p');
    q.noop = true;
    expect(q.copy().compile()).toEqual(q.compile());
    expect(q.copy({ noop: false, preparedName: 'other' }).compile()).toMatchInlineSnapshot(`
      {
        "name": "other",
        "text": "SELECT $1",
        "values": [
          1,
        ],
      }
    `);
  });

  it('copy(): keeps runResultTransform, overridden or not', async () => {
    // Zapatos 6.6.1 gave the copy the default transform, the rows (#263)
    const q = sql<db.SQL, number>`SELECT 1 AS n`;
    q.runResultTransform = qr => qr.rows[0].n;
    expect(q.copy().runResultTransform).toBe(q.runResultTransform);
    expect(q.copy({ parentTable: 'users', preparedName: 'p' }).runResultTransform).toBe(q.runResultTransform);
    const queryable = { query: vi.fn(async () => ({ rows: [{ n: 1 }] })) } as any;
    expect(await q.copy().run(queryable)).toBe(1);
  });

  it('copy(): a fragment without a transform still resolves to its rows', async () => {
    const queryable = { query: vi.fn(async () => ({ rows: [{ n: 1 }] })) } as any;
    expect(await sql`SELECT 1 AS n`.copy().run(queryable)).toEqual([{ n: 1 }]);
  });

  it('compile() appends to the result it is given', () => {
    const result = { text: 'x = $1 AND ', values: ['before'] };
    expect(sql`y = ${param('after')}`.compile(result)).toBe(result);
    expect(result).toMatchInlineSnapshot(`
      {
        "text": "x = $1 AND y = $2",
        "values": [
          "before",
          "after",
        ],
      }
    `);
  });
});

describe('run() on a client that isn\'t pg\'s (#695)', () => {
  // a QueryableLike, typed with no cast: it records the query object run() sends, and answers with the given rows
  const recording = (rows: any[]) => {
    const sent: unknown[] = [];
    const client: db.QueryableLike = { query: async query => { sent.push({ ...query }); return { rows }; } };
    return { client, sent };
  };

  it('sends a select() with a lateral as compile() gives it, and resolves to its result', async () => {
    const
      { client, sent } = recording([{ result: { id: 1, accounts: [] } }]),
      query = db.select('users', { id: 1 }, { lateral: { accounts: db.select('accounts', { owner_id: parent('id') }) } });
    expect(await query.run(client)).toEqual([{ id: 1, accounts: [] }]);
    expect(sent).toEqual([query.compile()]);
  });

  it('sends an insert() of two rows, and resolves to each row\'s result', async () => {
    const
      { client, sent } = recording([{ result: { id: 1 } }, { result: { id: 2 } }]),
      query = db.insert('users', [{ email: 'a@example.com', display_name: 'Ada' }, { email: 'g@example.com', display_name: 'Grace' }]);
    expect(await query.run(client)).toEqual([{ id: 1 }, { id: 2 }]);
    expect(sent).toEqual([{
      text: 'INSERT INTO "users" ("display_name", "email") VALUES ($1, $2), ($3, $4) RETURNING to_json("users".*) AS result',
      values: ['Ada', 'a@example.com', 'Grace', 'g@example.com'],
    }]);
  });

  it('sends a count(), and resolves to a number', async () => {
    const { client, sent } = recording([{ result: '2' }]);
    expect(await db.count('users', db.all).run(client)).toBe(2);
    expect(sent).toEqual([{ text: 'SELECT count(*) AS result FROM "users"', values: [] }]);
  });

  it('sends a prepared fragment\'s name with its text and values', async () => {
    const { client, sent } = recording([{ n: 1 }]);
    expect(await sql`SELECT ${param(1)} AS n`.prepared('one').run(client)).toEqual([{ n: 1 }]);
    expect(sent).toEqual([{ text: 'SELECT $1 AS n', values: [1], name: 'one' }]);
  });

  it('run is a field bound to its fragment: taken off it, it still runs', async () => {
    const { client, sent } = recording([{ n: 1 }]), query = sql`SELECT 1 AS n`, { run } = query;
    expect(await run(client)).toEqual([{ n: 1 }]);
    expect(await Promise.resolve(client).then(query.run)).toEqual([{ n: 1 }]);
    expect(sent).toEqual([{ text: 'SELECT 1 AS n', values: [] }, { text: 'SELECT 1 AS n', values: [] }]);
  });
});
