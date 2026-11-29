// Copyright (C) 2026 Alexandre Demartin
//
// withCTEs() (decision 010 § 2), compilation only: the `text` and `values` of the CTEs before each shortcut,
// the empty case, and what the result keeps of the main query. Run on the fixture:
// test/integration/withCTEs.test.ts; hostile names: test/unit/injection.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import * as db from '../../src/db';
import { sql, param, parent, self, all } from '../../src/db';
import { resetConfig } from '../helpers/config';

afterEach(resetConfig);

const
  recent = sql`SELECT ${'id'} FROM ${'users'} WHERE ${'manager_id'} = ${param(1)}`,
  recentSQL = 'WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1)',
  inRecent = { owner_id: sql`${self} IN (SELECT id FROM recent)` };

describe('withCTEs', () => {
  it('one CTE before count()', () => {
    expect(db.withCTEs({ recent }, db.count('accounts', inRecent)).compile()).toEqual({
      text: `${recentSQL} SELECT count(*) AS result FROM "accounts" WHERE (("owner_id" IN (SELECT id FROM recent)))`,
      values: [1],
    });
  });

  it('two CTEs, in the order of the object, the second reading the first', () => {
    const rich = sql`SELECT ${'owner_id'} FROM ${'accounts'} WHERE ${'owner_id'} IN (SELECT id FROM recent)`;
    expect(db.withCTEs({ recent, rich }, db.select('users', { id: sql`${self} IN (SELECT owner_id FROM rich)` }, { columns: ['id'] })).compile()).toEqual({
      text: `${recentSQL}, "rich" AS (SELECT "owner_id" FROM "accounts" WHERE "owner_id" IN (SELECT id FROM recent)) SELECT json_build_object($2::text, "id") AS result FROM "users" WHERE (("id" IN (SELECT owner_id FROM rich)))`,
      values: [1, 'id'],
    });
  });

  it('an integer key comes first, as Object.keys() gives it', () => {
    expect(db.withCTEs({ b: sql`SELECT 1`, 2: sql`SELECT 2`, a: sql`SELECT 3` }, sql`SELECT 4`).compile().text)
      .toBe('WITH "2" AS (SELECT 2), "b" AS (SELECT 1), "a" AS (SELECT 3) SELECT 4');
  });

  it('with no CTE, gives a copy of the query, its own SQL, a map built at run time included', () => {
    const query = db.selectOne('users', all), ctes: { [name: string]: db.SQLFragment } = {};
    for (const result of [db.withCTEs({}, query), db.withCTEs(ctes, query)]) {
      expect(result).not.toBe(query);
      expect(result.compile()).toEqual(query.compile());
      expect(result.runResultTransform).toBe(query.runResultTransform);
    }
    // an empty insert() stays a no-op, which sends nothing
    const empty = db.withCTEs({}, db.insert('users', []));
    expect([empty.noop, empty.noopResult, empty.compile().text]).toEqual([true, [], `/* marked no-op: won't hit DB unless forced -> */ INSERT INTO "users" SELECT null WHERE false`]);
    ctes.recent = recent;
    expect(db.withCTEs(ctes, query).compile().text).toBe(`${recentSQL} SELECT to_json("users".*) AS result FROM "users" LIMIT $2`);
  });

  it('before each shortcut', () => {
    const before = (query: db.SQLFragment<any, any>) => db.withCTEs({ recent }, query).compile();
    expect({
      select: before(db.select('users', all)),
      selectOne: before(db.selectOne('users', all)),
      selectExactlyOne: before(db.selectExactlyOne('users', all)),
      count: before(db.count('users', all)),
      insert: before(db.insert('users', { email: 'eve@example.com', display_name: 'Eve' })),
      emptyInsert: before(db.insert('users', [])),
      emptyUpsert: before(db.upsert('users', [], 'email')),
    }).toEqual({
      select: { text: 'WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1) SELECT to_json("users".*) AS result FROM "users"', values: [1] },
      selectOne: { text: 'WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1) SELECT to_json("users".*) AS result FROM "users" LIMIT $2', values: [1, 1] },
      selectExactlyOne: { text: 'WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1) SELECT to_json("users".*) AS result FROM "users" LIMIT $2', values: [1, 1] },
      count: { text: `${recentSQL} SELECT count(*) AS result FROM "users"`, values: [1] },
      insert: { text: 'WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1) INSERT INTO "users" ("display_name", "email") VALUES ($2, $3) RETURNING to_json("users".*) AS result', values: [1, 'Eve', 'eve@example.com'] },
      // a no-op, an insert() or upsert() of no row, gives no row, from no table: the result is no no-op, so its CTEs run
      emptyInsert: { text: 'WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1) SELECT NULL::json AS result WHERE false', values: [1] },
      emptyUpsert: { text: 'WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1) SELECT NULL::json AS result WHERE false', values: [1] },
    });
  });

  it('a no-op as a CTE gives no row, a result column of none', () => {
    expect(db.withCTEs({ added: db.insert('users', []) }, sql`SELECT count(*) FROM added`).compile())
      .toEqual({ text: 'WITH "added" AS (SELECT NULL::json AS result WHERE false) SELECT count(*) FROM added', values: [] });
  });

  it('selectExactlyOne() keeps LIMIT 1 at the top level, as alone, and nested', () => {
    const one = db.selectExactlyOne('users', all);
    expect(db.withCTEs({ recent }, one).compile()).toEqual({
      text: `${recentSQL} SELECT to_json("users".*) AS result FROM "users" LIMIT $2`,
      values: [1, 1],
    });
    expect(db.withCTEs({}, one).compile()).toEqual({ text: 'SELECT to_json("users".*) AS result FROM "users" LIMIT $1', values: [1] });
    expect(db.select('accounts', all, { lateral: { u: db.withCTEs({ recent }, one) } }).compile().values).toEqual([1, 1]);
    expect(db.withCTEs({ recent }, one).prepared('one_with').compile()).toMatchObject({ values: [1, 1], name: 'one_with' });
  });

  it('select(): the main query is its rows query, a CTE keeps its json_agg', () => {
    const ids = db.select('users', all, { columns: ['id'] }), idsText = 'SELECT json_build_object($2::text, "id") AS result FROM "users"';
    expect(db.withCTEs({ recent }, ids).compile()).toEqual({ text: `${recentSQL} ${idsText}`, values: [1, 'id'] });
    expect(db.withCTEs({}, ids).compile()).toEqual({ text: 'SELECT json_build_object($1::text, "id") AS result FROM "users"', values: ['id'] });
    expect(db.withCTEs({ s: db.select('users', { id: 1 }) }, db.select('accounts', all)).compile()).toEqual({
      text: `WITH "s" AS (SELECT coalesce(json_agg(result), '[]') AS result FROM (SELECT to_json("users".*) AS result FROM "users" WHERE ("id" = $1)) AS "sq_users") SELECT to_json("accounts".*) AS result FROM "accounts"`,
      values: [1],
    });
    // nested and copied, the aggregate, as the shortcut nested; prepared on request, the name goes with the rows text
    const nested = db.selectOne('users', { id: 1 }, { lateral: { ids: db.withCTEs({ recent }, ids) } }).compile().text;
    expect(nested).toContain(`AS (SELECT "id" FROM "users" WHERE "manager_id" = $`);
    expect(nested).toContain(`SELECT coalesce(json_agg(result), '[]') AS result FROM (SELECT json_build_object(`);
    expect(db.withCTEs({ recent }, ids).copy().compile().text).toBe(`${recentSQL} SELECT coalesce(json_agg(result), '[]') AS result FROM (${idsText}) AS "sq_users"`);
    expect(db.withCTEs({ recent }, ids).prepared('ids_with').compile()).toEqual({ text: `${recentSQL} ${idsText}`, values: [1, 'id'], name: 'ids_with' });
    const main = db.withCTEs({ recent }, ids).prepared('ids_with');
    expect(main.copy().compile().name).not.toBe(main.preparedName);
    expect(main.copy().compile().values).toEqual([1, 'id']);
    expect(db.withCTEs({ recent }, ids).runResultTransform).toBe(ids.runResultTransform);
  });

  it('select(): reads the noop and parentTable of the query at the call, as nested, whatever a top-level compile set', () => {
    const one = sql`SELECT 1`, idsText = 'WITH "one" AS (SELECT 1) SELECT json_build_object($1::text, "id") AS result FROM "users"';
    // a no-op set, compiled at the top level, then unset, before the call
    const before = db.select('users', all, { columns: ['id'] });
    before.noop = true; before.compile(); before.noop = false;
    expect(db.withCTEs({ one }, before).compile()).toEqual({ text: idsText, values: ['id'] });
    // set and compiled at the top level after the call
    const after = db.select('users', all, { columns: ['id'] }), result = db.withCTEs({ one }, after);
    after.noop = true; after.compile();
    expect(result.compile()).toEqual({ text: idsText, values: ['id'] });
    // a parentTable set, compiled, then unset, before the call: parent() has no table, as in a query never compiled
    const owned = db.select('accounts', { owner_id: parent('id') }, { columns: ['id'] });
    owned.parentTable = 'users'; owned.compile(); delete owned.parentTable;
    expect(() => db.withCTEs({ one }, owned).compile()).toThrow("The 'parent' table alias has no meaning here");
    // the query itself, at the top level, reads its own at each compile
    expect(after.compile()).toEqual({ text: '/* marked no-op: won\'t hit DB unless forced -> */ SELECT json_build_object($1::text, "id") AS result FROM "users"', values: ['id'] });
    after.noop = false;
    expect(after.prepared('ids_late').compile()).toEqual({ text: 'SELECT json_build_object($1::text, "id") AS result FROM "users"', values: ['id'], name: 'ids_late' });
  });

  it('select(): never takes the prepared() name of the query, set before the call or after', () => {
    const one = sql`SELECT 1`, ids = { text: 'WITH "one" AS (SELECT 1) SELECT json_build_object($1::text, "id") AS result FROM "users"', values: ['id'] };
    const before = db.select('users', all, { columns: ['id'] }).prepared('p1');
    before.compile(); delete before.preparedName;
    expect(db.withCTEs({ one }, before).compile()).toEqual(ids);
    const after = db.select('users', all, { columns: ['id'] }), result = db.withCTEs({ one }, after);
    after.prepared('p2');
    expect(result.compile()).toEqual(ids);
  });

  it('a write shortcut as a CTE', () => {
    const eve = db.insert('users', { email: 'eve@example.com', display_name: 'Eve' }, { returning: ['id'] });
    expect(db.withCTEs({ eve }, db.select('users', all, { columns: ['display_name'] })).compile()).toEqual({
      text: `WITH "eve" AS (INSERT INTO "users" ("display_name", "email") VALUES ($1, $2) RETURNING json_build_object($3::text, "id") AS result) SELECT json_build_object($4::text, "display_name") AS result FROM "users"`,
      values: ['Eve', 'eve@example.com', 'id', 'display_name'],
    });
  });

  it('in parentheses as an extras value and as an insert() value, as the shortcut is', () => {
    expect(db.select('users', all, { extras: { n: db.withCTEs({ recent }, db.count('accounts', all)) } }).compile()).toEqual({
      text: `SELECT to_json("row_users".*) AS result FROM (SELECT "users".*, (WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1) SELECT count(*) AS result FROM "accounts") AS "n" FROM "users") AS "row_users"`,
      values: [1],
    });
    const name = db.withCTEs({ recent }, db.selectOne('users', all, { columns: ['display_name'] }));
    expect(db.insert('users', { email: 'x@example.com', display_name: name as any }).compile()).toEqual({
      text: `INSERT INTO "users" ("display_name", "email") VALUES ((WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1) SELECT json_build_object($2::text, "display_name") AS result FROM "users" LIMIT $3), $4) RETURNING to_json("users".*) AS result`,
      values: [1, 'display_name', 1, 'x@example.com'],
    });
    // a sql fragment as the main query is written as given, as the fragment itself is
    expect(db.select('users', all, { extras: { n: db.withCTEs({ recent }, sql`SELECT 1`) as db.SQLFragment<any> } }).compile().text)
      .toContain(`SELECT "users".*, ${recentSQL} SELECT 1 AS "n" FROM "users"`);
  });

  it('in a lateral, parent() in the main query and in a CTE naming the parent', () => {
    const mine = sql`SELECT ${'id'} FROM ${'accounts'} WHERE ${'owner_id'} = ${parent('id')}`;
    expect(db.select('users', all, { lateral: { n: db.withCTEs({ mine }, db.count('accounts', { owner_id: parent('id') })) } }).compile()).toEqual({
      text: `SELECT to_json("row_users".*) AS result FROM (SELECT "users".*, "lateral_n".result AS "n" FROM "users" LEFT JOIN LATERAL (WITH "mine" AS (SELECT "id" FROM "accounts" WHERE "owner_id" = "users"."id") SELECT count(*) AS result FROM "accounts" WHERE ("owner_id" = "users"."id")) AS "lateral_n" ON true) AS "row_users"`,
      values: [],
    });
  });

  it('a name is one identifier, its " doubled, never split on .', () => {
    expect(db.withCTEs({ Recent: sql`SELECT 1`, 'a.b': sql`SELECT 2`, '"q"': sql`SELECT 3` }, sql`SELECT 4`).compile().text)
      .toBe('WITH "Recent" AS (SELECT 1), "a.b" AS (SELECT 2), """q""" AS (SELECT 3) SELECT 4');
  });

  it('two names Postgres reads as one in any encoding are refused as the query compiles: equal once quoted and sent, or in their first 63 characters', () => {
    const
      long = 'a'.repeat(63),
      message = (name: string) => `This \`withCTEs()\` gives two CTEs the name ${name}, which Postgres refuses in one \`WITH\` (42712): rename one of them.`,
      cut = (kept: string) => `"${kept}" (their first 63 characters; Postgres keeps at most a name's first 63 bytes)`;
    expect(() => db.withCTEs({ 'a"b': sql`SELECT 1`, 'a""b': sql`SELECT 2` }, sql`SELECT 3`).compile()).toThrow(message('"a""b"'));
    // pg sends a lone surrogate as U+FFFD
    expect(() => db.withCTEs({ 'x\uD800': sql`SELECT 1`, 'x\uDC00': sql`SELECT 2` }, sql`SELECT 3`).compile()).toThrow(message('"x\uFFFD"'));
    expect(() => db.withCTEs({ [`${long}x`]: sql`SELECT 1`, [`${long}y`]: sql`SELECT 2` }, sql`SELECT 3`).compile()).toThrow(message(cut(long)));
    expect(() => db.withCTEs({ [long]: sql`SELECT 1`, [`${long}x`]: sql`SELECT 2` }, sql`SELECT 3`).compile()).toThrow(message(cut(long)));
    expect(() => db.withCTEs({ [`${'é'.repeat(63)}x`]: sql`SELECT 1`, [`${'é'.repeat(63)}中`]: sql`SELECT 2` }, db.select('users', all)).compile())
      .toThrow(message(cut('é'.repeat(63))));
    // equal in the 63 bytes a UTF8 database keeps, apart in a LATIN1 one, where 'é' takes 1 byte: left to Postgres
    expect(db.withCTEs({ [`${'é'.repeat(32)}x`]: sql`SELECT 1`, [`${'é'.repeat(32)}y`]: sql`SELECT 2` }, sql`SELECT 3`).compile().text)
      .toBe(`WITH "${'é'.repeat(32)}x" AS (SELECT 1), "${'é'.repeat(32)}y" AS (SELECT 2) SELECT 3`);
    expect(db.withCTEs({ [`${'a'.repeat(62)}é`]: sql`SELECT 1`, [`${'a'.repeat(62)}è`]: sql`SELECT 2` }, sql`SELECT 3`).compile().text)
      .toBe(`WITH "${'a'.repeat(62)}é" AS (SELECT 1), "${'a'.repeat(62)}è" AS (SELECT 2) SELECT 3`);
    // names Postgres keeps apart are written as before
    expect(db.withCTEs({ [`${'a'.repeat(62)}b`]: sql`SELECT 1`, [`${'a'.repeat(62)}é`]: sql`SELECT 2`, [`${long}é`]: sql`SELECT 3` }, sql`SELECT 4`).compile().text)
      .toBe(`WITH "${'a'.repeat(62)}b" AS (SELECT 1), "${'a'.repeat(62)}é" AS (SELECT 2), "${long}é" AS (SELECT 3) SELECT 4`);
  });

  it('keeps what the main query carries: its transform, parentTable and select() mark; never a no-op', () => {
    const count = db.count('accounts', all), result = db.withCTEs({ recent }, count);
    expect(result).not.toBe(count);
    expect(result.runResultTransform).toBe(count.runResultTransform);
    expect(result['parenthesisedInExtras']).toBe(true);
    expect(db.withCTEs({ recent }, sql`SELECT 1`)['parenthesisedInExtras']).toBe(false);
    const nested = count.copy({ parentTable: 'u' });
    expect(db.withCTEs({ recent }, nested).parentTable).toBe('u');
    const empty = db.insert('users', []), emptyResult = db.withCTEs({ recent }, empty);
    expect([emptyResult.noop, emptyResult.noopResult]).toEqual([false, []]);
    // and so does a copy of the result
    const copied = result.copy();
    expect([copied.runResultTransform, copied['parenthesisedInExtras'], copied.compile().text])
      .toEqual([count.runResultTransform, true, result.compile().text]);
  });

  it('is never prepared, so a prepared main query or CTE keeps its name to its own text', () => {
    const query = db.count('accounts', all).prepared('accounts_count'), cte = sql`SELECT 1`.prepared('one');
    const result = db.withCTEs({ recent: cte }, query);
    expect(result.compile()).toEqual({ text: 'WITH "recent" AS (SELECT 1) SELECT count(*) AS result FROM "accounts"', values: [] });
    expect([result.preparedName, query.preparedName, cte.preparedName]).toEqual([undefined, 'accounts_count', 'one']);
    expect(query.compile()).toEqual({ text: 'SELECT count(*) AS result FROM "accounts"', values: [], name: 'accounts_count' });
    // prepared on request, under its own name
    expect(result.prepared('accounts_count_with').compile().name).toBe('accounts_count_with');
    // with no CTE, an unprepared copy too, so prepared() on it never renames the caller's query
    expect(db.withCTEs({}, query).compile()).toEqual({ text: 'SELECT count(*) AS result FROM "accounts"', values: [] });
    expect(db.withCTEs({}, query).prepared('accounts_count_none').compile().name).toBe('accounts_count_none');
    expect(query.compile().name).toBe('accounts_count');
  });

  describe('around another withCTEs(): one WITH, its own CTEs first', () => {
    const
      one = sql`SELECT ${param(2)}`, two = sql`SELECT 3`,
      oneTwo = `${recentSQL}, "one" AS (SELECT $2), "two" AS (SELECT 3)`;

    it('two and three levels, an inner CTE reading an outer one, the values in order', () => {
      expect(db.withCTEs({ recent }, db.withCTEs({ one }, sql`SELECT * FROM one, recent`)).compile())
        .toEqual({ text: `${recentSQL}, "one" AS (SELECT $2) SELECT * FROM one, recent`, values: [1, 2] });
      expect(db.withCTEs({ recent }, db.withCTEs({ one }, db.withCTEs({ two }, sql`SELECT * FROM two`))).compile())
        .toEqual({ text: `${oneTwo} SELECT * FROM two`, values: [1, 2] });
      expect(db.withCTEs({ recent }, db.withCTEs({ one: sql`SELECT id FROM recent` }, sql`SELECT * FROM one`)).compile().text)
        .toBe(`${recentSQL}, "one" AS (SELECT id FROM recent) SELECT * FROM one`);
    });

    it('with no CTE at any level, and a copy of the result', () => {
      const inner = db.withCTEs({ one, two }, sql`SELECT * FROM two`), text = `${oneTwo} SELECT * FROM two`;
      expect(db.withCTEs({}, inner).compile().text).toBe('WITH "one" AS (SELECT $1), "two" AS (SELECT 3) SELECT * FROM two');
      expect(db.withCTEs({ recent }, db.withCTEs({}, inner)).compile().text).toBe(text);
      expect(db.withCTEs({ recent }, db.withCTEs({}, db.withCTEs({}, inner))).compile().text).toBe(text);
      expect(db.withCTEs({ recent }, inner.copy()).compile().text).toBe(text);
      expect(db.withCTEs({ recent }, db.withCTEs({ one }, db.withCTEs({}, sql`SELECT 4`))).compile().text)
        .toBe(`${recentSQL}, "one" AS (SELECT $2) SELECT 4`);
      // the inner result is left as it was
      expect(inner.compile().text).toBe('WITH "one" AS (SELECT $1), "two" AS (SELECT 3) SELECT * FROM two');
    });

    it('each shortcut as the innermost query, an empty insert() included', () => {
      const around = (query: db.SQLFragment<any, any>) => db.withCTEs({ recent }, db.withCTEs({ one }, query));
      expect({
        select: around(db.select('users', all, { columns: ['id'] })).compile(),
        selectOne: around(db.selectOne('users', all)).compile(),
        count: around(db.count('users', all)).compile(),
        insert: around(db.insert('users', { email: 'eve@example.com', display_name: 'Eve' }, { returning: ['id'] })).compile(),
        update: around(db.update('users', { display_name: 'Eve' }, { id: 2 }, { returning: ['id'] })).compile(),
        emptyInsert: around(db.insert('users', [])).compile(),
      }).toEqual({
        select: { text: `${recentSQL}, "one" AS (SELECT $2) SELECT json_build_object($3::text, "id") AS result FROM "users"`, values: [1, 2, 'id'] },
        selectOne: { text: `${recentSQL}, "one" AS (SELECT $2) SELECT to_json("users".*) AS result FROM "users" LIMIT $3`, values: [1, 2, 1] },
        count: { text: `${recentSQL}, "one" AS (SELECT $2) SELECT count(*) AS result FROM "users"`, values: [1, 2] },
        insert: { text: `${recentSQL}, "one" AS (SELECT $2) INSERT INTO "users" ("display_name", "email") VALUES ($3, $4) RETURNING json_build_object($5::text, "id") AS result`, values: [1, 2, 'Eve', 'eve@example.com', 'id'] },
        update: { text: `${recentSQL}, "one" AS (SELECT $2) UPDATE "users" SET ("display_name") = ROW($3) WHERE ("id" = $4) RETURNING json_build_object($5::text, "id") AS result`, values: [1, 2, 'Eve', 2, 'id'] },
        emptyInsert: { text: `${recentSQL}, "one" AS (SELECT $2) SELECT NULL::json AS result WHERE false`, values: [1, 2] },
      });
      expect(around(db.insert('users', [])).noop).toBe(false);
    });

    it('select(): its rows form at the top level, its aggregate nested and copied, its transforms kept', () => {
      const ids = db.select('users', all, { columns: ['id'] }), result = db.withCTEs({ recent }, db.withCTEs({ one }, ids));
      const rows = 'SELECT json_build_object($3::text, "id") AS result FROM "users"';
      expect(result.compile().text).toBe(`${recentSQL}, "one" AS (SELECT $2) ${rows}`);
      expect(result.runResultTransform).toBe(ids.runResultTransform);
      expect(result.copy().compile().text).toBe(`${recentSQL}, "one" AS (SELECT $2) SELECT coalesce(json_agg(result), '[]') AS result FROM (${rows}) AS "sq_users"`);
      expect(db.withCTEs({ recent }, db.withCTEs({}, db.withCTEs({ one }, ids))).compile().text).toBe(`${recentSQL}, "one" AS (SELECT $2) ${rows}`);
      const lateral = db.selectOne('accounts', all, { lateral: { ids: result } }).compile().text;
      expect(lateral).toContain(`LEFT JOIN LATERAL (WITH "recent" AS (SELECT "id" FROM "users" WHERE "manager_id" = $1), "one" AS (SELECT $2) SELECT coalesce(json_agg(result), '[]') AS result FROM (`);
      expect(lateral.match(/WITH/g)).toHaveLength(1);
    });

    it('a no-op result is written as a no-op query, nested and at the top level, its CTEs and names left out', () => {
      const none = `${recentSQL} SELECT NULL::json AS result WHERE false`;
      expect(db.withCTEs({ recent }, db.withCTEs({ one }, sql`SELECT 4`).copy({ noop: true })).compile()).toEqual({ text: none, values: [1] });
      const ids = db.withCTEs({ one }, db.select('users', all, { columns: ['id'] }));
      ids.noop = true;
      const result = db.withCTEs({ recent }, ids);
      expect(result.compile()).toEqual({ text: none, values: [1] });
      expect(result.copy().compile()).toEqual({ text: none, values: [1] });
      expect(db.withCTEs({ one: two }, db.withCTEs({ one }, sql`SELECT 4`).copy({ noop: true })).compile().text)
        .toBe('WITH "one" AS (SELECT 3) SELECT NULL::json AS result WHERE false');
    });

    it('keeps the parentTable of the inner result, nested and at the top level; never its prepared() name', () => {
      const ofParent = { one: sql`SELECT ${parent('id')}` }, text = `${recentSQL}, "one" AS (SELECT "users"."id") SELECT 4`;
      expect(db.withCTEs({ recent }, db.withCTEs(ofParent, sql`SELECT 4`).copy({ parentTable: 'users' })).compile().text).toBe(text);
      const ids = db.withCTEs(ofParent, db.select('accounts', all, { columns: ['id'] }));
      ids.parentTable = 'users';
      expect(db.withCTEs({ recent }, ids).compile().text)
        .toBe(`${recentSQL}, "one" AS (SELECT "users"."id") SELECT json_build_object($2::text, "id") AS result FROM "accounts"`);
      // in a lateral, the parent of the lateral, at each level
      const lateral = db.withCTEs({ recent: sql`SELECT ${parent('id')}` }, db.withCTEs(ofParent, db.count('accounts', { owner_id: parent('id') })));
      expect(db.selectOne('users', all, { lateral: { n: lateral } }).compile().text).toContain(
        'LEFT JOIN LATERAL (WITH "recent" AS (SELECT "users"."id"), "one" AS (SELECT "users"."id") SELECT count(*) AS result FROM "accounts" WHERE ("owner_id" = "users"."id")) AS "lateral_n" ON true');
      const inner = db.withCTEs({ one }, sql`SELECT 4`).prepared('inner_before'), result = db.withCTEs({ recent }, inner);
      inner.prepared('inner_after');
      expect(result.compile()).toEqual({ text: `${recentSQL}, "one" AS (SELECT $2) SELECT 4`, values: [1, 2] });
    });

    it('in parentheses as an extras value, one WITH', () => {
      expect(db.select('users', all, { extras: { n: db.withCTEs({ recent }, db.withCTEs({ one }, db.count('accounts', all))) } }).compile()).toEqual({
        text: `SELECT to_json("row_users".*) AS result FROM (SELECT "users".*, (${recentSQL}, "one" AS (SELECT $2) SELECT count(*) AS result FROM "accounts") AS "n" FROM "users") AS "row_users"`,
        values: [1, 2],
      });
    });

    it('a sql template or a copy with its SQL changed is the caller\'s SQL, written as given', () => {
      const inner = db.withCTEs({ two }, sql`SELECT 4`);
      expect(db.withCTEs({ recent }, sql`${inner}`).compile().text).toBe(`${recentSQL} WITH "two" AS (SELECT 3) SELECT 4`);
      expect(db.withCTEs({ recent }, inner.copy({ literals: ['(', ')'] })).compile().text).toBe(`${recentSQL} (WITH "two" AS (SELECT 3) SELECT 4)`);
    });

    it('a name at two levels is refused as the query compiles, before any query, as written', () => {
      const message = 'This `withCTEs()` and the `withCTEs()` of its query both name a CTE "two", and pgcast writes their CTEs in one `WITH`, where Postgres refuses a name twice (42712): rename one of them.';
      expect(() => db.withCTEs({ two: one }, db.withCTEs({ two }, sql`SELECT 4`)).compile()).toThrow(message);
      expect(() => db.withCTEs({ two: one }, db.withCTEs({ recent }, db.withCTEs({ two }, db.select('users', all)))).compile()).toThrow(message);
      expect(() => db.withCTEs({ 'a"b': one }, db.withCTEs({ 'a""b': two }, sql`SELECT 4`)).compile()).toThrow('name a CTE "a""b"');
      expect(() => db.select('users', all, { lateral: { n: db.withCTEs({ two: one }, db.withCTEs({ two }, db.count('accounts', all))) } }).compile()).toThrow(message);
      // two names equal in their first 63 characters, so in the first 63 bytes Postgres keeps in any encoding
      const long = 'a'.repeat(63), cut = (kept: string) => `both name a CTE "${kept}" (their first 63 characters; Postgres keeps at most a name's first 63 bytes), and pgcast`;
      expect(() => db.withCTEs({ [`${long}x`]: one }, db.withCTEs({ [`${long}y`]: two }, sql`SELECT 4`)).compile()).toThrow(cut(long));
      expect(() => db.withCTEs({ [`${'é'.repeat(63)}x`]: one }, db.withCTEs({ recent }, db.withCTEs({ [`${'é'.repeat(63)}中`]: two }, db.count('users', all)))).compile())
        .toThrow(cut('é'.repeat(63)));
      expect(() => db.withCTEs({ 'x\uD800': one }, db.withCTEs({ 'x\uDC00': two }, sql`SELECT 4`)).compile()).toThrow('both name a CTE "x\uFFFD", and pgcast');
      // apart in a LATIN1 database: left to Postgres
      expect(db.withCTEs({ [`${'é'.repeat(32)}x`]: one }, db.withCTEs({ [`${'é'.repeat(32)}y`]: two }, sql`SELECT 4`)).compile().text)
        .toBe(`WITH "${'é'.repeat(32)}x" AS (SELECT $1), "${'é'.repeat(32)}y" AS (SELECT 3) SELECT 4`);
      // a name differing in case is another name
      expect(db.withCTEs({ Two: one }, db.withCTEs({ two }, sql`SELECT 4`)).compile().text).toBe('WITH "Two" AS (SELECT $1), "two" AS (SELECT 3) SELECT 4');
    });
  });

  it('is not prepared by a prepared() called on the query or a CTE after the call', () => {
    const query = db.count('accounts', all), cte = sql`SELECT 1`;
    const result = db.withCTEs({ recent: cte }, query), none = db.withCTEs({}, query);
    query.prepared('accounts_count_late');
    cte.prepared('one_late');
    expect(result.compile()).toEqual({ text: 'WITH "recent" AS (SELECT 1) SELECT count(*) AS result FROM "accounts"', values: [] });
    expect(none.compile()).toEqual({ text: 'SELECT count(*) AS result FROM "accounts"', values: [] });
  });
});
