// Copyright (C) 2026 Alexandre Demartin
//
// withCTEs() run on the fixture (decision 010 § 2): each shortcut keeps its result after the CTEs, which run
// in the order given, data-modifying ones included. The compiled SQL: test/unit/withCTEs.test.ts.

import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterEach, describe, expect, inject, it } from 'vitest';
import * as db from '../../src/db';
import { sql, param, parent, self, all } from '../../src/db';
import { useTestDatabase } from '../helpers/db';
import { dropDatabase, urlForDatabase, withAdminClient } from '../helpers/databases';
import { pgError } from '../helpers/pgError';
import { resetConfig } from '../helpers/config';

const t = useTestDatabase();

afterEach(resetConfig);

const
  // Bob and Cyd, managed by Ada; Bob owns one account
  reports = sql`SELECT ${'id'} FROM ${'users'} WHERE ${'manager_id'} = ${param(1)}`,
  inReports = { owner_id: sql`${self} IN (SELECT id FROM reports)` };

describe('withCTEs', () => {
  it('keeps the result of each shortcut', async () => {
    expect(await db.withCTEs({ reports }, db.count('accounts', inReports)).run(t.client)).toBe(1);
    expect(await db.withCTEs({ reports }, db.select('users', { id: sql`${self} IN (SELECT id FROM reports)` }, { columns: ['display_name'], order: { by: 'id', direction: 'ASC' } })).run(t.client))
      .toEqual([{ display_name: 'Bob' }, { display_name: 'Cyd' }]);
    expect(await db.withCTEs({ reports }, db.selectOne('accounts', inReports, { columns: ['owner_id'] })).run(t.client)).toEqual({ owner_id: 2 });
    expect(await db.withCTEs({ reports }, db.selectExactlyOne('accounts', inReports, { columns: ['owner_id'] })).run(t.client)).toEqual({ owner_id: 2 });
    expect(await db.withCTEs({ reports }, sql`SELECT count(*)::int AS n FROM reports`).run(t.client)).toEqual([{ n: 2 }]);
  });

  it('pairs a CTE main select and its aggregate copy with their own transforms', async () => {
    for (const ctes of [{ reports }, {}]) {
      const q = db.select('users', { manager_id: 1 }, { columns: ['id'], order: { by: 'id', direction: 'ASC' } });
      q.runResultTransform = qr => qr.rows.map(r => r.result.id);
      const main = db.withCTEs(ctes, q).prepared(`reports_${Object.keys(ctes).length}`), copy = main.copy();
      expect(main.runResultTransform(await t.client.query(main.compile()))).toEqual([2, 3]);
      expect(await main.run(t.client)).toEqual([2, 3]);
      expect(await copy.run(t.client)).toEqual([{ id: 2 }, { id: 3 }]);
      main.runResultTransform = qr => qr.rows.length;
      expect(await main.run(t.client)).toBe(2);
      expect(await db.selectOne('users', { id: 1 }, { distinct: true, lateral: main }).prepared('distinct_' + main.preparedName).run(t.client))
        .toEqual([{ id: 2 }, { id: 3 }]);
    }
  });

  it('two CTEs, the second reading the first; one that reads a later one is 42P01', async () => {
    const rich = sql`SELECT ${'owner_id'} AS id FROM ${'accounts'} WHERE ${'owner_id'} IN (SELECT id FROM reports)`;
    expect(await db.withCTEs({ reports, rich }, db.count('users', { id: sql`${self} IN (SELECT id FROM rich)` })).run(t.client)).toBe(1);
    expect(await pgError(t.client, () => db.withCTEs({ rich, reports }, db.count('users', all)).run(t.client)))
      .toEqual({ code: '42P01', message: 'relation "reports" does not exist' });
  });

  it('an empty insert() or upsert() as the main query runs its data-modifying CTE, whatever its table', async () => {
    // insert()'s own no-op text, INSERT INTO … SELECT null WHERE false, is refused on users (id GENERATED ALWAYS, 428C9) and on a view
    const queries = {
      users: db.insert('users', []), active_users: db.insert('active_users' as any, []), accounts: db.insert('accounts', []),
      upsert: db.upsert('users', [], 'email'),
    };
    for (const [name, query] of Object.entries(queries)) {
      const renamed = sql`UPDATE ${'users'} SET ${'display_name'} = ${param(`Bob ${name}`)} WHERE ${'id'} = ${param(2)} RETURNING 1`;
      expect(await db.withCTEs({ renamed }, query).run(t.client)).toEqual([]);
      expect(await db.selectExactlyOne('users', { id: 2 }, { columns: ['display_name'] }).run(t.client)).toEqual({ display_name: `Bob ${name}` });
    }
  });

  it('an empty insert() as a CTE gives no row, on a table that refuses insert()\'s own no-op text', async () => {
    expect(await db.withCTEs({ added: db.insert('users', []) }, sql`SELECT count(*)::int AS n FROM added`).run(t.client)).toEqual([{ n: 0 }]);
  });

  it('selectExactlyOne(): of two rows, the first at the top level, as alone', async () => {
    for (const ctes of [{ reports }, {}]) {
      expect(await db.withCTEs(ctes, db.selectExactlyOne('users', all, { columns: ['id'], order: { by: 'id', direction: 'ASC' } })).run(t.client)).toEqual({ id: 1 });
    }
    // nested, one row per parent row, as the shortcut nested
    expect(await db.selectOne('users', { id: 1 }, { columns: ['id'], lateral: { account: db.withCTEs({ reports }, db.selectExactlyOne('accounts', { owner_id: parent('id') }, { columns: ['owner_id'] })) } }).run(t.client))
      .toEqual({ id: 1, account: { owner_id: 1 } });
  });

  it('select(): the main query gives the array of its aggregate, a copy\'s, from its rows, a CTE its aggregate', async () => {
    const
      inReportsAsRows = () => db.select('users', { id: sql`${self} IN (SELECT id FROM reports)` }, { columns: ['display_name'], order: { by: 'id', direction: 'ASC' } }),
      queries = () => [
        db.withCTEs({ reports }, inReportsAsRows()),
        db.withCTEs({}, db.select('users', { manager_id: 1 }, { columns: ['display_name'], order: { by: 'id', direction: 'ASC' } })),
        db.withCTEs({ bob: db.select('users', { id: 2 }, { columns: ['display_name'] }) }, sql`SELECT result FROM bob`),
        db.withCTEs({ reports }, inReportsAsRows()).copy(),
        db.withCTEs({ reports }, db.select('users', { id: -1 })),
      ],
      copied: unknown[] = [], own: unknown[] = [];
    for (const query of queries()) copied.push(await query.copy().run(t.client));
    for (const query of queries()) own.push(await query.run(t.client));
    expect(own).toEqual(copied);
    expect(own).toEqual([
      [{ display_name: 'Bob' }, { display_name: 'Cyd' }], [{ display_name: 'Bob' }, { display_name: 'Cyd' }],
      [{ result: [{ display_name: 'Bob' }] }], [{ display_name: 'Bob' }, { display_name: 'Cyd' }], [],
    ]);
    const prepared = db.withCTEs({ reports }, db.select('users', { manager_id: 1 }, { columns: ['id'], order: { by: 'id', direction: 'ASC' } })).prepared('reports_as_rows');
    expect([await prepared.run(t.client), await prepared.run(t.client)]).toEqual([[{ id: 2 }, { id: 3 }], [{ id: 2 }, { id: 3 }]]);
  });

  it('select(): runs as the query stands at the call, whatever a top-level compile set before or after', async () => {
    const ids = () => db.select('users', { manager_id: 1 }, { columns: ['id'], order: { by: 'id', direction: 'ASC' } });
    const before = ids();
    before.noop = true; before.noopResult = []; before.compile(); before.noop = false;
    expect(await db.withCTEs({ reports }, before).run(t.client)).toEqual([{ id: 2 }, { id: 3 }]);
    const after = ids(), result = db.withCTEs({ reports }, after);
    after.noop = true; after.noopResult = []; after.compile();
    expect(await result.run(t.client)).toEqual([{ id: 2 }, { id: 3 }]);
  });

  it('select(), prepared and run on its own, then a CTE: the CTE is its aggregate, unprepared', async () => {
    const tag = randomBytes(4).toString('hex');
    for (const [i, options] of [{}, { lateral: db.count('accounts', { owner_id: parent('id') }) }].entries()) {
      const query = db.select('users', all, { columns: ['id'], order: { by: 'id', direction: 'ASC' }, ...options } as any).prepared(`pgcast_ctes_rows_${tag}_${i}`);
      expect(await query.run(t.client)).toHaveLength(3);
      const length = db.withCTEs({ f: query }, sql`SELECT json_array_length(result) AS n FROM f`);
      expect(length.compile().name).toBeUndefined();
      expect(await length.run(t.client)).toEqual([{ n: 3 }]);
    }
  });

  it('an insert() as a CTE runs, and the main query sees the table as it was before the statement', async () => {
    const eve = db.insert('users', { email: 'eve@example.com', display_name: 'Eve', manager_id: 1 }, { returning: ['id'] });
    expect(await db.withCTEs({ eve }, db.count('users', { manager_id: 1 })).run(t.client)).toBe(2);
    expect(await db.count('users', { manager_id: 1 }).run(t.client)).toBe(3);
    const fay = db.insert('users', { email: 'fay@example.com', display_name: 'Fay' }, { returning: ['display_name'] });
    expect(await db.withCTEs({ fay }, sql`SELECT result FROM fay`).run(t.client)).toEqual([{ result: { display_name: 'Fay' } }]);
  });

  it('selectExactlyOne() with no row: NotExactlyOneError, its query the shortcut, without the WITH', async () => {
    const shortcut = db.selectExactlyOne('users', { id: sql`${self} IN (SELECT id FROM reports) AND false` });
    const err = await db.withCTEs({ reports }, shortcut).run(t.client).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(db.NotExactlyOneError);
    expect((err as db.NotExactlyOneError).query).toBe(shortcut);
  });

  it('nested: in extras and in a lateral; a data-modifying CTE there is 0A000', async () => {
    const n = db.withCTEs({ reports }, db.count('accounts', inReports));
    expect(await db.selectOne('users', { id: 1 }, { columns: ['id'], extras: { n } }).run(t.client)).toEqual({ id: 1, n: 1 });
    const mine = sql`SELECT ${'id'} FROM ${'accounts'} WHERE ${'owner_id'} = ${parent('id')}`;
    expect(await db.select('users', all, { columns: ['id'], order: { by: 'id', direction: 'ASC' }, lateral: { n: db.withCTEs({ mine }, db.count('accounts', { id: sql`${self} IN (SELECT id FROM mine)` })) } }).run(t.client))
      .toEqual([{ id: 1, n: 2 }, { id: 2, n: 1 }, { id: 3, n: 0 }]);
    const gone = sql`DELETE FROM ${'accounts'} WHERE false RETURNING 1`;
    expect(await pgError(t.client, () => db.select('users', all, { lateral: { n: db.withCTEs({ gone }, db.count('accounts', all)) } }).run(t.client)))
      .toEqual({ code: '0A000', message: 'WITH clause containing a data-modifying statement must be at the top level' });
  });

  describe('around another withCTEs(): one WITH, its own CTEs first', () => {
    // the managers of Bob and Cyd, read by an inner CTE
    const managers = sql`SELECT DISTINCT ${'manager_id'} AS id FROM ${'users'} WHERE ${'id'} IN (SELECT id FROM reports)`;
    const around = <Q extends db.SQLFragment<any, any>>(query: Q) => db.withCTEs({ reports }, db.withCTEs({ managers }, query));

    it('keeps the result of each shortcut, an inner CTE reading an outer one', async () => {
      const ofManagers = { id: sql`${self} IN (SELECT id FROM managers)` };
      expect(await around(sql`SELECT id FROM managers`).run(t.client)).toEqual([{ id: 1 }]);
      expect(await around(db.select('users', ofManagers, { columns: ['display_name'] })).run(t.client)).toEqual([{ display_name: 'Ada' }]);
      expect(await around(db.selectOne('users', ofManagers, { columns: ['display_name'] })).run(t.client)).toEqual({ display_name: 'Ada' });
      expect(await around(db.count('users', ofManagers)).run(t.client)).toBe(1);
      expect(await around(db.update('users', { display_name: 'Ada L.' }, ofManagers, { returning: ['display_name'] })).run(t.client)).toEqual([{ display_name: 'Ada L.' }]);
      expect(await around(db.insert('users', { email: 'eve@example.com', display_name: 'Eve', manager_id: sql`(SELECT id FROM managers)` as any }, { returning: ['manager_id'] })).run(t.client))
        .toEqual({ manager_id: 1 });
    });

    it('an empty insert() as the innermost query runs a data-modifying CTE of each level', async () => {
      const
        eve = db.insert('users', { email: 'eve@example.com', display_name: 'Eve' }, { returning: ['id'] }),
        fay = db.insert('users', { email: 'fay@example.com', display_name: 'Fay' }, { returning: ['id'] });
      expect(await db.withCTEs({ eve }, db.withCTEs({ fay }, db.insert('users', []))).run(t.client)).toEqual([]);
      expect(await db.count('users', { email: db.conditions.isIn(['eve@example.com', 'fay@example.com']) }).run(t.client)).toBe(2);
    });

    it('three levels, and with no CTE at one level', async () => {
      const ada = sql`SELECT ${'display_name'} FROM ${'users'} WHERE ${'id'} IN (SELECT id FROM managers)`, main = sql`SELECT * FROM ada`;
      expect(await db.withCTEs({ reports }, db.withCTEs({ managers }, db.withCTEs({ ada }, main))).run(t.client)).toEqual([{ display_name: 'Ada' }]);
      expect(await db.withCTEs({ reports }, db.withCTEs({}, db.withCTEs({ managers, ada }, main))).run(t.client)).toEqual([{ display_name: 'Ada' }]);
      expect(await db.withCTEs({}, db.withCTEs({ reports, managers }, db.withCTEs({ ada }, main))).run(t.client)).toEqual([{ display_name: 'Ada' }]);
    });

    it('select(): its rows at the top level, a caller\'s transform kept; its aggregate in a lateral and in extras', async () => {
      const q = db.select('users', { manager_id: 1 }, { columns: ['id'], order: { by: 'id', direction: 'ASC' } });
      expect(await around(q).run(t.client)).toEqual([{ id: 2 }, { id: 3 }]);
      expect(await around(q).copy().run(t.client)).toEqual([{ id: 2 }, { id: 3 }]);
      const main = db.withCTEs({ managers }, q);
      main.runResultTransform = qr => qr.rows.map(row => row.result.id);
      expect(await db.withCTEs({ reports }, main).run(t.client)).toEqual([2, 3]);
      expect(await db.selectOne('users', { id: 1 }, { columns: ['id'], lateral: { ids: around(q) }, extras: { n: around(db.count('users', all)) } }).run(t.client))
        .toEqual({ id: 1, ids: [{ id: 2 }, { id: 3 }], n: 3 });
    });

    it('a no-op inner result runs no CTE of its own, a name at both levels included, nested and at the top level', async () => {
      const
        n = await db.count('users', all).run(t.client),
        eve = db.insert('users', { email: 'eve@example.com', display_name: 'Eve' }),
        ids = db.withCTEs({ eve }, db.select('users', all, { columns: ['id'] }));
      ids.noop = true;
      expect(await db.withCTEs({ reports }, db.withCTEs({ eve }, sql`SELECT 1 AS n`).copy({ noop: true })).run(t.client)).toEqual([]);
      expect(await db.withCTEs({ reports }, ids).run(t.client)).toEqual([]);
      expect(await db.withCTEs({ eve: reports }, db.withCTEs({ eve }, sql`SELECT 1 AS n`).copy({ noop: true })).run(t.client)).toEqual([]);
      expect(await db.count('users', all).run(t.client)).toBe(n);
    });

    it('a name at two levels is refused before any query', async () => {
      const n = await db.count('users', all).run(t.client);
      await expect(db.withCTEs({ managers: db.insert('users', { email: 'eve@example.com', display_name: 'Eve' }) }, db.withCTEs({ managers }, sql`SELECT 1`)).run(t.client))
        .rejects.toThrow('both name a CTE "managers"');
      expect(await db.count('users', all).run(t.client)).toBe(n);
    });
  });

  it('two names equal in their first 63 characters are refused before any query, where Postgres refused them (42712)', async () => {
    const n = await db.count('users', all).run(t.client), long = 'a'.repeat(63);
    await expect(db.withCTEs({ [`${long}x`]: db.insert('users', { email: 'eve@example.com', display_name: 'Eve' }), [`${long}y`]: reports }, sql`SELECT 1`).run(t.client))
      .rejects.toThrow(`gives two CTEs the name "${long}" (their first 63 characters; Postgres keeps at most a name's first 63 bytes)`);
    await expect(db.withCTEs({ [`${long}x`]: reports }, db.withCTEs({ [`${long}y`]: reports }, sql`SELECT 1`)).run(t.client))
      .rejects.toThrow(`both name a CTE "${long}" (their first 63 characters; Postgres keeps at most a name's first 63 bytes)`);
    expect(await db.count('users', all).run(t.client)).toBe(n);
  });

  it('two names equal in the 63 bytes a UTF8 database keeps and apart in a LATIN1 one run there, and get Postgres\'s 42712 here', async () => {
    // 'é' takes 2 bytes in UTF8, 1 in LATIN1: the database's encoding, which pgcast does not know as it compiles
    const
      server = inject('pgcastDb')!, name = `${server.prefix}latin1_${randomBytes(4).toString('hex')}`,
      e32 = 'é'.repeat(32),
      queries = [
        db.withCTEs({ [`${e32}x`]: sql`SELECT 1 AS n`, [`${e32}y`]: sql`SELECT 2 AS n` }, sql`SELECT * FROM ${`${e32}x`} UNION ALL SELECT * FROM ${`${e32}y`}`),
        db.withCTEs({ [`${e32}x`]: sql`SELECT 1 AS n` }, db.withCTEs({ [`${e32}y`]: sql`SELECT 2 AS n` }, sql`SELECT * FROM ${`${e32}x`} UNION ALL SELECT * FROM ${`${e32}y`}`)),
      ];
    await withAdminClient(server.url, c => c.query(`CREATE DATABASE "${name}" TEMPLATE template0 ENCODING 'LATIN1' LOCALE 'C'`));
    const latin1 = new pg.Client({ connectionString: urlForDatabase(server.url, name) });
    latin1.on('error', () => {});
    try {
      await latin1.connect();
      for (const query of queries) {
        expect(await query.run(latin1)).toEqual([{ n: 1 }, { n: 2 }]);
        expect(await pgError(t.client, () => query.run(t.client))).toMatchObject({ code: '42712' });
      }
    } finally {
      await latin1.end().catch(() => {});
      await withAdminClient(server.url, c => dropDatabase(c, name));
    }
  });

  it('a prepared main query and the result, each prepared under its own name, run on one connection', async () => {
    // a CTE named as the table makes the two texts give two counts: 3 accounts, 1 row of the CTE
    const
      tag = randomBytes(4).toString('hex'),
      query = db.count('accounts', all).prepared(`pgcast_ctes_alone_${tag}`),
      result = db.withCTEs({ accounts: sql`SELECT 1` }, query);
    expect(result.compile().name).toBeUndefined();
    expect(await query.run(t.client)).toBe(3);
    expect(await result.run(t.client)).toBe(1);
    expect(await result.prepared(`pgcast_ctes_with_${tag}`).run(t.client)).toBe(1);
    expect(await query.run(t.client)).toBe(3);
    expect(await result.run(t.client)).toBe(1);
  });

  it('a query prepared after the call keeps its name to its own text, and the result runs unprepared', async () => {
    const
      tag = randomBytes(4).toString('hex'),
      query = db.count('accounts', all),
      result = db.withCTEs({ accounts: sql`SELECT 1` }, query);
    query.prepared(`pgcast_ctes_late_${tag}`);
    expect(await query.run(t.client)).toBe(3);
    expect(await result.run(t.client)).toBe(1);
    expect(await query.run(t.client)).toBe(3);
  });
});

it.each(['inner', 'outer'])('keeps the rows transform through an empty %s CTE wrapper', async empty => {
  const q = db.select('users', { manager_id: 1 }, { columns: ['id'], order: { by: 'id', direction: 'ASC' } });
  const main = db.withCTEs(empty === 'inner' ? {} : { reports }, q);
  main.runResultTransform = qr => qr.rows.map(row => row.result.id);
  const outer = db.withCTEs(empty === 'outer' ? {} : { reports }, main);
  expect(await outer.run(t.client)).toEqual([2, 3]);
  expect(await outer.copy().run(t.client)).toEqual([{ id: 2 }, { id: 3 }]);
  expect(outer.compile()).toEqual(db.withCTEs({ reports }, q).compile());
  expect(outer.copy().compile()).toEqual(db.withCTEs({ reports }, q).copy().compile());
});
