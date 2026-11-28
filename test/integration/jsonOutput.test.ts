// Copyright (C) 2026 Alexandre Demartin
//
// The JSON of select() and its kin, and of the writes' RETURNING, built with json functions (decision 018 § 2, the
// only behaviour from 8.0, decision 019), run on the fixture: each shape gives the same result as its own SQL with
// each json function swapped for its jsonb twin, key order aside (toEqual ignores it). Compiled SQL:
// test/unit/jsonOutput.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import * as db from '../../src/db';
import { sql, parent, all } from '../../src/db';
import { useTestDatabase } from '../helpers/db';
import { pgError } from '../helpers/pgError';
import { resetConfig } from '../helpers/config';

const t = useTestDatabase();

afterEach(resetConfig);

const
  order = { by: 'id', direction: 'ASC' } as const,
  count = () => db.count('accounts', { owner_id: parent('id') }),
  ofUser = { owner_id: sql`${db.self} = "users"."id"` },
  /** The text of a query with to_json, json_agg, json_build_object and NULL::json swapped for their jsonb twins. */
  toJsonb = (text: string) => text.replace(/\b(to_json|json_agg|json_build_object)\(/g, name => name.replace('json', 'jsonb')).replace(/\bNULL::json\b/g, 'NULL::jsonb'),
  /** The query run with the jsonb twins of its json functions in the text run() sends, its result as run() gives it. */
  runAsJsonb = (q: db.SQLFragment<any, any>) =>
    q.run({ query: (query: db.SQLQuery) => t.client.query({ ...query, text: toJsonb(query.text) }) }),
  /** The query built and run as it is, then with the jsonb twins of its json functions. */
  bothWays = async (build: () => db.SQLFragment<any, any>) => {
    const json = await build().run(t.client), jsonb = await runAsJsonb(build());
    return { jsonb, json };
  };

describe('select() and its kin: the same results as their jsonb twins', () => {
  const shapes: Record<string, () => db.SQLFragment<any, any>> = {
    // every type of the fixture's users and accounts: jsonb, a composite, a domain over an array, timestamptz,
    // numeric, int8 beyond 2^53, float8, arrays of each dimension, date
    users: () => db.select('users', all, { order }),
    accounts: () => db.select('accounts', all, { order }),
    columns: () => db.select('users', all, { columns: ['id', 'email', 'home'], order }),
    alias: () => db.select('users', { manager_id: 1 }, { alias: 'u', order }),
    distinctTrue: () => db.select('users', all, { columns: ['manager_id'], distinct: true }),
    distinctTrueExtras: () => db.select('users', all, { columns: ['manager_id'], distinct: true, extras: { m: sql`coalesce(${'manager_id'}, 0)` } }),
    distinctColumn: () => db.select('accounts', all, { distinct: 'owner_id', order: [{ by: 'owner_id', direction: 'ASC' }, { by: 'id', direction: 'DESC' }] }),
    distinctExtras: () => db.select('accounts', all, {
      distinct: ['owner_id'], extras: { twice: sql`${'balance'} * 2` },
      order: [{ by: 'owner_id', direction: 'ASC' }, { by: 'id', direction: 'DESC' }],
    }),
    groupBy: () => db.select('accounts', all, { columns: ['owner_id'], extras: { n: sql<db.SQL, number>`count(*)` }, groupBy: 'owner_id', having: sql`count(*) > 0`, order: { by: 'owner_id', direction: 'ASC' } }),
    // every column, grouped by the key, with an aggregate in extras: the row level keeps it at its level
    groupByEveryColumn: () => db.select('users', all, { extras: { n: sql<db.SQL, number>`count(*)` }, groupBy: 'id', order }),
    window: () => db.select('users', all, { extras: { rank: sql<db.SQL, number>`row_number() OVER (ORDER BY ${'display_name'} DESC)` }, order }),
    lateral: () => db.select('users', all, { order, lateral: { accounts: db.select('accounts', { owner_id: parent('id') }, { order }) } }),
    lateralColumns: () => db.select('users', all, {
      columns: ['id', 'email'], order,
      lateral: { accounts: db.select('accounts', { owner_id: parent('id') }, { columns: ['id', 'balance'], order }), n: count() },
    }),
    nested: () => db.select('users', all, {
      order, extras: { upper: sql`upper(${'display_name'})` },
      lateral: {
        reports: db.select('users', { manager_id: parent('id') }, { alias: 'r', order, lateral: { n: db.count('accounts', { owner_id: parent('id') }) } }),
        first: db.selectOne('accounts', { owner_id: parent('id') }, { order, extras: { twice: sql`${'balance'} * 2` } }),
      },
    }),
    lock: () => db.select('users', { id: 1 }, { lock: { for: 'UPDATE', of: 'users' }, lateral: { n: count() } }),
    noColumnsLateral: () => db.selectOne('users', { id: 1 }, { columns: [], lateral: { n: count() } }),
    passthrough: () => db.select('users', all, { order, lateral: db.selectOne('accounts', { owner_id: parent('id') }, { order }) }),
    selectOneExtras: () => db.selectOne('users', { id: 1 }, { extras: { latest: db.selectOne('accounts', ofUser, { order: { by: 'id', direction: 'DESC' } }) } }),
    selectOneNone: () => db.selectOne('users', { id: 0 }, { extras: { e: 'email' } }),
    selectExactlyOne: () => db.selectExactlyOne('users', { id: 2 }, { extras: { e: 'email' } }),
    selectRows: () => db.selectRows('users', all, { order, extras: { e: 'email' } }),
    none: () => db.select('users', sql`false`, { lateral: { n: count() } }),
    limitOffset: () => db.select('users', all, { order, limit: 1, offset: 1, extras: { e: 'email' } }),
    aggregateLateral: () => db.select('users', all, { columns: ['id'], order, lateral: { most: db.max('accounts', { owner_id: parent('id') }, { columns: ['balance'] }) } }),
    count: () => db.count('accounts', all),
    withCTEs: () => db.withCTEs({ none: db.insert('users', []), rich: db.select('accounts', sql`balance > 10`) }, db.select('users', all, { order, extras: { e: 'email' } })),
  };

  it.each(Object.keys(shapes))('%s', async name => {
    const { jsonb, json } = await bothWays(shapes[name]);
    expect(json).toEqual(jsonb);
  });

  it('a nested result is json', async () => {
    const q = db.selectOne('users', { id: 1 }, { columns: ['id'], lateral: { accounts: db.select('accounts', { owner_id: parent('id') }) } });
    expect(await sql`SELECT json_typeof((${q})) AS v`.run(t.client)).toEqual([{ v: 'object' }]);
    // characterization: a jsonb function over the nested json fails (42883), as note 018 § 4 says
    expect(await pgError(t.client, () => sql`SELECT jsonb_typeof((${q})) AS v`.run(t.client))).toMatchObject({ code: '42883' });
    expect(await sql`SELECT jsonb_typeof((${q})::jsonb) AS v, (${q}) ->> 'id' AS id`.run(t.client)).toEqual([{ v: 'object', id: '1' }]);
  });
});

describe('distinct: true over a passed-through lateral', () => {
  const
    owner = () => db.selectOne('users', { id: parent('owner_id') }),
    byId = (rows: any[]) => [...rows].sort((a, b) => a.id - b.id);

  it('select(): the same distinct rows, a json child compared as jsonb', async () => {
    const { jsonb, json } = await bothWays(() => db.select('accounts', all, { distinct: true, lateral: owner() }));
    expect(jsonb.map((u: any) => u.display_name).sort()).toEqual(['Ada', 'Bob']);
    expect(byId(json)).toEqual(byId(jsonb));
  });

  it('selectOne(): the same row', async () => {
    const { jsonb, json } = await bothWays(() => db.selectOne('accounts', { owner_id: 1 }, { distinct: true, lateral: owner() }));
    expect(jsonb).toMatchObject({ display_name: 'Ada' });
    expect(json).toEqual(jsonb);
  });

  it('a copy() or withCTEs() child, with a CTE or none: the same rows, as it stands for the shortcut', async () => {
    const children: Record<string, () => db.SQLFragment<any>> = {
      copy: () => owner().copy(),
      withCTE: () => db.withCTEs({ s: sql`SELECT 1` }, owner()),
      withNoCTE: () => db.withCTEs({}, owner()),
    };
    for (const child of Object.values(children)) {
      const { jsonb, json } = await bothWays(() => db.select('accounts', all, { distinct: true, lateral: child() }));
      expect(jsonb.map((u: any) => u.display_name).sort()).toEqual(['Ada', 'Bob']);
      expect(byId(json)).toEqual(byId(jsonb));
    }
  });

  it('a count() child keeps its bigint, a string', async () => {
    const { jsonb, json } = await bothWays(() => db.selectOne('users', { id: 1 }, { distinct: true, lateral: db.count('accounts', { owner_id: parent('id') }) }));
    expect(jsonb).toBe('2');
    expect(json).toBe('2');
  });

  it('a json read inside a sql child is json, compared as written: 42883, and with to_jsonb() the distinct rows; a count() runs', async () => {
    const
      inSql = db.select('accounts', all, { distinct: true, lateral: sql`SELECT (${owner()}) AS result` }),
      wrapped = db.select('accounts', all, { distinct: true, lateral: sql`SELECT to_jsonb((${owner()})) AS result` }),
      counted = db.select('accounts', all, { distinct: true, lateral: sql`SELECT (${db.count('users', { id: parent('owner_id') })}) AS result` });
    expect(inSql.compile().text).toMatch(/^SELECT to_json\(result\) AS result FROM \(SELECT DISTINCT "lateral_passthru"\.result AS result FROM "accounts" LEFT JOIN LATERAL/);
    expect(await pgError(t.client, () => inSql.run(t.client))).toEqual({ code: '42883', message: 'could not identify an equality operator for type json' });
    expect((await wrapped.run(t.client)).map((u: any) => u.display_name).sort()).toEqual(['Ada', 'Bob']);
    expect(await counted.run(t.client)).toEqual([1]);
  });

  it('a selectRows() inside a sql child is a json read too: 42883; built with distinct: true, or over a max(), it runs', async () => {
    const
      inSql = (rows: db.SQLFragment<any, any>) => db.select('accounts', all, { distinct: true, lateral: sql`SELECT (${rows}) AS result` }),
      owners = { id: parent('owner_id') };
    expect(await pgError(t.client, () => inSql(db.selectRows('users', owners)).run(t.client))).toEqual({ code: '42883', message: 'could not identify an equality operator for type json' });
    expect((await inSql(db.selectRows('users', owners, { distinct: true })).run(t.client)).map((u: any) => u.display_name).sort()).toEqual(['Ada', 'Bob']);
    expect((await inSql(db.selectRows('users', owners, { lateral: db.max('accounts', { owner_id: parent('id') }, { columns: ['id'] }) })).run(t.client)).sort()).toEqual([2, 3]);
  });

  it('a runResultTransform the caller sets keeps a json read compared as jsonb, its copy() and withCTEs() too (#1003)', async () => {
    // the json mark lives on the query, which copy() carries, never on its transform
    const
      replaced = <Q extends db.SQLFragment<any, any>>(q: Q) => Object.assign(q, { runResultTransform: (qr: any) => qr.rows }),
      children: Record<string, () => db.SQLFragment<any>> = {
        selectOne: () => replaced(owner()),
        selectExactlyOne: () => replaced(db.selectExactlyOne('users', { id: parent('owner_id') })),
        selectRows: () => replaced(db.selectRows('users', { id: parent('owner_id') })) as any,
        copy: () => replaced(owner()).copy(),
        replacedOnCopy: () => replaced(owner().copy()),
        withCTEs: () => db.withCTEs({ one: sql`SELECT 1` }, replaced(owner())),
        select: () => replaced(db.select('users', { id: parent('owner_id') })),
      };
    for (const [name, child] of Object.entries(children)) {
      const over = db.select('accounts', all, { distinct: true, lateral: child() });
      expect([name, over.compile().text]).toEqual([name, expect.stringContaining('SELECT DISTINCT to_jsonb("lateral_passthru".result) AS result')]);
      const names = (await over.run(t.client)).map((u: any) => (name === 'select' ? u[0] : u).display_name).sort();
      expect([name, names]).toEqual([name, ['Ada', 'Bob']]);
    }
    // its copy() with its literals overridden is compared as jsonb too, 7, where every 7.x setting compared its bigint
    // as written, '7'; a sql fragment around it is compared as written
    const
      copied = () => replaced(owner()).copy({ literals: ['SELECT 7::bigint AS result'], expressions: [] }),
      overCopy = (lateral: db.SQLFragment<any>) => db.selectOne('accounts', { owner_id: 1 }, { distinct: true, lateral }),
      projected = async (q: db.SQLFragment<any>) => {
        const { text, values } = q.compile();
        return (await t.client.query({ text: `SELECT pg_typeof(result)::text AS type FROM (${text}) AS q`, values })).rows[0].type;
      };
    expect([await projected(overCopy(copied())), await overCopy(copied()).run(t.client)]).toEqual(['jsonb', 7]);
    expect([await projected(overCopy(sql`${copied()}`)), await overCopy(sql`${copied()}`).run(t.client)]).toEqual(['bigint', '7']);
  });

  it('a json read\'s transform given to a count() or a distinct read leaves it compared as written (#1003)', async () => {
    // the mark is the query's, so a borrowed transform carries none: '7' and a Date, as for any count()
    const
      borrowed = <Q extends db.SQLFragment<any, any>>(q: Q) => Object.assign(q, { runResultTransform: owner().runResultTransform }),
      counted = (literal?: string) => {
        const c = borrowed(db.count('users', { id: parent('owner_id') }));
        return literal === undefined ? c : c.copy({ literals: [literal], expressions: [] });
      },
      run = (lateral: db.SQLFragment<any>) => db.selectOne('accounts', { owner_id: 1 }, { distinct: true, lateral }).run(t.client),
      at = `SELECT '2020-01-02T03:04:05Z'::timestamptz AS result`;
    expect(db.selectOne('accounts', all, { distinct: true, lateral: counted() }).compile().text).toContain('SELECT DISTINCT "lateral_passthru".result AS result');
    expect(await run(counted())).toBe('1');
    expect(await run(counted('SELECT 7::bigint AS result'))).toBe('7');
    expect(await run(counted(at))).toEqual(new Date('2020-01-02T03:04:05Z'));
    // one level down, a selectOne() over that count() is no json read either
    const overCount = db.selectOne('users', { id: parent('owner_id') }, { lateral: borrowed(db.count('accounts', { owner_id: parent('id') })) });
    expect(db.selectOne('accounts', all, { distinct: true, lateral: overCount }).compile().text).toContain('SELECT DISTINCT "lateral_passthru".result AS result');
    // a select() over the count() gives the same values either way: to_json() of bigint and of jsonb agree
    expect(await db.select('accounts', { owner_id: 1 }, { distinct: true, lateral: counted() }).run(t.client)).toEqual([1]);
    // a distinct read keeps its jsonb rows, compared as written
    const distinctOne = borrowed(db.selectOne('users', { id: parent('owner_id') }, { distinct: true }));
    expect(db.selectOne('accounts', all, { distinct: true, lateral: distinctOne }).compile().text).toContain('SELECT DISTINCT "lateral_passthru".result AS result');
    expect((await db.select('accounts', all, { distinct: true, lateral: distinctOne }).run(t.client)).map((u: any) => u.display_name).sort()).toEqual(['Ada', 'Bob']);
  });

  it('a json read\'s transform given to another query, compared as written: intervals equal natively are one row, a sql fragment\'s json fails with 42883, and to_jsonb() gives both back (#1003)', async () => {
    // 7.3.0 with shortcutsUseJson: true compared both as jsonb: two rows, and a row
    const
      borrowed = <Q extends db.SQLFragment<any, any>>(q: Q) => Object.assign(q, { runResultTransform: owner().runResultTransform }),
      wrapped = (q: db.SQLFragment<any>) => sql`SELECT to_jsonb((${q})) AS result`,
      // a max() of an interval, '1 mon' for Ada's two accounts and '30 days' for Bob's: equal as intervals, two jsonb
      // strings
      durations = () => borrowed(db.max('extra.type_zoo', { c_int4: parent('owner_id') }, { columns: ['c_interval'] })),
      passedJson = () => borrowed(db.selectOne('users', { id: parent('owner_id') }, { lateral: sql`SELECT json_build_object('id', 1) AS result` })),
      over = (lateral: db.SQLFragment<any>) => db.select('accounts', all, { distinct: true, lateral }),
      sent: string[] = [],
      /** The query run, the text it sends kept in sent. */
      ran = (q: db.SQLFragment<any, any>) => q.run({ query: (query: db.SQLQuery) => (sent.push(query.text), t.client.query(query)) });
    await t.client.query(`INSERT INTO extra.type_zoo (c_int4, c_interval) VALUES (1, '1 mon'), (2, '30 days')`);
    expect(over(durations()).compile().text).toContain('SELECT DISTINCT "lateral_passthru".result AS result');
    expect(await ran(over(durations()))).toHaveLength(1);
    expect((await ran(over(wrapped(durations())))).sort()).toEqual(['1 mon', '30 days']);
    expect(sent).toEqual([expect.stringContaining('SELECT max("c_interval")'), expect.stringContaining('SELECT max("c_interval")')]);
    expect(await pgError(t.client, () => over(passedJson()).run(t.client))).toEqual({ code: '42883', message: 'could not identify an equality operator for type json' });
    expect(await over(wrapped(passedJson())).run(t.client)).toEqual([{ id: 1 }]);
  });

  it('an order or groupBy on to_jsonb() of a count() given a json read\'s transform fails, where result and the native column run; over a replaced json read, to_jsonb() and result run (#1003)', async () => {
    // the caller's SQL is sent as written: a clause naming the old comparison's expression is no longer in the select
    // list (42P10) or in the GROUP BY (42803)
    const
      borrowed = <Q extends db.SQLFragment<any, any>>(q: Q) => Object.assign(q, { runResultTransform: owner().runResultTransform }),
      replaced = <Q extends db.SQLFragment<any, any>>(q: Q) => Object.assign(q, { runResultTransform: (qr: any) => qr.rows[0]?.result }),
      clauses = {
        orderJsonb: { order: { by: sql`to_jsonb("lateral_passthru".result)`, direction: 'ASC' } },
        orderNative: { order: { by: sql`"lateral_passthru".result`, direction: 'ASC' } },
        orderResult: { order: { by: sql`result`, direction: 'ASC' } },
        groupJsonb: { groupBy: sql`to_jsonb("lateral_passthru".result)` },
        groupNative: { groupBy: sql`"lateral_passthru".result` },
      } as const,
      outcome = async (q: db.SQLFragment<any[]>, read: (x: any) => unknown) => {
        try {
          await t.client.query('SAVEPOINT pgcast_clause');
          const rows = (await q.run(t.client)).map(read);
          await t.client.query('RELEASE SAVEPOINT pgcast_clause');
          return rows.sort();
        } catch (err) {
          await t.client.query('ROLLBACK TO SAVEPOINT pgcast_clause');
          return (err as { code: string }).code;
        }
      },
      outcomes = async (build: (clause: object) => db.SQLFragment<any[]>, read: (x: any) => unknown) => {
        const found: Record<string, unknown> = {};
        for (const [name, clause] of Object.entries(clauses)) found[name] = await outcome(build(clause), read);
        return found;
      };
    // a count() given a json read's transform: compared as written, a bigint, where the opt-in compared it as jsonb
    expect(await outcomes(clause => db.select('users', all, { distinct: true, lateral: borrowed(count()), ...clause }), n => n))
      .toEqual({ orderJsonb: '42P10', orderNative: [0, 1, 2], orderResult: [0, 1, 2], groupJsonb: '42803', groupNative: [0, 1, 2] });
    // a json read whose transform was replaced: compared as jsonb, so it runs, where the opt-in compared it as written
    // (42883 whatever the clause); a clause on the native json still fails, json having no order nor equality
    expect(await outcomes(clause => db.select('accounts', all, { distinct: true, lateral: replaced(owner()), ...clause }), u => u.display_name))
      .toEqual({ orderJsonb: ['Ada', 'Bob'], orderNative: '42883', orderResult: ['Ada', 'Bob'], groupJsonb: ['Ada', 'Bob'], groupNative: '42883' });
  });

  it('a copy() of a json read with its literals overridden is still compared as jsonb, of a count(), a selectOne() over a count() or a sql fragment of the same text as written', async () => {
    // copy() keeps the json mark, as withCTEs() does
    const
      bigint = 'SELECT 7::bigint AS result', copied = owner().copy({ literals: [bigint], expressions: [] }),
      run = (lateral: db.SQLFragment<any>, distinct: boolean) => db.selectOne('accounts', { owner_id: 1 }, { distinct, lateral }).run(t.client);
    expect(db.selectOne('accounts', all, { distinct: true, lateral: copied }).compile().text).toContain('SELECT DISTINCT to_jsonb("lateral_passthru".result) AS result');
    expect([await run(copied, false), await run(copied, true)]).toEqual(['7', 7]);
    const fragment = sql`SELECT 7::bigint AS result`;
    expect([await run(fragment, false), await run(fragment, true)]).toEqual(['7', '7']);
    const at = `SELECT '2020-01-02T03:04:05Z'::timestamptz AS result`, at2 = owner().copy({ literals: [at], expressions: [] });
    expect(await run(at2, false)).toEqual(new Date('2020-01-02T03:04:05Z'));
    expect(typeof await run(at2, true)).toBe('string');
    const counted = (literal: string) => db.count('users', { id: parent('owner_id') }).copy({ literals: [literal], expressions: [] });
    expect(db.selectOne('accounts', all, { distinct: true, lateral: counted(bigint) }).compile().text).toContain('SELECT DISTINCT "lateral_passthru".result AS result');
    expect([await run(counted(bigint), false), await run(counted(bigint), true)]).toEqual(['7', '7']);
    expect(await run(counted(at), true)).toEqual(new Date('2020-01-02T03:04:05Z'));
    // a selectOne() whose passed-through lateral is no json read is none either, nor is its copy
    const
      overCount = () => db.selectOne('users', { id: parent('owner_id') }, { lateral: db.count('accounts', { owner_id: parent('id') }) }),
      overCounted = (literal: string) => overCount().copy({ literals: [literal], expressions: [] });
    expect(db.selectOne('accounts', all, { distinct: true, lateral: overCount() }).compile().text).toContain('SELECT DISTINCT "lateral_passthru".result AS result');
    expect(await run(overCount(), true)).toBe('2');
    expect([await run(overCounted(bigint), false), await run(overCounted(bigint), true)]).toEqual(['7', '7']);
    expect(await run(overCounted(at), true)).toEqual(new Date('2020-01-02T03:04:05Z'));
  });

  it('withCTEs() over a copy() of a copy() of a select() is a json read at any depth: compared as jsonb, and its copy() with its literals overridden gives 7', async () => {
    // copy() and withCTEs() carry the mark however deep
    const
      deep = () => db.withCTEs({ one: sql`SELECT 1` }, db.select('users', { id: parent('owner_id') }).copy().copy()),
      over = db.select('accounts', all, { distinct: true, lateral: deep() }),
      copied = deep().copy({ literals: ['SELECT 7::bigint AS result'], expressions: [] });
    expect(over.compile().text).toContain('SELECT DISTINCT to_jsonb("lateral_passthru".result) AS result');
    expect((await over.run(t.client)).map((us: any) => us[0].display_name).sort()).toEqual(['Ada', 'Bob']);
    expect(await db.selectOne('accounts', { owner_id: 1 }, { distinct: true, lateral: copied }).run(t.client)).toBe(7);
  });
});

describe('a key equal to a column', () => {
  it('is written twice, and the key last written wins, as || makes it win', async () => {
    const { jsonb, json } = await bothWays(() => db.select('users', all, { extras: { email: sql`upper(${'email'})` }, order: { by: 'email', direction: 'ASC' } }));
    expect(json.map((u: any) => u.email)).toEqual(['ADA@EXAMPLE.COM', 'BOB@EXAMPLE.COM', 'CYD@EXAMPLE.COM']);
    expect(json).toEqual(jsonb);
  });

  it('a string order.by is written after the alias, where a bare name would be ambiguous (42702)', async () => {
    const bare = db.select('users', all, { extras: { email: sql`upper(${'email'})` }, order: { by: sql`${'email'}`, direction: 'ASC' } });
    expect(await pgError(t.client, () => bare.run(t.client))).toEqual({ code: '42702', message: 'ORDER BY "email" is ambiguous' });
  });
});

describe('json_build_object() and 100 arguments', () => {
  it('Postgres takes 100 arguments and refuses 102 (54023)', async () => {
    const pairs = (n: number) => Array.from({ length: n }, (_, i) => `'k${i}', ${i}`).join(', ');
    expect(Object.keys((await t.client.query(`SELECT json_build_object(${pairs(50)}) AS r`)).rows[0].r)).toHaveLength(50);
    expect(await pgError(t.client, () => t.client.query(`SELECT json_build_object(${pairs(51)}) AS r`)))
      .toEqual({ code: '54023', message: 'cannot pass more than 100 arguments to a function' });
  });

  it('50 keys run; 51 are refused before any query, and run with columns left out', async () => {
    const
      extras = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'id'])),
      q = () => db.selectOne('users', { id: 1 }, { columns: ['id', 'email'], extras: extras(49) }),
      sent: unknown[] = [];
    expect(Object.keys(await db.selectOne('users', { id: 1 }, { columns: ['id', 'email'], extras: extras(48) }).run(t.client) ?? {})).toHaveLength(50);
    db.setConfig({ queryListener: query => sent.push(query) });
    await expect(q().run(t.client)).rejects.toThrow('its 51 keys (columns, extras and lateral keys together) take 102');
    expect(sent).toHaveLength(0);
    const everyColumn = await db.selectOne('users', { id: 1 }, { extras: extras(49) }).run(t.client);
    expect(Object.keys(everyColumn ?? {}).filter(k => /^k\d+$/.test(k))).toHaveLength(49);
    expect(everyColumn).toMatchObject({ id: 1, display_name: 'Ada' });
  });

  it('a key a row level cannot alias is refused before any query', async () => {
    const sent: unknown[] = [];
    db.setConfig({ queryListener: query => sent.push(query) });
    for (const key of ['', 'a\0b', 'x'.repeat(64)]) {
      await expect(db.select('users', all, { extras: { [key]: 'email' } }).run(t.client)).rejects.toThrow('cannot be a column alias');
    }
    expect(sent).toHaveLength(0);
  });
});

describe('select() at the top level, its rows (note 018 § 3): the results of a copy, its aggregate', () => {
  const
    /** The query built and run as a copy, its aggregate as nested, then as it is, its rows. */
    eachWay = async (build: () => db.SQLFragment<any, any>) => ({
      aggregate: await build().copy().run(t.client) as any,
      rows: await build().run(t.client) as any,
    }),
    owner = () => db.selectOne('users', { id: parent('owner_id') }),
    byId = (rows: any[]) => [...rows].sort((a, b) => a.id - b.id),
    shapes: Record<string, () => db.SQLFragment<any, any>> = {
      users: () => db.select('users', all, { order }),
      columns: () => db.select('users', all, { columns: ['id', 'email', 'home'], order }),
      alias: () => db.select('users', { manager_id: 1 }, { alias: 'u', order }),
      extras: () => db.select('users', all, { order, limit: 2, offset: 1, extras: { upper: sql`upper(${'display_name'})` } }),
      groupBy: () => db.select('accounts', all, { columns: ['owner_id'], extras: { n: sql<db.SQL, number>`count(*)` }, groupBy: 'owner_id', order: { by: 'owner_id', direction: 'ASC' } }),
      lateral: () => db.select('users', all, { order, lateral: { accounts: db.select('accounts', { owner_id: parent('id') }, { order }), n: count() } }),
      lateralColumns: () => db.select('users', all, { columns: ['id'], order, lateral: { accounts: db.select('accounts', { owner_id: parent('id') }, { columns: ['id', 'balance'], order }) } }),
      passthrough: () => db.select('users', all, { order, lateral: db.selectOne('accounts', { owner_id: parent('id') }, { order }) }),
      passthroughCount: () => db.select('users', all, { order, lateral: count() }),
      none: () => db.select('users', sql`false`, { lateral: { n: count() } }),
      withCTEs: () => db.withCTEs({ rich: db.select('accounts', sql`balance > 10`) }, db.select('users', all, { order, extras: { e: 'email' } })),
    };

  it.each(Object.keys(shapes))('%s', async name => {
    const results = await eachWay(shapes[name]);
    expect(results.rows).toEqual(results.aggregate);
  });

  it('distinct: true, its jsonb rows compared as today, over a passed-through json child too: the same distinct rows', async () => {
    const
      byManager = (rows: any[]) => [...rows].sort((a, b) => (a.manager_id ?? 0) - (b.manager_id ?? 0)),
      managers = await eachWay(() => db.select('users', all, { columns: ['manager_id'], distinct: true })),
      owners = await eachWay(() => db.select('accounts', all, { distinct: true, lateral: owner() }));
    expect(byManager(managers.aggregate)).toEqual([{ manager_id: null }, { manager_id: 1 }]);
    expect(owners.aggregate.map((u: any) => u.display_name).sort()).toEqual(['Ada', 'Bob']);
    expect(byManager(managers.rows)).toEqual(byManager(managers.aggregate));
    expect(byId(owners.rows)).toEqual(byId(owners.aggregate));
  });

  it('rows keep the json key order of a row, a passed-through child\'s included', async () => {
    for (const build of [shapes.users, shapes.lateral, shapes.passthrough]) {
      const results = await eachWay(build);
      expect(Object.keys(results.rows[0])).toEqual(Object.keys(results.aggregate[0]));
    }
  });
});

describe('the writes\' RETURNING: the same results as their jsonb twins', () => {
  const
    /** The write built and run as it is, then with the jsonb twins of its json functions, each in a savepoint rolled back, so both see the same rows. */
    bothWrites = async <R>(build: () => db.SQLFragment<R, any>) => {
      const results: Record<string, any> = {};
      for (const [name, run] of [['json', (q: db.SQLFragment<R, any>) => q.run(t.client)], ['jsonb', runAsJsonb]] as const) {
        await t.client.query('SAVEPOINT both_ways');
        results[name] = await run(build());
        await t.client.query('ROLLBACK TO SAVEPOINT both_ways');
      }
      return results as { jsonb: R; json: R };
    },
    // every type of accounts, its id given, so that both runs insert the same row
    account = { id: 1000, owner_id: 1, balance: 12.5, overdraft_limit: 5, lifetime_ops: '9007199254740993', ratio: 0.25, scores: [1, 2], flags: [true, false], grid: [[1, 2], [3, 4]], opened_on: '2026-01-02' },
    ofOwner = { id: sql`${db.self} = "accounts"."owner_id"` },
    ofUser = { owner_id: sql`${db.self} = "users"."id"` },
    newOrg = { country: 'DE', code: 'acme-berlin', name: 'Acme Berlin' },
    oldOrg = { country: 'FR', code: 'acme', name: 'Acme' },
    orgKey = ['country', 'code'] as const,
    upperName = { upper: sql`upper(${'name'})` },
    writes: Record<string, () => db.SQLFragment<any, any>> = {
      insert: () => db.insert('accounts', account),
      insertMany: () => db.insert('accounts', [account, { ...account, id: 1001 }], { returning: ['id', 'balance', 'grid'], extras: { twice: sql`${'balance'} * 2` } }),
      insertExtras: () => db.insert('accounts', account, { extras: { twice: sql`${'balance'} * 2`, owner: db.selectOne('users', ofOwner, { lateral: { n: db.count('accounts', { owner_id: parent('id') }) } }) } }),
      insertSelectExtras: () => db.insert('accounts', account, { extras: { team: db.select('users', { manager_id: sql`${db.self} = "accounts"."owner_id"` }, { order, extras: { e: 'email' } }) } }),
      insertKeyIsColumn: () => db.insert('accounts', account, { extras: { balance: sql`${'balance'} * 2` } }),
      insertReturningNone: () => db.insert('accounts', account, { returning: [], extras: { b: 'balance' } }),
      upsertInsert: () => db.upsert('orgs', newOrg, [...orgKey]),
      upsertUpdate: () => db.upsert('orgs', oldOrg, [...orgKey], { extras: upperName }),
      upsertMany: () => db.upsert('orgs', [newOrg, oldOrg], [...orgKey], { returning: ['code'], extras: upperName }),
      upsertReturningNone: () => db.upsert('orgs', [newOrg, oldOrg], [...orgKey], { returning: [] }),
      upsertActionKey: () => db.upsert('orgs', oldOrg, [...orgKey], { extras: { $action: sql`'x'` } }),
      upsertSuppress: () => db.upsert('orgs', oldOrg, [...orgKey], { reportAction: 'suppress', extras: upperName }),
      upsertDoNothing: () => db.upsert('orgs', oldOrg, [...orgKey], { updateColumns: db.doNothing }),
      update: () => db.update('users', { display_name: 'Ada L.' }, { id: 1 }, { extras: { upper: sql`upper(${'display_name'})`, accounts: db.select('accounts', ofUser, { order }) } }),
      updateReturning: () => db.update('users', { mood: 'ok' }, { manager_id: 1 }, { returning: ['id', 'home', 'settings', 'tags', 'created_at'], extras: { n: db.count('accounts', ofUser) } }),
      updateNone: () => db.update('users', { display_name: 'x' }, sql`false`, { extras: { upper: sql`upper(${'display_name'})` } }),
      deletes: () => db.deletes('products', { id: 2 }),
      deletesExtras: () => db.deletes('memberships', { user_id: 2 }, { extras: { org: db.selectOne('orgs', { country: sql`${db.self} = "memberships"."org_country"`, code: sql`${db.self} = "memberships"."org_code"` }) } }),
      insertNoop: () => db.insert('accounts', []),
      upsertNoop: () => db.upsert('orgs', [], [...orgKey]),
      cte: () => db.withCTEs({ w: db.insert('accounts', account, { extras: { twice: sql`${'balance'} * 2` } }) }, sql`SELECT result FROM "w"`),
      cteMain: () => db.withCTEs({ s: db.select('users', { id: 1 }) }, db.upsert('orgs', [newOrg, oldOrg], [...orgKey])),
      cteNoop: () => db.withCTEs({ none: db.insert('accounts', []), nothing: db.upsert('orgs', [], [...orgKey]) }, db.update('users', { display_name: 'x' }, { id: 2 }, { extras: { upper: sql`upper(${'display_name'})` } })),
      cteNoopMain: () => db.withCTEs({ s: db.select('users', { id: 1 }) }, db.insert('accounts', [])),
      cteUpdateNone: () => db.withCTEs({ u: db.update('users', { display_name: 'x' }, sql`false`) }, sql`SELECT count(*) AS n FROM "u"`),
      inSql: () => sql`WITH "w" AS (${db.deletes('memberships', { user_id: 2 }, { extras: { r: sql`upper(${'role'})` } })}) SELECT result FROM "w"`,
    };

  it.each(Object.keys(writes))('%s', async name => {
    const { jsonb, json } = await bothWrites(writes[name]);
    expect(json).toEqual(jsonb);
  });

  it('upsert(): each row\'s $action, INSERT or UPDATE, last written where extras has one too', async () => {
    const many = await bothWrites(writes.upsertMany), key = await bothWrites(writes.upsertActionKey);
    expect(many.json).toEqual([{ code: 'acme-berlin', upper: 'ACME BERLIN', $action: 'INSERT' }, { code: 'acme', upper: 'ACME', $action: 'UPDATE' }]);
    expect(key.json).toMatchObject({ code: 'acme', $action: 'UPDATE' });
    expect(await bothWrites(writes.upsertDoNothing)).toEqual({ jsonb: undefined, json: undefined });
  });

  it('a json column keeps its keys as stored, and a row its columns\' order, then extras, then $action', async () => {
    const
      zoo = (options = {}) => db.insert('extra.type_zoo', { c_int8: '9007199254740993', c_float8: 1.5, c_json: { zeta: 1, a: { yy: 2, b: 3 } }, c_jsonb: { zeta: 1, a: 2 }, c_timestamptz: '2026-01-02T03:04:05Z' }, options),
      withoutId = ({ id, ...row }: any) => row,
      plain = await bothWrites(() => zoo()),
      extras = await bothWrites(() => zoo({ extras: { j: 'c_json', f: sql`${'c_float8'} * 2` } })),
      returning = await bothWrites(() => zoo({ returning: ['c_json', 'c_int8'], extras: { j: 'c_json' } }));
    expect(withoutId(plain.json)).toEqual(withoutId(plain.jsonb));
    expect(withoutId(extras.json)).toEqual(withoutId(extras.jsonb));
    expect(returning.json).toEqual(returning.jsonb);
    expect(Object.keys(plain.json).slice(0, 3)).toEqual(['id', 'c_int2', 'c_int4']);
    expect(Object.keys(extras.json)).toEqual([...Object.keys(plain.json), 'j', 'f']);
    expect(Object.keys(returning.json)).toEqual(['c_json', 'c_int8', 'j']);
    expect(Object.keys(extras.json.c_json)).toEqual(['zeta', 'a']);
    expect(Object.keys(extras.jsonb.c_json)).toEqual(['a', 'zeta']);
    const orgs = await bothWrites(writes.upsertMany), org = await bothWrites(writes.upsertUpdate);
    expect(Object.keys(orgs.json[0])).toEqual(['code', 'upper', '$action']);
    expect(Object.keys(org.json)).toEqual(['country', 'code', 'name', 'parent_country', 'parent_code', 'upper', '$action']);
  });

  it('a write\'s result read from a CTE is json: DISTINCT over it fails (42883), as note 018 § 4 says, and ::jsonb works', async () => {
    const w = () => db.upsert('orgs', [newOrg, oldOrg], [...orgKey], { returning: ['code'] });
    expect(await pgError(t.client, () => db.withCTEs({ w: w() }, sql`SELECT DISTINCT result FROM "w"`).run(t.client))).toMatchObject({ code: '42883' });
    expect(await db.withCTEs({ w: w() }, sql`SELECT DISTINCT result::jsonb ->> 'code' AS code FROM "w" ORDER BY code`).run(t.client)).toEqual([{ code: 'acme' }, { code: 'acme-berlin' }]);
  });

  it('a partition whose columns sit where the table\'s do still refuses $action (0A000)', async () => {
    expect(await pgError(t.client, () => db.upsert('events', { id: 1000, occurred_on: '2025-06-02', kind: 'k' }, ['id', 'occurred_on']).run(t.client)))
      .toMatchObject({ code: '0A000', message: 'cannot retrieve a system column in this context' });
  });

  it('50 keys run, $action included; 51 are refused before any query, and run with returning left out', async () => {
    const
      extras = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'code'])),
      q = (n: number) => db.upsert('orgs', oldOrg, [...orgKey], { returning: ['code'], extras: extras(n) }),
      sent: unknown[] = [];
    expect(Object.keys(await q(48).run(t.client) ?? {})).toHaveLength(50);
    db.setConfig({ queryListener: query => sent.push(query) });
    await expect(q(49).run(t.client)).rejects.toThrow('its 51 keys (`returning`, `extras` and `$action` together) take 102');
    for (const key of ['', 'a\0b', 'x'.repeat(64)]) {
      await expect(db.insert('accounts', account, { extras: { [key]: 'id' } }).run(t.client)).rejects.toThrow('cannot be a column alias');
    }
    expect(sent).toHaveLength(0);
    const everyColumn = await db.upsert('orgs', oldOrg, [...orgKey], { extras: extras(49) }).run(t.client);
    expect(Object.keys(everyColumn).filter(k => /^k\d+$/.test(k))).toHaveLength(49);
    expect(everyColumn).toMatchObject({ code: 'acme', $action: 'UPDATE' });
  });
  it('characterisation: beside every column, what RETURNING refuses may run in the subquery, where Postgres no longer sees it in RETURNING', async () => {
    const
      outcome = async (extra: db.SQLFragment<any>, options = {}) => {
        await t.client.query('SAVEPOINT refused');
        try { return (await db.upsert('orgs', oldOrg, [...orgKey], { ...options, extras: { x: extra } }).run(t.client))?.x ?? null; }
        catch (err) { return (err as { code?: string }).code; }
        finally { await t.client.query('ROLLBACK TO SAVEPOINT refused'); }
      },
      refusedInReturning = async (extra: db.SQLFragment<any>) => (await pgError(t.client, () =>
        t.client.query(sql`INSERT INTO "orgs" ("country", "code", "name") VALUES ('FR', 'acme', 'Acme') ON CONFLICT ("country", "code") DO UPDATE SET "name" = EXCLUDED."name" RETURNING ${extra}`.compile()))).code;
    // RETURNING refuses an aggregate (42803), a window function (42P20) and a set-returning function (0A000), as
    // jsonb_build_object() there, through 7.x, refused them; in the subquery, the first two take its one row
    expect(await refusedInReturning(sql`count(*)`)).toBe('42803');
    expect(await refusedInReturning(sql`row_number() OVER ()`)).toBe('42P20');
    expect(await refusedInReturning(sql`generate_series(1, 2)`)).toBe('0A000');
    expect(await outcome(sql`count(*)`)).toBe(1);
    expect(await outcome(sql`row_number() OVER ()`)).toBe(1);
    expect(await outcome(sql`generate_series(1, 2)`)).toBe('21000');
    // an aggregate of a column stays at its level, and beside returning the extras stay in RETURNING
    expect(await outcome(sql`count(${'code'})`)).toBe('42803');
    expect(await outcome(sql`count(*)`, { returning: ['code'] })).toBe('42803');
  });
  it('a write as a CTE or the main query of withCTEs(), beside a select(): the same results as a copy, the select()\'s aggregate', async () => {
    const
      builds = [
        () => db.withCTEs({ w: db.upsert('orgs', [newOrg, oldOrg], [...orgKey], { extras: upperName }) }, db.select('orgs', all, { order: { by: 'code', direction: 'ASC' } })),
        () => db.withCTEs({ s: db.select('orgs', all, { order: { by: 'code', direction: 'ASC' } }) }, db.upsert('orgs', [newOrg, oldOrg], [...orgKey], { extras: { s: sql`(SELECT result FROM "s")` } })),
      ];
    for (const build of builds) {
      const results = [];
      for (const query of [build().copy(), build()]) {
        await t.client.query('SAVEPOINT each_way');
        results.push(await query.run(t.client));
        await t.client.query('ROLLBACK TO SAVEPOINT each_way');
      }
      for (const result of results.slice(1)) expect(result).toEqual(results[0]);
    }
  });

  it('a write nested in a read\'s lateral or extras is refused by Postgres (42601)', async () => {
    const w = () => db.insert('orgs', newOrg);
    expect(await pgError(t.client, () => db.select('users', all, { extras: { w: w() } as any }).run(t.client))).toMatchObject({ code: '42601' });
    expect(await pgError(t.client, () => db.select('users', all, { lateral: { w: w() } as any }).run(t.client))).toMatchObject({ code: '42601' });
  });
});

it.each(['select', 'CTE main'])('keeps the JSON type of a %s copy with a custom transform', async form => {
  const q = db.select('users', { manager_id: 1 }, { columns: ['id'], order: { by: 'id', direction: 'ASC' } });
  const copy = (form === 'select' ? q : db.withCTEs({ k: sql`SELECT 1` }, q)).copy();
  const parent = () => db.selectOne('users', { id: 1 }, { distinct: true, lateral: copy });
  const compiled = parent().compile();
  copy.runResultTransform = () => 'custom';
  expect(await parent().run(t.client)).toEqual([{ id: 2 }, { id: 3 }]);
  expect(parent().compile()).toEqual(compiled);
  expect(compiled.text).toContain('SELECT DISTINCT to_jsonb("lateral_passthru".result)');
  expect(await copy.run(t.client)).toBe('custom');
});
