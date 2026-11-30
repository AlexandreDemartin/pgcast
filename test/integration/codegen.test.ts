// Copyright (C) 2026 Alexandre Demartin
//
// Characterization of the codegen output against the fixture: what Zapatos 6.6.1
// produces today, surprises included (they are fixed in chapter 2, not here).
//   * tsForConfig(): one frozen file per configuration, in test/__snapshots__/codegen/;
//   * generate(): the files written to disk for the main configuration, frozen in
//     test/generated/, which `npm run typecheck` compiles (test/generated/tsconfig.json);
//   * the CLI with --check: those files compared with the disk, nothing written.
// Update after an intended change: `npx vitest run -u test/integration/codegen.test.ts`.
// -u never deletes a file: a stale snapshot is removed by hand (the orphan test names it).
// The CLI prints a failed query and exits with code 1 (tested in child processes).

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi, type MockInstance } from 'vitest';
import {
  check as checkDefault, definitionForRelationInSchema, enumDataForSchema, finaliseConfig, generate as generateDefault, relationsInSchema, tsForConfig,
  tsTypeForPgType,
  type Config,
} from '../../src/generate';
import * as runtime from '../../src/db';
import { cliConfig, runCli } from '../../src/generate/cliConfig';
import { createDatabase, dropDatabase, urlForDatabase, withAdminClient } from '../helpers/databases';
import { useTestDatabase } from '../helpers/db';
import { pgError } from '../helpers/pgError';

const t = useTestDatabase();

// The catalogue's first relations query sorts on lower(table_name).
const trapPath = '-c search_path=query_trap,pg_catalog';
const queryTrap = `
  CREATE SCHEMA query_trap;
  CREATE FUNCTION query_trap.lower(name) RETURNS text LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'introspection fails on purpose'; END $$;
`;

const snapshotDir = '../__snapshots__/codegen';
const generatedDir = fileURLToPath(new URL('../generated', import.meta.url));

/**
 * The folder of this file's temporary folders: a project that installs this package as both `zapatos` and `pgcast`,
 * so that `<moduleNames>/db` resolves from each, and no run there is stopped or noted for it.
 */
const projects = mkdtempSync(join(tmpdir(), 'pgcast-projects-'));
mkdirSync(join(projects, 'node_modules'));
for (const name of ['zapatos', 'pgcast']) {
  symlinkSync(fileURLToPath(new URL('../..', import.meta.url)), join(projects, 'node_modules', name), 'dir');
}
afterAll(() => rmSync(projects, { recursive: true, force: true }));

/**
 * generate() and check() on 7.x's `zapatos/*`, which the fixture's files hold, unless the config sets `moduleNames`;
 * 8.0's default, `pgcast/*`, is tested in describe('moduleNames').
 */
const generate = (config: Config) => generateDefault(config == null ? config : { moduleNames: 'zapatos', ...config });
const checkFiles = (config: Config) => checkDefault(config == null ? config : { moduleNames: 'zapatos', ...config });

type Schemas = NonNullable<Config['schemas']>;
const all = { include: '*' as const, exclude: [] };
const only = (...include: string[]) => ({ include, exclude: [] });

/** The configuration test/generated/ is produced with: every fixture schema with relations but `edge`. */
const main: Config = { schemas: { public: all, extra: all }, unprefixedSchema: 'public' };

/** Custom types of every kind: domains, composites, a custom range, unknown built-ins, cross-schema enums. */
const customTypesSchemas: Schemas = { public: only('users', 'products'), extra: only('type_zoo') };

const cinema: Config = { schemas: { cinema: all }, unprefixedSchema: 'cinema' };
const constraintNames = { ...cinema, constraintNames: true };
const constraintNamesOff: Config[] = [{}, { constraintNames: false }, JSON.parse('{"constraintNames":null}')];

// [snapshot file name, configuration]
const variants: [string, Config][] = [
  ['unprefixedSchema-null', {
    schemas: { public: only('users', 'OrderLines'), extra: only('articles') }, unprefixedSchema: null,
  }],
  ['schemaJSDoc-false', { schemas: { public: only('users', 'accounts') }, schemaJSDoc: false }],
  ['customTypesTransform-PgMy_type', { schemas: customTypesSchemas, customTypesTransform: 'PgMy_type' }],
  ['customTypesTransform-my_type', { schemas: customTypesSchemas, customTypesTransform: 'my_type' }],
  ['customTypesTransform-PgMyType', { schemas: customTypesSchemas, customTypesTransform: 'PgMyType' }],
  ['customTypesTransform-function', { schemas: customTypesSchemas, customTypesTransform: s => `Custom_${s}` }],
  // pgcast/schema, pgcast/custom and pgcast/db, and the zapatos/schema that src/db's declarations import
  ['moduleNames-pgcast', { schemas: customTypesSchemas, moduleNames: 'pgcast' }],
  ['constraintNames', constraintNames],
  // extra.type_zoo's c_enum_array in Selectable is the label array a custom parser returns
  ['enumArraysTypedAsText-false', { schemas: customTypesSchemas, enumArraysTypedAsText: false }],
  // only extra.type_zoo's c_interval differs, in the four interfaces but JSONSelectable; the placeholders are the same
  ['intervalsTypedAsObjects-false', { schemas: customTypesSchemas, intervalsTypedAsObjects: false }],
  // the fixture's schema unions, which only this variant reads, beside public.users: the unions of unions.book_format,
  // cover, edition, quirk and shelf, and their placeholders naming them
  ['unions', { schemas: { public: only('users'), unions: all } }],
  ['columnOptions', {
    schemas: { public: only('users', 'accounts'), extra: only('articles') },
    columnOptions: {
      '*': {
        owner_id: { insert: 'optional' },  // accounts.owner_id: NOT NULL, no default
        created_at: { insert: 'excluded', update: 'excluded' },
        author_id: { update: 'excluded' },
      },
      // a table entry replaces the '*' entry of the same column as a whole: users.created_at is insertable again
      users: { created_at: { update: 'auto' }, display_name: { insert: 'optional', update: 'excluded' } },
      // a table of another schema is keyed with its prefix...
      'extra.articles': { body: { insert: 'excluded' } },
      // ...and only with it: neither key below matches anything
      articles: { author_id: { insert: 'excluded' } },
      'public.accounts': { balance: { update: 'excluded' } },
    },
  }],
  ['include-exclude-lists', {
    schemas: {
      // exclude wins; no_such_table generates nothing, with a warning (§ include entries that match no relation)
      public: { include: ['users', 'accounts', 'products', 'no_such_table'], exclude: ['products'] },
      extra: { include: '*', exclude: ['type_zoo', 'imported_lines'] },
    },
  }],
  ['exclude-star', { schemas: { public: { include: '*', exclude: '*' }, extra: { include: ['articles'], exclude: '*' } } }],
  ['edge', { schemas: { edge: all } }],
];

const withoutCustomTypes = ['exclude-star', 'edge'];

const db = () => ({ connectionString: urlForDatabase(inject('pgcastDb')!.url, t.name) });
const quiet = { warningListener: false, progressListener: false, debugListener: false } as const;
const noDebug = () => void 0;

const codegen = (config: Config) => tsForConfig(finaliseConfig({ moduleNames: 'zapatos', ...config, ...quiet, db: db() }), noDebug);

/** The same, on a server that refuses every connection: a run that rejects with its own error sent no query. */
const unreachable = { connectionString: 'postgres://nobody@127.0.0.1:1/none' };
const codegenWithoutQueries = (config: Config) =>
  tsForConfig(finaliseConfig({ moduleNames: 'zapatos', ...config, ...quiet, db: unreachable }), noDebug);

/** The warnings of a run, but the bigint note, which comes once per process. */
const warningsOf = async (config: Config) => {
  const warnings: string[] = [];
  await tsForConfig(finaliseConfig({
    moduleNames: 'zapatos', ...config, ...quiet, warningListener: s => warnings.push(s), db: db(), outDir: 'src',
  }), noDebug);
  return warnings.filter(w => !w.startsWith('Note: this database has bigint'));
};

const warningsFor = (schemas: Schemas, config: Config = {}) => warningsOf({ ...config, schemas });

/** Custom type placeholders, sorted by name: tsForConfig() inserts them in query completion order. */
const customFiles = (files: Record<string, string>) =>
  Object.keys(files).sort().map(name => `// ===== custom/${name}.d.ts =====\n${files[name]}`).join('\n');

/** The placeholder of a domain over text as Zapatos 6.6.1 and 7.x by default wrote it: `string`. */
const stringPlaceholder = (name: string) => `/*
** Please edit this file as needed **
It's been generated by Zapatos as a custom type definition placeholder, and won't be overwritten
*/

declare module 'zapatos/custom' {
  export type ${name} = string;  // replace with your custom type or interface as desired
}
`;

/** The namespace of `table` in a generated schema, up to its last type. */
const tableBlock = (schema: string, table: string) => {
  const start = schema.indexOf(`export namespace ${table} {`);
  return schema.slice(start, schema.indexOf('\n  }\n', schema.indexOf('export type SQL = ', start)));
};

describe('tsForConfig()', () => {
  it.each(variants)('%s', async (name, config) => {
    const { ts: schema, customTypeSourceFiles } = await codegen(config);
    await expect(schema).toMatchFileSnapshot(`${snapshotDir}/${name}.d.ts`);
    const hasCustomTypes = Object.keys(customTypeSourceFiles).length > 0;
    expect(hasCustomTypes).toBe(!withoutCustomTypes.includes(name));
    if (hasCustomTypes) {
      await expect(customFiles(customTypeSourceFiles)).toMatchFileSnapshot(`${snapshotDir}/${name}.custom.d.ts`);
    }
  });

  it('gives the same text on two successive runs', async () => {
    const first = await codegen(main);
    const second = await codegen(main);
    expect(second.ts).toBe(first.ts);
    expect(customFiles(second.customTypeSourceFiles)).toBe(customFiles(first.customTypeSourceFiles));
  });

  it.each(variants.filter(([name]) => name !== 'constraintNames'))('%s is identical with constraintNames off', async (_, variant) => {
    const omitted = await codegen(variant);
    for (const setting of constraintNamesOff.slice(1)) {
      expect(await codegen({ ...variant, ...setting })).toEqual(omitted);
    }
  });
});

// Each test here runs one to three tsc compiles: 5.6 s on CI and 12.8 s locally under load, past the 5 s default (#525).
describe('variant snapshots', { timeout: 30_000 }, () => {
  const snapshotPath = fileURLToPath(new URL(snapshotDir, import.meta.url));
  let declarationDir: string;

  // the declarations of src/db, emitted afresh: a consumer compiles against them, not the sources;
  // under node_modules, so that they resolve 'pg'
  beforeAll(() => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
    declarationDir = mkdtempSync(join(root, 'node_modules/.cache/pgcast-declarations-'));
    const { config } = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    const { options, fileNames } = ts.parseJsonConfigFileContent(config, ts.sys, root);
    ts.createProgram(fileNames, { ...options, emitDeclarationOnly: true, outDir: declarationDir }).emit();
  });
  afterAll(() => { if (declarationDir) rmSync(declarationDir, { recursive: true, force: true }); });

  /** `<moduleNames>/db`, and only it, as test/generated/tsconfig.json maps 'zapatos/db', to the declarations emitted here. */
  const dbPaths = (config: Config) => ({ [`${config.moduleNames ?? 'zapatos'}/db`]: [join(declarationDir, 'db')] });

  it.each(variants)('%s compiles with its custom types', (name, variant) => {
    const { config } = ts.readConfigFile(join(generatedDir, 'tsconfig.json'), ts.sys.readFile);
    const { options } = ts.parseJsonConfigFileContent(config, ts.sys, generatedDir);
    const custom = join(snapshotPath, `${name}.custom.d.ts`);
    const rootNames = [join(snapshotPath, `${name}.d.ts`), ...(withoutCustomTypes.includes(name) ? [] : [custom])];
    const program = ts.createProgram(rootNames, { ...options, paths: dbPaths(variant) });
    const errors = ts.getPreEmitDiagnostics(program).map(d =>
      `${d.file ? relative(snapshotPath, d.file.fileName) : ''} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    expect(errors).toEqual([]);
  });

  /**
   * The type errors of `probe`, compiled against the schema and custom types that `config` generates, each placeholder
   * named in `edits` replaced by its text, as a user edits it, and `files` beside them, by name.
   */
  const probeErrors = async (config: Config, probe: string, extraOptions: ts.CompilerOptions = {}, edits: Record<string, string> = {},
    files: Record<string, string> = {}) => {
    const { ts: schema, customTypeSourceFiles } = await codegen(config);
    const dir = mkdtempSync(join(declarationDir, 'probe-'));
    writeFileSync(join(dir, 'schema.d.ts'), schema);
    writeFileSync(join(dir, 'custom.d.ts'), customFiles({ ...customTypeSourceFiles, ...edits }));
    writeFileSync(join(dir, 'probe.ts'), probe);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const { config: tsconfig } = ts.readConfigFile(join(generatedDir, 'tsconfig.json'), ts.sys.readFile);
    const { options } = ts.parseJsonConfigFileContent(tsconfig, ts.sys, generatedDir);
    const rootNames = ['schema.d.ts', 'custom.d.ts', 'probe.ts', ...Object.keys(files)].map(f => join(dir, f));
    const program = ts.createProgram(rootNames, { ...options, ...extraOptions, paths: dbPaths(config) });
    return ts.getPreEmitDiagnostics(program).map(d =>
      `${d.file ? relative(dir, d.file.fileName) : ''} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
  };

  it.each([false, true])('checks foreign labels by default, skipLibCheck %s', async skipLibCheck => {
    expect(await probeErrors(main, `
      import type * as s from 'zapatos/schema';
      export const ok: s.products.Insertable = { sku: 'x', price_cents: 1, status: 'draft' };
      // @ts-expect-error not a label of extra.status
      export const ko: s.products.Insertable = { sku: 'x', price_cents: 1, status: 'nope' };
      export const moods: s.extra.type_zoo.JSONSelectable['c_enum_array'] = ['happy', 'sad'];
      // @ts-expect-error not a label of public.mood
      export const meh: s.extra.type_zoo.JSONSelectable['c_enum_array'] = ['meh'];
    `, { skipLibCheck })).toEqual([]);
  });

  /** Two constraints UniqueIndex keeps, two unique indexes it leaves out, each line after a `refused` comment. */
  const constraintProbe = (refused: string) => `
      import * as db from 'zapatos/db';
      import type * as s from 'zapatos/schema';
      const row = { sku: 'x', price_cents: 1, status: 'draft' } as const;
      export const kept = [
        db.upsert('products', row, db.constraint('products_pkey')),
        db.upsert('products', row, db.constraint('products_sku_variant_key')),
      ];
      export const dropped = [
        ${refused} a plain unique index, which ON CONFLICT ON CONSTRAINT refuses (42704)
        db.upsert('products', row, db.constraint('products_status_sku_key')),
        ${refused} a partial unique index on an expression, refused too
        db.upsert('products', row, db.constraint('products_title_lower_key')),
      ];
      // a Record keyed by UniqueIndex, which listed every unique index through 7.x with uniqueIndexConstraintsOnly: false
      export const labels: Record<s.products.UniqueIndex, string> = {
        products_pkey: 'id', products_sku_variant_key: 'sku and variant',
        ${refused} no longer keys of the Record
        products_status_sku_key: 'status, sku and variant', products_title_lower_key: 'title',
      };`;

  it.each([false, true])('checks constraint calls and the migrated Record by default, skipLibCheck %s', async skipLibCheck => {
    const migrated = constraintProbe('// @ts-expect-error') + `
      export const arbiters: Record<s.products.UniqueIndex, string> = {
        products_pkey: 'id', products_sku_variant_key: 'sku and variant',
      };`;
    expect(await probeErrors(main, migrated, { skipLibCheck })).toEqual([]);
    // the control: the names refused above are the products table's own, as Constraint lists them
    expect(await probeErrors({ ...main, constraintNames: true }, `
      import type * as s from 'zapatos/schema';
      export const names: s.products.Constraint[] = ['products_status_sku_key', 'products_title_lower_key'];
    `, { skipLibCheck })).toEqual([]);
  });

  it.each([true, false])("checks each relation's constraint names, unprefixed %s", async unprefixed => {
    const names: Record<string, string[]> = {
      studios: ['studios_pkey'],
      films: [`Title "cut"'s Key`, 'a' + 'é'.repeat(31), 'films_pkey', 'films_rating', 'films_slug_idx', 'films_studio_fkey', 'films_ticket_key'],
      screenings: ['screenings_slot_excl'],
      bookings: ['bookings_pkey', 'bookings_studio_fkey', 'seats_positive'],
      bookings_first: ['bookings_first_pkey', 'bookings_studio_fkey', 'seats_positive'],
      releases: ['releases_code_key', 'releases_rating'],
      premieres: ['releases_rating'],
      drafts: [],
    };
    for (const [table, expected] of Object.entries(names)) {
      const { rows } = await t.client.query<{ name: string }>(`
        SELECT conname AS name FROM pg_constraint WHERE conrelid = $1::regclass AND contype IN ('p','u','f','c','x')
        UNION
        SELECT i.relname FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
        WHERE x.indrelid = $1::regclass AND x.indisunique`, [`cinema.${table}`]);
      expect(rows.map(row => row.name).sort(), table).toEqual(expected);
    }

    const config: Config = { ...constraintNames,
      moduleNames: unprefixed ? 'zapatos' : 'pgcast', unprefixedSchema: unprefixed ? 'cinema' : null };
    const ns = unprefixed ? 's' : 's.cinema';
    const probe = `
      import type * as s from '${config.moduleNames}/schema';
      type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
      ${Object.entries(names).map(([table, values]) =>
        `export const ${table}: Equal<${ns}.${table}.Constraint, ${values.map(v => JSON.stringify(v)).join(' | ') || 'never'}> = true;`
      ).join('\n')}
      export const slug: ${ns}.films.Constraint = 'films_slug_idx';
      export const format: Equal<${ns}.drafts.Selectable['format'], 'short' | 'feature'> = true;
      export const formats: Equal<${ns}.drafts.JSONSelectable['formats'], ('short' | 'feature')[]> = true;
      // @ts-expect-error the index was renamed
      export const stale: ${ns}.films.Constraint = 'films_old_idx';
      // @ts-expect-error the check belongs to the domain
      export const domain: ${ns}.films.Constraint = 'positive_minutes';
    `;
    expect(await probeErrors(config, probe, { skipLibCheck: false })).toEqual([]);
    const controls = probe.replace('films_old_idx', 'films_slug_idx').replace('positive_minutes', 'films_rating');
    expect(await probeErrors(config, controls, { skipLibCheck: true })).toEqual(Array(2).fill(
      "probe.ts TS2578 Unused '@ts-expect-error' directive."));
  });

  it('every.<enum> takes the declared order, and only it', async () => {
    expect(await probeErrors(main, `
      import type * as s from 'zapatos/schema';
      export const moods: s.every.mood = ['sad', 'ok', 'happy'];
      // @ts-expect-error the alphabetical order
      export const sorted: s.every.mood = ['happy', 'ok', 'sad'];
      export const statuses: s.extra.every.status = ['draft', 'published', 'archived'];
      // @ts-expect-error the alphabetical order
      export const sortedStatuses: s.extra.every.status = ['archived', 'draft', 'published'];
      export const mood: s.users.Insertable['mood'] = 'ok';
      // @ts-expect-error not a label of public.mood
      export const meh: s.users.Insertable['mood'] = 'meh';
    `)).toEqual([]);
  });

  // without the zapatos/schema that src/db's declarations import, every type below is `any`:
  // an error under skipLibCheck: false, and only the unused @ts-expect-error under skipLibCheck: true
  it.each([false, true])("moduleNames-pgcast: pgcast/db and pgcast/schema are typed, not `any` (skipLibCheck: %s)", async skipLibCheck => {
    expect(await probeErrors({ schemas: customTypesSchemas, moduleNames: 'pgcast' }, `
      import * as db from 'pgcast/db';
      import type * as s from 'pgcast/schema';
      import { expectTypeOf } from 'expect-type';
      declare const pool: db.Queryable;
      export const probe = async () => {
        const users = await db.select('users', { mood: 'ok' }, { columns: ['id', 'display_name'] }).run(pool);
        expectTypeOf(users).not.toBeAny();
        expectTypeOf(users).toEqualTypeOf<{ id: number; display_name: string }[]>();
        const user = await db.selectOne('users', { id: 1 }).run(pool);
        expectTypeOf(user).not.toBeAny();
        expectTypeOf(user).toEqualTypeOf<s.users.JSONSelectable | undefined>();
        const added = await db.insert('users', { email: 'ada@example.com', display_name: 'Ada' }).run(pool);
        expectTypeOf(added.display_name).toEqualTypeOf<string>();
        expectTypeOf<s.SelectableForTable<'users'>>().toEqualTypeOf<s.users.Selectable>();
        expectTypeOf<s.Table>().not.toBeAny();
        // @ts-expect-error not a table
        db.select('no_such_table', db.all);
        // @ts-expect-error not a column of users
        db.select('users', { no_such_column: 1 });
        // @ts-expect-error display_name is a text column
        db.insert('users', { email: 'ada@example.com', display_name: 1 });
        // @ts-expect-error not a label of mood
        db.select('users', { mood: 'meh' });
      };
    `, { skipLibCheck })).toEqual([]);
  });

  describe('a domain typed by context, compiled', () => {
    // extra.type_zoo.c_int8_domain, of the fixture's public.ticket_no, and domains over the other base types
    beforeAll(() => t.pool.query(`
      CREATE SCHEMA ctx_probe;
      CREATE DOMAIN ctx_probe.release_day AS date;
      CREATE DOMAIN ctx_probe.blob AS bytea;
      CREATE DOMAIN ctx_probe.cost AS money;
      CREATE TABLE ctx_probe.sales (id int PRIMARY KEY, day ctx_probe.release_day, data ctx_probe.blob, cost ctx_probe.cost);`));
    afterAll(() => t.pool.query('DROP SCHEMA ctx_probe CASCADE'));

    const config = { schemas: { extra: only('type_zoo'), ctx_probe: all } };
    const edited = (name: string, type: string) => ({
      [name]: `declare module 'zapatos/custom' {\n  import type * as db from 'zapatos/db';\n  export type ${name} = ${type};\n}\n`,
    });

    /**
     * Each context of a placeholder left as generated, one line after each marker: `byContext` before what only typing
     * by context lets through, `once` before what the placeholder's type alone did through 7.x, with
     * `domainsTypedByContext: false`; the last call is refused either way.
     */
    const generatedProbe = (byContext: string, once: string) => `
      import * as db from 'zapatos/db';
      import type * as s from 'zapatos/schema';
      declare const sel: s.extra.type_zoo.Selectable, json: s.extra.type_zoo.JSONSelectable;
      declare const sale: s.ctx_probe.sales.JSONSelectable;
      // Selectable: what pg returns, a string, either way
      export const fromPg: string | null = sel.c_int8_domain;
      export const reads = [
        ${byContext} JSONSelectable: the shortcuts give a number
        json.c_int8_domain satisfies number | null,
        ${once} the placeholder's string, which the shortcuts never give
        json.c_int8_domain satisfies string | null,
        ${byContext} a date as JSON's string
        sale.day satisfies db.DateString | null,
        ${once} a Date, which the shortcuts never give
        sale.day satisfies Date | null,
        ${byContext} a bytea as its hex string
        sale.data satisfies db.ByteArrayString | null,
      ];
      export const writes = [
        ${byContext} Whereable: a number, which Postgres takes
        db.select('extra.type_zoo', { c_int8_domain: 1 }),
        ${byContext} Insertable: a number
        db.insert('extra.type_zoo', { c_int8_domain: 1 }),
        ${byContext} Updatable: a bigint
        db.update('extra.type_zoo', { c_int8_domain: BigInt(1) }, { id: 1 }),
        ${byContext} a date as a string
        db.insert('ctx_probe.sales', { id: 1, day: '2030-03-01' }),
        ${byContext} a bytea as its hex string
        db.update('ctx_probe.sales', { data: '\\\\xdead' }, { id: 1 }),
        ${byContext} money as a number
        db.insert('ctx_probe.sales', { id: 1, cost: 5 }),
        // @ts-expect-error not a number, either way
        db.insert('extra.type_zoo', { c_int8_domain: 'abc' }),
        // @ts-expect-error not a date, either way
        db.select('ctx_probe.sales', { day: 5 }),
      ];`;

    it('types each context as its base type, while the placeholder holds what the generator wrote', async () => {
      expect(await probeErrors(config, generatedProbe('//', '// @ts-expect-error'))).toEqual([]);
    });

    it('compiles each line marked byContext, and refuses each marked once for the placeholder\'s string', async () => {
      const unused = "probe.ts TS2578 Unused '@ts-expect-error' directive.";
      expect(await probeErrors(config, generatedProbe('// @ts-expect-error', '// @ts-expect-error'))).toEqual(Array(9).fill(unused));
      expect(await probeErrors(config, generatedProbe('//', '//'))).toEqual([
        "probe.ts TS1360 Type 'number | null' does not satisfy the expected type 'string | null'.   " +
          "Type 'number' is not assignable to type 'string'.",
        "probe.ts TS1360 Type '`${number}-${number}-${number}` | null' does not satisfy the expected type 'Date | null'.   " +
          "Type '`${number}-${number}-${number}`' is not assignable to type 'Date'.",
      ]);
    });

    /** An edited placeholder: its type in all five; `refused` marks what it refuses. */
    const editedProbe = (refused: string) => `
      import * as db from 'zapatos/db';
      import type * as s from 'zapatos/schema';
      declare const json: s.extra.type_zoo.JSONSelectable;
      export const reads = [
        json.c_int8_domain satisfies number | db.Int8String | null,
        ${refused} the edited type, not the shortcuts' number alone
        json.c_int8_domain satisfies number | null,
      ];
      export const writes = [
        db.insert('extra.type_zoo', { c_int8_domain: 1 }),
        ${refused} not in the edited type
        db.insert('extra.type_zoo', { c_int8_domain: BigInt(1) }),
        ${refused} not a number
        db.insert('extra.type_zoo', { c_int8_domain: 'abc' }),
      ];`;
    const docsWorkaround = edited('PgTicket_no', 'number | db.Int8String');

    it('keeps an edited placeholder\'s type in all five', async () => {
      expect(await probeErrors(config, editedProbe('// @ts-expect-error'), {}, docsWorkaround)).toEqual([]);
    });

    it('the edited probe\'s refusals are unused with the placeholder left as generated, or edited to any', async () => {
      const unused = "probe.ts TS2578 Unused '@ts-expect-error' directive.";
      // as generated, typed by context: a number, a bigint; 'abc' is refused still
      expect(await probeErrors(config, editedProbe('// @ts-expect-error'))).toEqual(Array(2).fill(unused));
      // any stays any
      expect(await probeErrors(config, editedProbe('// @ts-expect-error'), {}, edited('PgTicket_no', 'any')))
        .toEqual(Array(3).fill(unused));
    });

    it.each([false, true])('keeps a brand, refusing unbranded values, skipLibCheck %s', async skipLibCheck => {
      const brand = edited('PgTicket_no', "db.Int8String & { readonly __brand: 'ticket_no' }");
      const probe = `
        import * as db from 'zapatos/db';
        // @ts-expect-error not branded
        export const plain = db.insert('extra.type_zoo', { c_int8_domain: '1' });
        // @ts-expect-error not branded
        export const number = db.insert('extra.type_zoo', { c_int8_domain: 1 });`;
      expect(await probeErrors(config, probe, { skipLibCheck }, brand)).toEqual([]);
      expect(await probeErrors(config, probe)).toEqual(Array(2).fill("probe.ts TS2578 Unused '@ts-expect-error' directive."));
    });
  });

  describe('a domain over a domain, or an array of a domain, typed by its root, compiled (#484)', () => {
    beforeAll(() => t.pool.query(`
      CREATE SCHEMA nest_probe;
      CREATE TYPE nest_probe.genre AS ENUM ('comedy', 'drama');
      CREATE DOMAIN nest_probe.genre_d AS nest_probe.genre;
      CREATE DOMAIN nest_probe.vip_genre AS nest_probe.genre_d;
      CREATE DOMAIN nest_probe.label AS text;
      CREATE DOMAIN nest_probe.vip_label AS nest_probe.label;
      CREATE DOMAIN nest_probe.ticket_no AS bigint;
      CREATE DOMAIN nest_probe.vip_ticket_no AS nest_probe.ticket_no;
      CREATE DOMAIN nest_probe.release_day AS date;
      CREATE DOMAIN nest_probe.vip_day AS nest_probe.release_day;
      CREATE TABLE nest_probe.films (id int PRIMARY KEY, genre nest_probe.vip_genre, label nest_probe.vip_label,
        no nest_probe.vip_ticket_no, day nest_probe.vip_day, genres nest_probe.genre_d[], nos nest_probe.ticket_no[]);`));
    afterAll(() => t.pool.query('DROP SCHEMA nest_probe CASCADE'));

    const config = { schemas: { nest_probe: all } };
    const unused = "probe.ts TS2578 Unused '@ts-expect-error' directive.";

    /** Each context of the placeholders left as generated, `any`: `refused` marks what only the root's type refuses. */
    const generatedProbe = (refused: string) => `
      import * as db from 'zapatos/db';
      import type * as s from 'zapatos/schema';
      declare const sel: s.nest_probe.films.Selectable, json: s.nest_probe.films.JSONSelectable, text: string;
      export const reads = [
        // pg parses a domain over a domain by the base type of the innermost domain
        sel.no satisfies db.Int8String | null,
        sel.day satisfies Date | null,
        sel.genre satisfies s.nest_probe.genre | null,
        // and returns an array of a domain as its text
        sel.genres satisfies string | null,
        json.no satisfies number | null,
        json.day satisfies db.DateString | null,
        json.genres satisfies s.nest_probe.genre[] | null,
        ${refused} pg's string, not the number the shortcuts give
        sel.no satisfies number | null,
        ${refused} the text pg returns, not an array
        sel.genres satisfies s.nest_probe.genre[] | null,
        ${refused} the shortcuts' number, not pg's string
        json.no satisfies db.Int8String | null,
      ];
      export const writes = [
        db.insert('nest_probe.films', {
          id: 1, no: 1, day: '2030-03-01', label: 'x', genre: 'comedy', genres: ['comedy'], nos: [1, BigInt(2)] }),
        db.select('nest_probe.films', { day: new Date(), label: text }),
        db.update('nest_probe.films', { no: BigInt(1) }, { id: 1 }),
        ${refused} not a label of genre, which Postgres refuses (22P02)
        db.insert('nest_probe.films', { id: 1, genre: 'horror' }),
        ${refused} any string, not a label
        db.insert('nest_probe.films', { id: 1, genre: text }),
        ${refused} not an array
        db.insert('nest_probe.films', { id: 1, nos: 'abc' }),
        ${refused} not a number
        db.update('nest_probe.films', { no: 'abc' }, { id: 1 }),
        ${refused} not a date
        db.select('nest_probe.films', { day: 5 }),
      ];`;

    it('types each context by the base type of the innermost domain', async () => {
      expect(await probeErrors(config, generatedProbe('// @ts-expect-error'))).toEqual([]);
    });

    // through 7.x, domainsTypedByContext: false left all five `any`, and every line compiled: each error is the root's
    it('refuses each line marked refused for its type, not for a typo', async () => {
      const gave = "probe.ts TS2769 No overload matches this call.   Overload 1 of 3, '(table: \"nest_probe.films\", values: " +
        "Insertable & NotIterable, options?: ReturningOptionsForTable<\"nest_probe.films\", ColumnsOption<\"nest_probe.films\">, " +
        "ExtrasOption<...>> | undefined): SQLFragment<...>', gave the following error.     Type ";
      expect(await probeErrors(config, generatedProbe('//'))).toEqual([
        "probe.ts TS1360 Type '`${number}` | null' does not satisfy the expected type 'number | null'.   " +
          "Type '`${number}`' is not assignable to type 'number'.",
        "probe.ts TS1360 Type 'string | null' does not satisfy the expected type 'genre[] | null'.   " +
          "Type 'string' is not assignable to type 'genre[]'.",
        "probe.ts TS1360 Type 'number | null' does not satisfy the expected type '`${number}` | null'.   " +
          "Type 'number' is not assignable to type '`${number}`'.",
        // each message names the alias the generator writes (note 017)
        expect.stringContaining(`${gave}'"horror"' is not assignable to type 'InsertableValue<genre, unique symbol | null>'.`),
        expect.stringContaining(`${gave}'string' is not assignable to type 'InsertableValue<genre, unique symbol | null>'.`),
        expect.stringContaining(`${gave}'string' is not assignable to type 'InsertableValue<(number | bigint | \`\${number}\`)[], unique symbol | null>'.`),
        "probe.ts TS2322 Type '\"abc\"' is not assignable to type 'UpdatableValue<number | bigint | `${number}`, unique symbol | null>'.",
        "probe.ts TS2322 Type 'number' is not assignable to type 'WhereableValue<Date | `${number}-${number}-${number}`> | undefined'.",
      ]);
    });

    /** Edited placeholders: their type in all five; `refused` marks what they refuse. */
    const editedProbe = (refused: string) => `
      import * as db from 'zapatos/db';
      import type * as s from 'zapatos/schema';
      declare const sel: s.nest_probe.films.Selectable, json: s.nest_probe.films.JSONSelectable;
      export const reads = [
        json.no satisfies number | db.Int8String | null,
        sel.genres satisfies s.nest_probe.genre[] | null,
        ${refused} the edited type, not the shortcuts' number alone
        json.no satisfies number | null,
      ];
      export const writes = [
        db.insert('nest_probe.films', { id: 1, no: 1, genres: ['comedy'] }),
        ${refused} not in the edited type
        db.insert('nest_probe.films', { id: 1, no: BigInt(1) }),
        ${refused} not a label
        db.insert('nest_probe.films', { id: 1, genres: ['horror'] }),
      ];`;
    const placeholder = (name: string, type: string) => `declare module 'zapatos/custom' {\n  import type * as db from ` +
      `'zapatos/db';\n  import type { nest_probe } from 'zapatos/schema';\n  export type ${name} = ${type};\n}\n`;
    const edits = {
      PgVip_ticket_no: placeholder('PgVip_ticket_no', 'number | db.Int8String'),
      Pg_genre_d: placeholder('Pg_genre_d', 'nest_probe.genre[]'),
    };

    it('keeps an edited placeholder\'s type in all five', async () => {
      expect(await probeErrors(config, editedProbe('// @ts-expect-error'), {}, edits)).toEqual([]);
    });

    it('the edited probe\'s refusals are unused with the placeholders left as generated', async () => {
      // typed by the innermost domain: a number, a bigint, pg's text for the array; 'horror' is refused still
      expect(await probeErrors(config, editedProbe('// @ts-expect-error'))).toEqual([
        "probe.ts TS1360 Type 'string | null' does not satisfy the expected type 'genre[] | null'.   " +
          "Type 'string' is not assignable to type 'genre[]'.",
        ...Array(2).fill(unused),
      ]);
    });
  });

  describe('enumArraysTypedAsText, compiled', () => {
    beforeAll(() => t.pool.query(`
      CREATE SCHEMA arr_probe;
      CREATE TYPE arr_probe.mood AS ENUM ('sad', 'ok', 'happy');
      CREATE DOMAIN arr_probe.moods AS arr_probe.mood[];
      CREATE DOMAIN arr_probe.nested_moods AS arr_probe.moods;
      CREATE TABLE arr_probe.films (id int PRIMARY KEY, moods arr_probe.mood[], dmoods arr_probe.moods, nested arr_probe.nested_moods);`));
    afterAll(() => t.pool.query('DROP SCHEMA arr_probe CASCADE'));

    const config = { schemas: { arr_probe: all } };
    const off = { ...config, enumArraysTypedAsText: false };
    const unused = "probe.ts TS2578 Unused '@ts-expect-error' directive.";

    /** Each context with the placeholder left as generated: `refused` marks what only the option refuses. */
    const probe = (refused: string) => `
      import * as db from 'zapatos/db';
      import type * as s from 'zapatos/schema';
      declare const sel: s.arr_probe.films.Selectable, json: s.arr_probe.films.JSONSelectable;
      export const reads = [
        json.moods satisfies s.arr_probe.mood[] | null,
        json.dmoods satisfies s.arr_probe.mood[] | null,
        json.nested satisfies s.arr_probe.mood[] | null,
        ${refused} the text pg returns, not an array
        sel.moods satisfies s.arr_probe.mood[] | null,
        ${refused} the text pg returns, through a domain
        sel.dmoods satisfies s.arr_probe.mood[] | null,
        ${refused} the same raw text through a nested domain
        sel.nested satisfies s.arr_probe.mood[] | null,
      ];
      export const writes = [
        db.insert('arr_probe.films', { id: 1, moods: ['happy'], dmoods: json.dmoods }),
        db.select('arr_probe.films', { moods: ['ok'] }),
        // @ts-expect-error not a label of mood, which Postgres refuses (22P02)
        db.insert('arr_probe.films', { id: 1, moods: ['angry'] }),
        ${refused} pg's text written back: the writes take an array
        db.insert('arr_probe.films', { id: 1, moods: sel.moods }),
      ];`;
    const asText = `
      import type * as s from 'zapatos/schema';
      declare const sel: s.arr_probe.films.Selectable;
      export const text: string | null = sel.moods;
      export const domainText: string | null = sel.dmoods;
      export const nestedText: string | null = sel.nested;`;

    it('types the text pg returns in Selectable, and only there', async () => {
      expect(await probeErrors(config, probe('// @ts-expect-error'))).toEqual([]);
      expect(await probeErrors(config, asText)).toEqual([]);
    });

    it('with false: an array, as in Zapatos 6.6.1, so that each refusal is the option\'s', async () => {
      expect(await probeErrors(off, probe('//'))).toEqual([]);
      expect(await probeErrors(off, probe('// @ts-expect-error'))).toEqual(Array(4).fill(unused));
      expect((await probeErrors(off, asText)).map(e => e.slice(0, 15))).toEqual(Array(3).fill('probe.ts TS2322'));
    });

    it('keeps an edited placeholder\'s type in Selectable', async () => {
      const edits = { PgMoods: "declare module 'zapatos/custom' {\n  export type PgMoods = string[];\n}\n" };
      const edited = `
        import type * as s from 'zapatos/schema';
        declare const sel: s.arr_probe.films.Selectable;
        export const moods = sel.dmoods satisfies string[] | null;`;
      expect(await probeErrors(config, edited, {}, edits)).toEqual([]);
    });
  });

  it('labels, index and column names take their quote and backslash', async () => {
    // tone_types is never generated: its enum is written out label by label
    await t.pool.query(String.raw`
      CREATE SCHEMA quoting_probe;
      CREATE SCHEMA tone_types;
      CREATE TYPE quoting_probe.marks AS ENUM ('back\slash', 'trail\', 'it''s');
      CREATE TYPE tone_types.tone AS ENUM ('back\slash', 'trail\', 'it''s');
      CREATE TABLE quoting_probe.takes ("back\slash" int, "say ""cut""" int, m quoting_probe.marks, tone tone_types.tone);
      ALTER TABLE quoting_probe.takes ADD CONSTRAINT "idx\back" UNIQUE ("back\slash");`);
    try {
      const probe = String.raw`
        import type * as s from 'zapatos/schema';
        export const mark: s.quoting_probe.takes.Selectable['m'] = 'back\\slash';
        export const trail: s.quoting_probe.takes.Selectable['m'] = 'trail\\';
        export const quoted: s.quoting_probe.takes.Selectable['m'] = "it's";
        // @ts-expect-error the backslash is part of the label
        export const lost: s.quoting_probe.takes.Selectable['m'] = 'backslash';
        export const column: s.quoting_probe.takes.Selectable['back\\slash'] = 1;
        export const said: s.quoting_probe.takes.Selectable['say "cut"'] = 1;
        // @ts-expect-error the backslash is part of the name
        export const lostColumn: s.quoting_probe.takes.Selectable['backslash'] = 1;
        export const index: s.quoting_probe.takes.UniqueIndex = 'idx\\back';
        // @ts-expect-error the backslash is part of the name
        export const lostIndex: s.quoting_probe.takes.UniqueIndex = 'idxback';
      `;
      const acrossSchemas = String.raw`
        export const tone: s.quoting_probe.takes.Insertable['tone'] = 'back\\slash';
        export const toneTrail: s.quoting_probe.takes.Insertable['tone'] = 'trail\\';
        export const toneQuoted: s.quoting_probe.takes.Insertable['tone'] = "it's";
        // @ts-expect-error the backslash is part of the label
        export const toneLost: s.quoting_probe.takes.Insertable['tone'] = 'backslash';
      `;
      const config = { schemas: { quoting_probe: all } };
      expect(await probeErrors(config, probe + acrossSchemas)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA quoting_probe, tone_types CASCADE');
    }
  });

  it('awkward names compile, typed under their legal identifiers and keyed by their real names', async () => {
    await t.pool.query(String.raw`
      CREATE SCHEMA "probe-names";
      CREATE TYPE "probe-names"."as" AS ENUM ('a', 'b');
      CREATE TABLE "probe-names".keyof (s "probe-names"."as");
      CREATE TABLE "probe-names"."it's\here" ("back\slash" int, "say ""cut""" int);
      ALTER TABLE "probe-names"."it's\here" ADD CONSTRAINT "idx\back" UNIQUE ("back\slash");`);
    try {
      expect(await probeErrors({ schemas: { 'probe-names': all } }, String.raw`
        import type * as s from 'zapatos/schema';
        export const str: s.probe_names.keyof_.Selectable['s'] = 'a';
        // @ts-expect-error not a label of "probe-names"."as"
        export const text: s.probe_names.keyof_.Selectable['s'] = 'some text';
        export const row: s.SelectableForTable<'probe-names.it\'s\\here'> = { 'back\\slash': 1, 'say "cut"': null };
        export const table: s.probe_names.it_s_here.Table = 'probe-names.it\'s\\here';
        export const index: s.probe_names.it_s_here.UniqueIndex = 'idx\\back';
        export const schema: s.Schema = 'probe-names';
      `)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA "probe-names" CASCADE');
    }
  });

  // 6.6.1's output, kept, with a note: TS2457 is a type-check error, which skipLibCheck hides, and the column is then
  // TypeScript's own type. Only a name whose output does not parse takes a legal identifier: `void_`, `null_` (#1040)
  describe("an enum named after one of TypeScript's own types", () => {
    const names = ['any', 'bigint', 'boolean', 'never', 'number', 'object', 'string', 'symbol', 'undefined', 'unknown'];
    beforeAll(() => t.pool.query(`
      CREATE SCHEMA builtin_names;
      ${names.map(name => `CREATE TYPE builtin_names."${name}" AS ENUM ('a');`).join('\n')}
      CREATE TABLE builtin_names.takes (s builtin_names."string", n builtin_names."number");`));
    afterAll(() => t.pool.query('DROP SCHEMA builtin_names CASCADE'));

    it.each([false, true])("keeps 6.6.1's output (skipLibCheck: %s)", async skipLibCheck => {
      const errors = await probeErrors({ schemas: { builtin_names: all } }, `
        import type * as s from 'zapatos/schema';
        export const text: s.builtin_names.takes.Selectable['s'] = 'some text';
        export const count: s.builtin_names.takes.Selectable['n'] = 1;
      `, { skipLibCheck });
      expect([...new Set(errors)].sort()).toEqual(skipLibCheck ? [] :
        names.map(name => `schema.d.ts TS2457 Type alias name cannot be '${name}'.`));
    });

    it.each([
      ['in its namespace', {}],
      ['at the top level', { unprefixedSchema: 'builtin_names' }],
    ])('notes each one %s', async (_, scope) => {
      expect(await warningsOf({ schemas: { builtin_names: all }, ...scope })).toEqual(names.map(name =>
        `Note: enum "builtin_names"."${name}" is named ${name} in TypeScript, the name of one of its own types, which a ` +
        `type alias cannot take: the declarations fail to compile (TS2457), and under skipLibCheck its columns are ` +
        `TypeScript's ${name}. To type them by its labels, rename the enum in the database (ALTER TYPE ` +
        `"builtin_names"."${name}" RENAME TO ...).`));
    });
  });

  // 6.6.1's keyof[] and readonly[] parse, as keyof [] and readonly [], which take none of the labels;
  // unique[] fails to compile without skipLibCheck (TS1005), and is `any` with it
  it('an array of an enum named after a type operator is typed by its labels', async () => {
    await t.pool.query(`
      CREATE SCHEMA array_ops;
      CREATE TYPE array_ops."keyof" AS ENUM ('a');
      CREATE TYPE array_ops."readonly" AS ENUM ('a');
      CREATE TYPE array_ops."unique" AS ENUM ('a');
      CREATE TABLE array_ops.takes (k array_ops."keyof"[], r array_ops."readonly"[], u array_ops."unique"[]);`);
    try {
      const { ts: schema } = await codegen({ schemas: { array_ops: all } });
      expect.soft(schema).toContain('k: keyof_[] | null;');
      expect.soft(schema).toContain('r: readonly_[] | null;');
      expect.soft(schema).toContain('u: unique_[] | null;');
      for (const skipLibCheck of [false, true]) expect.soft(await probeErrors({ schemas: { array_ops: all } }, `
        import type * as s from 'zapatos/schema';
        export const k: s.array_ops.takes.JSONSelectable['k'] = ['a'];
        export const r: s.array_ops.takes.JSONSelectable['r'] = ['a'];
        export const u: s.array_ops.takes.JSONSelectable['u'] = ['a'];
        // @ts-expect-error an array's key, not a label
        export const key: s.array_ops.takes.JSONSelectable['k'] = 'length';
        // @ts-expect-error not an array of labels
        export const text: s.array_ops.takes.JSONSelectable['u'] = 'some text';
      `, { skipLibCheck })).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA array_ops CASCADE');
    }
  });

  // 6.6.1 imported zapatos/db for db.JSONValue alone: the other placeholders below failed with TS2503 or
  // TS2304, and under skipLibCheck typed their column `any`
  describe('a placeholder imports the db type or the enum it names', () => {
    beforeAll(() => t.pool.query(`
      CREATE SCHEMA placeholder_imports;
      CREATE TYPE placeholder_imports.genre AS ENUM ('comedy', 'drama');
      CREATE DOMAIN placeholder_imports.ticket_no AS bigint;
      CREATE DOMAIN placeholder_imports.takings AS numeric;
      CREATE DOMAIN placeholder_imports.show_time AS time;
      CREATE DOMAIN placeholder_imports.run_dates AS daterange;
      CREATE DOMAIN placeholder_imports.notes_list AS jsonb[];
      CREATE DOMAIN placeholder_imports.genre_d AS placeholder_imports.genre;
      CREATE DOMAIN placeholder_imports.genres_d AS placeholder_imports.genre[];
      CREATE DOMAIN placeholder_imports.title AS text;
      CREATE DOMAIN placeholder_imports.notes AS jsonb;
      CREATE TABLE placeholder_imports.sales (
        ticket_no placeholder_imports.ticket_no, takings placeholder_imports.takings,
        show_time placeholder_imports.show_time, run_dates placeholder_imports.run_dates,
        notes_list placeholder_imports.notes_list, genre placeholder_imports.genre_d,
        genres placeholder_imports.genres_d, title placeholder_imports.title, notes placeholder_imports.notes);
      -- enums that may name a global type: their placeholders compile, and keep 6.6.1's text
      CREATE SCHEMA placeholder_globals;
      CREATE TYPE placeholder_globals."Date" AS ENUM ('d');
      CREATE TYPE placeholder_globals."string" AS ENUM ('s');
      CREATE DOMAIN placeholder_globals.date_d AS placeholder_globals."Date";
      CREATE DOMAIN placeholder_globals.string_d AS placeholder_globals."string";
      CREATE TABLE placeholder_globals.takes (d placeholder_globals.date_d, s placeholder_globals.string_d);
    `));
    afterAll(() => t.pool.query('DROP SCHEMA placeholder_imports, placeholder_globals CASCADE'));

    const sales = { schemas: { placeholder_imports: all } };
    const placeholder = (module: string, imports: string[], type: string) => `/*
** Please edit this file as needed **
It's been generated by Zapatos as a custom type definition placeholder, and won't be overwritten
*/

declare module '${module}/custom' {
${imports.map(line => `  ${line}\n`).join('')}  export type ${type};  // replace with your custom type or interface as desired
}
`;

    /**
     * The text and the import of the placeholders `names`, the relations of `schemas` read in each order in turn;
     * `shareHolders` false shares customTypes, customTypeOrigins and customTypeImports only, as a 6.6.1 caller did.
     */
    const placeholdersInEveryOrder = async (schemas: string[], config: Config, names: string[], shareHolders = true) => {
      const
        q = (query: pg.QueryConfig) => t.pool.query(query),
        relations = (await Promise.all(schemas.map(async schema =>
          (await relationsInSchema(schema, q)).map(rel => ({ rel, schema, enums: enumDataForSchema(schema, q) })))))
          .flat(),
        orders = (list: typeof relations): (typeof relations)[] => list.length <= 1 ? [list] :
          list.flatMap((first, i) => orders(list.filter((_, j) => j !== i)).map(rest => [first, ...rest])),
        complete = finaliseConfig({ ...quiet, ...config }),
        read: Record<string, Record<string, { type: string; imports: string | null }>> = {};
      for (const order of orders(relations)) {
        // shared across the relations, as tsForConfig shares them
        const customTypes = Object.create(null), origins = Object.create(null), customTypeImports = Object.create(null),
          holders = shareHolders ? Object.create(null) : undefined;
        for (const { rel, schema, enums } of order) await definitionForRelationInSchema(
          rel, schema, await enums, customTypes, complete, q, origins, undefined, undefined, customTypeImports,
          undefined, undefined, undefined, undefined, undefined, undefined, holders);
        read[order.map(r => `${r.schema}.${r.rel.name}`).join(', ')] = Object.fromEntries(names.map(name =>
          [name, { type: customTypes[name], imports: customTypeImports[name] || null }]));
      }
      return read;
    };

    /** The same read for every order, and there are `count` of them. */
    const expectInEveryOrder = (read: Awaited<ReturnType<typeof placeholdersInEveryOrder>>, count: number,
      expected: Record<string, { type: string; imports: string | null }>) => {
      expect(Object.keys(read)).toHaveLength(count);
      expect(read).toEqual(Object.fromEntries(Object.keys(read).map(order => [order, expected])));
    };

    it.each([
      ['in a schema of its own', sales, 'zapatos', 'placeholder_imports', 'placeholder_imports.genre'],
      ['in unprefixedSchema', { ...sales, unprefixedSchema: 'placeholder_imports' }, 'zapatos', 'genre', 'genre'],
      ["with moduleNames: 'pgcast'", { ...sales, moduleNames: 'pgcast' as const }, 'pgcast', 'placeholder_imports', 'placeholder_imports.genre'],
    ])('%s', async (_, config: Config, names, imported, genre) => {
      const
        { customTypeSourceFiles: files } = await codegen(config),
        db = `import type * as db from '${names}/db';`,
        schema = `import type { ${imported} } from '${names}/schema';`;
      expect.soft(files.PgTicket_no).toBe(placeholder(names, [db], 'PgTicket_no = db.Int8String'));
      expect.soft(files.PgTakings).toBe(placeholder(names, [db], 'PgTakings = db.NumericString'));
      expect.soft(files.PgShow_time).toBe(placeholder(names, [db], 'PgShow_time = db.TimeString'));
      expect.soft(files.PgRun_dates).toBe(placeholder(names, [db], 'PgRun_dates = db.DateRangeString'));
      expect.soft(files.PgNotes_list).toBe(placeholder(names, [db], 'PgNotes_list = db.JSONValue[]'));
      expect.soft(files.PgGenre_d).toBe(placeholder(names, [schema], `PgGenre_d = ${genre}`));
      expect.soft(files.PgGenres_d).toBe(placeholder(names, [schema], `PgGenres_d = ${genre}[]`));
      // as before
      expect.soft(files.PgTitle).toBe(placeholder(names, [], 'PgTitle = string'));
      expect.soft(files.PgNotes).toBe(placeholder(names, [db], 'PgNotes = db.JSONValue'));

      const table = config.unprefixedSchema === 'placeholder_imports' ? 's.sales' : 's.placeholder_imports.sales';
      expect(await probeErrors(config, `
        import type * as s from '${names}/schema';
        type Sale = ${table}.Selectable;
        export const ticket: Sale['ticket_no'] = '1';
        // @ts-expect-error a number is not a db.Int8String
        export const ticketNumber: Sale['ticket_no'] = 1;
        export const takings: Sale['takings'] = '1.50';
        export const showTime: Sale['show_time'] = '20:30:00';
        export const runDates: Sale['run_dates'] = '[2026-01-01,2026-02-01)';
        export const notesList: Sale['notes_list'] = [{ cut: 'final' }];
        export const genre: Sale['genre'] = 'drama';
        // @ts-expect-error not a label of genre
        export const western: Sale['genre'] = 'western';
        export const genres: ${table}.JSONSelectable['genres'] = ['comedy'];
        // @ts-expect-error not an array of labels
        export const genreList: ${table}.JSONSelectable['genres'] = ['western'];
      `)).toEqual([]);
    });

    it("leaves an enum whose name may be a global type as 6.6.1 wrote it, prefixed or not", async () => {
      for (const unprefixedSchema of ['public', 'placeholder_globals']) {
        const { customTypeSourceFiles: files } = await codegen({ schemas: { placeholder_globals: all }, unprefixedSchema });
        expect.soft(files.PgDate_d).toBe(placeholder('zapatos', [], 'PgDate_d = Date'));
        expect.soft(files.PgString_d).toBe(placeholder('zapatos', [], 'PgString_d = string'));
      }
    });

    it('still imports an enum that only its own schema uses', async () => {
      const { customTypeSourceFiles: files } = await codegen(sales);
      const schema = `import type { placeholder_imports } from 'zapatos/schema';`;
      expect.soft(files.PgGenre_d).toBe(placeholder('zapatos', [schema], 'PgGenre_d = placeholder_imports.genre'));
      expect.soft(files.PgGenres_d).toBe(placeholder('zapatos', [schema], 'PgGenres_d = placeholder_imports.genre[]'));
    });

    // the generator never rewrites a placeholder: one Zapatos 6.6.1 wrote over a db type stays without its import (#1009)
    describe('as Zapatos 6.6.1 wrote it, on disk', () => {
      let outDir: string;
      beforeEach(() => { outDir = mkdtempSync(join(projects, 'pgcast-unimported-')); });
      afterEach(() => rmSync(outDir, { recursive: true, force: true }));
      // typed as an object from 7.x, which imports db for it
      beforeAll(() => t.pool.query(`
        CREATE DOMAIN placeholder_imports.pause AS interval;
        ALTER TABLE placeholder_imports.sales ADD COLUMN pause placeholder_imports.pause;`));
      afterAll(() => t.pool.query('ALTER TABLE placeholder_imports.sales DROP COLUMN pause; DROP DOMAIN placeholder_imports.pause'));

      // by name: 6.6.1 imported db for db.JSONValue alone, so PgNotes compiles
      const unimported = [['PgNotes_list', 'db.JSONValue[]', 'any[]'], ['PgRun_dates', 'db.DateRangeString', 'any'],
        ['PgShow_time', 'db.TimeString', 'any'], ['PgTakings', 'db.NumericString', 'any'],
        ['PgTicket_no', 'db.Int8String', 'any']] as const;
      // in unprefixedSchema 6.6.1 named the enum bare too, with no import of zapatos/schema
      const unprefixed = { unprefixedSchema: 'placeholder_imports' };
      const unimportedEnums = [['PgGenre_d', 'genre', 'any'], ['PgGenres_d', 'genre[]', 'any[]']] as const;
      const note = (name: string, type: string, any: string) => {
        const [module, code, line] = type.startsWith('db.') ? ['db', 'TS2503', `import type * as db from 'zapatos/db';`] :
          ['schema', 'TS2304, or TS2552 where a type of a close name is in scope',
            `import type { ${type.replace(/\[\]$/, '')} } from 'zapatos/schema';`];
        return `Note: the placeholder ${join(outDir, 'zapatos/custom', name)}.d.ts, written before, names ${type} with no ` +
          `import of zapatos/${module}: it fails to compile (${code}), and under skipLibCheck its columns are ${any}. ` +
          `Add ${line} inside its declare module, or delete it: the next run writes it with that import.`;
      };
      const run = async (config: Config = {}, gen: (config: Config) => Promise<unknown> = generate) => {
        const warnings: string[] = [];
        await gen({ ...sales, ...quiet, warningListener: s => warnings.push(s), db: db(), outDir, ...config });
        return warnings.filter(w => w.includes('with no import of'));
      };
      const path = (names: string, name: string) => join(outDir, names, 'custom', name + '.d.ts');
      const old = (names: string, name: string, type: string) => placeholder(names, [], `${name} = ${type}`);

      it('is kept, and named by a note, once per run, by name', async () => {
        await run();
        for (const [name, type] of unimported) writeFileSync(path('zapatos', name), old('zapatos', name, type));
        const warnings = await run();
        expect(warnings).toEqual(unimported.map(([name, type, any]) => note(name, type, any)));
        for (const [name, type] of unimported) expect.soft(readFileSync(path('zapatos', name), 'utf8')).toBe(old('zapatos', name, type));
        // check() gives the notes too, and counts a placeholder only when missing
        expect(await run({}, checkFiles)).toEqual(warnings);
      });

      it('is named by a note over an enum in unprefixedSchema, by name with the others', async () => {
        await run(unprefixed);
        const both = [...unimportedEnums, ...unimported];
        for (const [name, type] of both) writeFileSync(path('zapatos', name), old('zapatos', name, type));
        expect(await run(unprefixed)).toEqual(both.map(([name, type, any]) => note(name, type, any)));
      });

      // no release wrote these with no import: one on disk is the user's. In another schema 6.6.1 named the enum bare
      // too, which no import makes compile there: the docs give its fix
      it('is not noted over jsonb, an interval, or an enum of another schema', async () => {
        await run();
        writeFileSync(path('zapatos', 'PgNotes'), old('zapatos', 'PgNotes', 'db.JSONValue'));
        writeFileSync(path('zapatos', 'PgPause'), old('zapatos', 'PgPause', 'db.PostgresInterval'));
        writeFileSync(path('zapatos', 'PgGenre_d'), old('zapatos', 'PgGenre_d', 'genre'));
        writeFileSync(path('zapatos', 'PgGenres_d'), old('zapatos', 'PgGenres_d', 'placeholder_imports.genre[]'));
        expect(await run()).toEqual([]);
      });

      // a CRLF checkout and a formatter's spacing leave it untouched; an added import or another type is an edit
      it('is noted whitespace aside, and not once edited, nor as generated', async () => {
        await run();
        writeFileSync(path('zapatos', 'PgTicket_no'), old('zapatos', 'PgTicket_no', 'db.Int8String').replace(/\n/g, '\r\n'));
        writeFileSync(path('zapatos', 'PgTakings'), old('zapatos', 'PgTakings', 'db.NumericString').replace(/^ {2}/gm, '    '));
        writeFileSync(path('zapatos', 'PgShow_time'), old('zapatos', 'PgShow_time', 'number'));
        writeFileSync(path('zapatos', 'PgRun_dates'),
          placeholder('zapatos', [`import type * as db from 'zapatos/db';`], 'PgRun_dates = db.DateRangeString | null'));
        expect(await run()).toEqual([note('PgTakings', 'db.NumericString', 'any'), note('PgTicket_no', 'db.Int8String', 'any')]);
      });

      // no release wrote a pgcast/custom placeholder without its import: one there is the user's
      it("is not noted under moduleNames 'pgcast'", async () => {
        await run({ moduleNames: 'pgcast' });
        for (const [name, type] of unimported) writeFileSync(path('pgcast', name), old('pgcast', name, type));
        expect(await run({ moduleNames: 'pgcast' })).toEqual([]);
      });

      // as the note says; the fresh one compiles with no lib check skipped
      it.each([false, true])('fails to compile, and types its column any, where the fresh one compiles, skipLibCheck %s',
        async skipLibCheck => {
          const probe = (refused: string) => `
            import * as db from 'zapatos/db';
            ${refused} not a number
            db.insert('placeholder_imports.sales', { ticket_no: 'abc' });
            ${refused} not a JSON value
            db.insert('placeholder_imports.sales', { notes_list: [BigInt(1)] });`;
          expect(await probeErrors(sales, probe('// @ts-expect-error'), { skipLibCheck })).toEqual([]);
          const edits = Object.fromEntries(unimported.map(([name, type]) => [name, old('zapatos', name, type)]));
          const errors = await probeErrors(sales, probe('//'), { skipLibCheck }, edits);
          expect(errors.filter(e => !e.startsWith('custom.d.ts'))).toEqual([]);
          expect(errors.filter(e => e.startsWith('custom.d.ts'))).toEqual(skipLibCheck ? [] :
            Array(unimported.length).fill("custom.d.ts TS2503 Cannot find namespace 'db'."));
        });

      it.each([false, true])('over an enum, fails to compile, and types its column any, skipLibCheck %s', async skipLibCheck => {
        const config = { ...sales, ...unprefixed };
        const probe = (refused: string) => `
          import type * as s from 'zapatos/schema';
          ${refused} not a label of genre
          export const western: s.sales.Selectable['genre'] = 'western';
          ${refused} not an array of labels
          export const westerns: s.sales.JSONSelectable['genres'] = ['western'];`;
        expect(await probeErrors(config, probe('// @ts-expect-error'), { skipLibCheck })).toEqual([]);
        const edits = Object.fromEntries(unimportedEnums.map(([name, type]) => [name, old('zapatos', name, type)]));
        const errors = await probeErrors(config, probe('//'), { skipLibCheck }, edits);
        expect(errors.filter(e => !e.startsWith('custom.d.ts'))).toEqual([]);
        expect(errors.filter(e => e.startsWith('custom.d.ts'))).toEqual(skipLibCheck ? [] :
          Array(unimportedEnums.length).fill("custom.d.ts TS2304 Cannot find name 'genre'."));
      });

      /**
       * The notes on placeholders written before, each placeholder on disk as 6.6.1 wrote it: with no import, or string
       * for those of `strings`, or the text `written` gives.
       */
      const notesOnDisk = async (config: Config, strings: string[] = [], written: Record<string, string> = {}) => {
        const warnings: string[] = [], names = config.moduleNames ?? 'zapatos', folder = join(outDir, names, 'custom');
        const gen = () => generate({ ...config, ...quiet, warningListener: s => warnings.push(s), db: db(), outDir });
        await gen();
        for (const file of readdirSync(folder).filter(file => file !== 'index.d.ts')) {
          const name = file.slice(0, -'.d.ts'.length);
          writeFileSync(join(folder, file), written[name] ?? (strings.includes(name) ? stringPlaceholder(name) :
            readFileSync(join(folder, file), 'utf8').replace(/^ {2}import type .*\n/gm, '')));
        }
        warnings.length = 0;
        await gen();
        return warnings.filter(w => w.includes('written before'));
      };
      const unionNote = (domain: string, placeholder: string) => `Note: ${domain} is typed by the values of its CHECK as ` +
        `${domain} in zapatos/schema, but its placeholder ${join(outDir, 'zapatos/custom', placeholder)}.d.ts, written ` +
        `before, still types its columns. To type them by the database, delete it: the next run writes it naming the union.`;
      const unions = ['PgBook_format', 'PgCover', 'PgEdition', 'PgQuirk', 'PgShelf'];
      const unionNotes = () => [unionNote('unions.book_format', 'PgBook_format'), unionNote('unions.cover', 'PgCover'),
        unionNote('unions.edition', 'PgEdition'), unionNote('unions.quirk', 'PgQuirk'), unionNote('unions.shelf', 'PgShelf')];

      // each variant's placeholders as 6.6.1 wrote them: the notes that fire, in their order; public.ticket_no is the
      // fixture's one domain over a db type, and no variant reads an enum's placeholder in unprefixedSchema
      const onDiskByVariant = (): Record<string, string[]> => ({
        'customTypesTransform-PgMy_type': [note('PgTicket_no', 'db.Int8String', 'any')],
        'customTypesTransform-my_type': [note('ticket_no', 'db.Int8String', 'any')],
        'customTypesTransform-PgMyType': [note('PgTicketNo', 'db.Int8String', 'any')],
        'customTypesTransform-function': [note('Custom_ticket_no', 'db.Int8String', 'any')],
        'enumArraysTypedAsText-false': [note('PgTicket_no', 'db.Int8String', 'any')],
        'intervalsTypedAsObjects-false': [note('PgTicket_no', 'db.Int8String', 'any')],
        unions: unionNotes(),
      });
      it.each(variants.filter(([name]) => !withoutCustomTypes.includes(name)))('fires in one order, %s', async (name, config) => {
        expect(await notesOnDisk(config, name === 'unions' ? unions : [])).toEqual(onDiskByVariant()[name] ?? []);
      });

      // Table is one of zapatos/schema's own declarations: a run that typed its domain wrote it naming it, which this
      // run leaves out
      it('fires after the union notes and before the left-out ones', async () => {
        await t.pool.query(`
          CREATE DOMAIN placeholder_imports."Table" AS text CHECK (VALUE IN ('top'));
          CREATE TABLE placeholder_imports.shelves (shelf placeholder_imports."Table");`);
        try {
          const config = { schemas: { unions: all, placeholder_imports: all }, ...unprefixed };
          const leftOut = placeholder('zapatos', [`import type { Table } from 'zapatos/schema';`], 'PgTable = Table');
          const file = join(outDir, 'zapatos/custom/PgTable.d.ts');
          expect(await notesOnDisk(config, unions, { PgTable: leftOut })).toEqual([
            `Note: domain "placeholder_imports"."Table" is named Table in TypeScript, which zapatos/schema already ` +
            `declares or names there, so the domain is not typed by its CHECK: its placeholder PgTable, written before as ` +
            `its union, still names Table, now one of its own declarations, until deleted. To type it by its CHECK, rename ` +
            `it in the database.`,
            ...unionNotes(),
            ...[...unimportedEnums, ...unimported].map(([name, type, any]) => note(name, type, any)),
            `Note: placeholder_imports.Table is not typed by the values of its CHECK, but its placeholder ${file}, written ` +
            `before as its union, still names Table in zapatos/schema, now one of its own declarations. Delete it: the next ` +
            `run writes it holding string.`,
          ]);
        } finally {
          await t.pool.query('DROP TABLE placeholder_imports.shelves; DROP DOMAIN placeholder_imports."Table"');
        }
      });
    });

    // a placeholder that takes its enum's name cannot import it by that name (TS2440), as a union's cannot
    describe('a placeholder named as the enum it would import', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA enum_self;
        CREATE SCHEMA enum_self_d;
        CREATE TYPE enum_self.genre AS ENUM ('comedy', 'drama');
        CREATE TYPE enum_self.mood AS ENUM ('tense', 'calm');
        CREATE DOMAIN enum_self_d.genre AS enum_self.genre;
        CREATE DOMAIN enum_self_d.mood AS enum_self.mood[];
        CREATE TABLE enum_self.films (id int PRIMARY KEY, genre enum_self_d.genre, moods enum_self_d.mood);
      `));
      afterAll(() => t.pool.query('DROP SCHEMA enum_self, enum_self_d CASCADE'));

      const sameName = { schemas: { enum_self: all }, unprefixedSchema: 'enum_self' };
      const probe = `
        import * as db from 'zapatos/db';
        import type * as s from 'zapatos/schema';
        import { expectTypeOf } from 'expect-type';
        expectTypeOf<s.films.Selectable['genre']>().toEqualTypeOf<'comedy' | 'drama' | null>();
        expectTypeOf<s.films.JSONSelectable['moods']>().toEqualTypeOf<('tense' | 'calm')[] | null>();
        // @ts-expect-error not a label of genre
        db.insert('films', { id: 1, genre: 'western' });
        // @ts-expect-error not an array of labels of mood
        db.insert('films', { id: 1, moods: ['meh'] });`;

      it.each([['my_type', 'my_type' as const], ['a function that keeps the name', (name: string) => name]])(
        'compiles with customTypesTransform %s, with no lib check skipped', async (_, customTypesTransform) => {
          expect.soft(await probeErrors({ ...sameName, customTypesTransform }, probe, { skipLibCheck: false })).toEqual([]);
          const { customTypeSourceFiles: files } = await codegen({ ...sameName, customTypesTransform });
          expect.soft(files.genre).toBe(placeholder('zapatos', [], `genre = import('zapatos/schema').genre`));
          expect.soft(files.mood).toBe(placeholder('zapatos', [], `mood = import('zapatos/schema').mood[]`));
        });
    });

    // a placeholder named as its domain's schema imports that namespace, and with it an enum or a union of
    // unprefixedSchema of that name, which the placeholder's own name conflicts with: TS2440
    describe('a placeholder named as the namespace it would import, beside a type of unprefixedSchema of that name', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA tone_self;
        CREATE TYPE tone_self.mood AS ENUM ('calm', 'loud');
        CREATE DOMAIN tone_self.tone_self AS tone_self.mood;
        CREATE TABLE tone_self.tracks (id int PRIMARY KEY, t tone_self.tone_self);
        CREATE SCHEMA tone_open;
        CREATE TYPE tone_open.tone_self AS ENUM ('warm');
        CREATE TABLE tone_open.rooms (id int PRIMARY KEY, t tone_open.tone_self);
        -- a union of that name, whose placeholder tone_self.tone_self holds, as it sorts last (#42)
        CREATE SCHEMA tone_plain;
        CREATE DOMAIN tone_plain.tone_self AS text CHECK (VALUE IN ('warm'));
        CREATE TABLE tone_plain.rooms (id int PRIMARY KEY, t tone_plain.tone_self);
      `));
      afterAll(() => t.pool.query('DROP SCHEMA tone_self, tone_open, tone_plain CASCADE'));

      const probe = `
        import type * as s from 'zapatos/schema';
        import { expectTypeOf } from 'expect-type';
        expectTypeOf<s.tone_self.tracks.Selectable['t']>().toEqualTypeOf<'calm' | 'loud' | null>();
        expectTypeOf<s.tone_self>().toEqualTypeOf<'warm'>();`;

      it.each([
        ['an enum', 'tone_open'], ['a union', 'tone_plain'],
      ] as const)('compiles beside %s, with no lib check skipped', async (_, unprefixedSchema) => {
        for (const customTypesTransform of ['my_type' as const, (name: string) => name]) {
          const config = { schemas: { [unprefixedSchema]: all, tone_self: all }, unprefixedSchema, customTypesTransform };
          expect.soft(await probeErrors(config, probe, { skipLibCheck: false })).toEqual([]);
          expect.soft((await codegen(config)).customTypeSourceFiles.tone_self)
            .toBe(placeholder('zapatos', [], `tone_self = import('zapatos/schema').tone_self.mood`));
        }
      });

      // zapatos/schema declares these at its top level whatever the database
      it.each(['Table', 'SQLForTable', 'schemaVersionCanary'])('compiles beside zapatos/schema\'s own %s', async name => {
        const q = `"${name}"`;
        await t.pool.query(`CREATE SCHEMA ${q}; CREATE TYPE ${q}.kind AS ENUM ('k'); CREATE DOMAIN ${q}.${q} AS ${q}.kind;
          CREATE TABLE ${q}.rows (id int PRIMARY KEY, k ${q}.${q});`);
        try {
          const config = { schemas: { [name]: all }, customTypesTransform: 'my_type' as const };
          expect.soft(await probeErrors(config, `
            import type * as s from 'zapatos/schema';
            export const k: s.${name}.rows.Selectable['k'] = 'k';
            // @ts-expect-error not a label of kind
            export const no: s.${name}.rows.Selectable['k'] = 'no';
          `, { skipLibCheck: false })).toEqual([]);
          expect.soft((await codegen(config)).customTypeSourceFiles[name])
            .toBe(placeholder('zapatos', [], `${name} = import('zapatos/schema').${name}.kind`));
        } finally {
          await t.pool.query(`DROP SCHEMA ${q} CASCADE`);
        }
      });
    });

    // every relation reads placeholder_home.genre: the labels written out for placeholder_archive.reels type them all,
    // and placeholder_home's relations, which name the enum, never replace them
    describe('a domain whose relations would import different enums', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA placeholder_home;
        CREATE SCHEMA placeholder_archive;
        CREATE TYPE placeholder_home.genre AS ENUM ('comedy', 'drama');
        CREATE TYPE placeholder_archive.genre AS ENUM ('silent');
        CREATE DOMAIN placeholder_home.genre_d AS placeholder_home.genre;
        CREATE DOMAIN placeholder_home.genres_d AS placeholder_home.genre[];
        CREATE TABLE placeholder_home.films (genre placeholder_home.genre_d, genres placeholder_home.genres_d);
        CREATE TABLE placeholder_home.shorts (genre placeholder_home.genre_d, genres placeholder_home.genres_d);
        CREATE TABLE placeholder_archive.reels (genre placeholder_home.genre_d, genres placeholder_home.genres_d);
      `));
      afterAll(() => t.pool.query('DROP SCHEMA placeholder_home, placeholder_archive CASCADE'));

      const
        unprefixed = ['placeholder_home', 'placeholder_archive', null],
        bothOrders = [
          { placeholder_home: all, placeholder_archive: all }, { placeholder_archive: all, placeholder_home: all },
        ],
        homeAndArchive = ['placeholder_home', 'placeholder_archive'];

      describe('the labels of the domain\'s enum', () => {
        const labels = "('comedy' | 'drama')";

        it.each(unprefixed)('writes the labels, with no import, unprefixedSchema %s', async unprefixedSchema => {
          for (const schemas of bothOrders) {
            const { customTypeSourceFiles: files } =
              await codegen({ schemas, unprefixedSchema });
            expect.soft(files.PgGenre_d).toBe(placeholder('zapatos', [], `PgGenre_d = ${labels}`));
            expect.soft(files.PgGenres_d).toBe(placeholder('zapatos', [], `PgGenres_d = ${labels}[]`));
          }
          const reels = unprefixedSchema === 'placeholder_archive' ? 's.reels' : 's.placeholder_archive.reels';
          expect(await probeErrors({ schemas: bothOrders[0], unprefixedSchema }, `
            import type * as s from 'zapatos/schema';
            export const genre: ${reels}.Selectable['genre'] = 'drama';
            // @ts-expect-error not a label of placeholder_home.genre
            export const western: ${reels}.Selectable['genre'] = 'western';
            export const genres: ${reels}.JSONSelectable['genres'] = ['comedy'];
            // @ts-expect-error not an array of its labels
            export const silent: ${reels}.JSONSelectable['genres'] = ['silent'];
          `)).toEqual([]);
        });

        it.each(unprefixed)('in whichever order the relations are read, unprefixedSchema %s', async unprefixedSchema => {
          const config = { unprefixedSchema };
          expectInEveryOrder(await placeholdersInEveryOrder(homeAndArchive, config, ['PgGenre_d', 'PgGenres_d']), 6,
            { PgGenre_d: { type: labels, imports: null }, PgGenres_d: { type: `${labels}[]`, imports: null } });
        });
      });
    });

    // two types of one name share one placeholder (#42): the type of the column read last holds it, by schema, then
    // relation, then column, with the text that type alone gives it. In one relation, that is 6.6.1's winner
    describe('a placeholder that two types of one name share', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA placeholder_reels_a;
        CREATE SCHEMA placeholder_reels_b;
        CREATE SCHEMA placeholder_reels_m;
        CREATE TYPE placeholder_reels_a.mood AS ENUM ('tense');
        CREATE TYPE placeholder_reels_b.feel AS ENUM ('calm');
        CREATE DOMAIN placeholder_reels_a.code_d AS placeholder_reels_a.mood;
        CREATE DOMAIN placeholder_reels_b.code_d AS placeholder_reels_b.feel;
        CREATE TABLE placeholder_reels_a.mixed (a placeholder_reels_b.code_d, b placeholder_reels_a.code_d);
        CREATE DOMAIN placeholder_reels_a.reel_no AS integer;
        CREATE DOMAIN placeholder_reels_b.reel_no AS text;
        CREATE TABLE placeholder_reels_a.numbered (a placeholder_reels_b.reel_no, b placeholder_reels_a.reel_no);
        CREATE DOMAIN placeholder_reels_a.reel_id AS integer;
        CREATE DOMAIN placeholder_reels_b.reel_id AS text;
        CREATE TABLE placeholder_reels_a.labelled (a placeholder_reels_a.reel_id, b placeholder_reels_b.reel_id);
        CREATE DOMAIN placeholder_reels_m.cut_no AS integer;
        CREATE DOMAIN placeholder_reels_m."Cut_no" AS text;
        CREATE TABLE placeholder_reels_m.cuts (a placeholder_reels_m.cut_no, b placeholder_reels_m."Cut_no");
      `));
      afterAll(() => t.pool.query('DROP SCHEMA placeholder_reels_a, placeholder_reels_b, placeholder_reels_m CASCADE'));

      const only = (schema: string, ...include: string[]) => ({ schemas: { [schema]: { include, exclude: [] } } });

      it('gives one relation\'s placeholder to the type of its column read last, as 6.6.1 did', async () => {
        const files = async (schema: string, table: string) => (await codegen(only(schema, table))).customTypeSourceFiles;
        expect.soft((await files('placeholder_reels_a', 'numbered')).PgReel_no)
          .toBe(placeholder('zapatos', [], 'PgReel_no = number'));
        expect.soft((await files('placeholder_reels_a', 'labelled')).PgReel_id)
          .toBe(placeholder('zapatos', [], 'PgReel_id = string'));
        // names that differ only in case, one placeholder under PgMy_type
        expect.soft((await files('placeholder_reels_m', 'cuts')).PgCut_no).toBe(placeholder('zapatos', [], 'PgCut_no = string'));
      });

      // 6.6.1 wrote `mood`, with no import: TS2304, and the column `any` under skipLibCheck
      it('writes what the type of that column alone writes, with its import', async () => {
        const config = only('placeholder_reels_a', 'mixed');
        expect((await codegen(config)).customTypeSourceFiles.PgCode_d).toBe(placeholder('zapatos',
          ["import type { placeholder_reels_a } from 'zapatos/schema';"], 'PgCode_d = placeholder_reels_a.mood'));
        expect(await probeErrors(config, `
          import type * as s from 'zapatos/schema';
          export const tense: s.placeholder_reels_a.mixed.Selectable['b'] = 'tense';
          // @ts-expect-error not a label of placeholder_reels_a.mood
          export const calm: s.placeholder_reels_a.mixed.Selectable['b'] = 'calm';
        `, { skipLibCheck: false })).toEqual([]);
      });

    });

    // a domain over an enum and a domain over text of one name (#42): the type whose "schema"."name" sorts last holds
    // the placeholder, with its import, in whichever order the relations are read
    describe('a placeholder that a domain over an enum shares with a type of another schema', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA placeholder_moods;
        CREATE DOMAIN placeholder_moods.tone_d AS text CHECK (VALUE IN ('warm'));
        CREATE TABLE placeholder_moods.tones (t placeholder_moods.tone_d);
        CREATE SCHEMA placeholder_tone;
        CREATE TYPE placeholder_tone.mood AS ENUM ('calm', 'loud');
        CREATE DOMAIN placeholder_tone.tone_d AS placeholder_tone.mood;
        CREATE TABLE placeholder_tone.tracks (t placeholder_tone.tone_d);
      `));
      afterAll(() => t.pool.query('DROP SCHEMA placeholder_moods, placeholder_tone CASCADE'));

      const both = ['placeholder_moods', 'placeholder_tone'];

      it.each<[string | null, string, string]>([
        [null, 'placeholder_tone.mood', 'placeholder_tone'],
        ['placeholder_moods', 'placeholder_tone.mood', 'placeholder_tone'],
        ['placeholder_tone', 'mood', 'mood'],
      ])('holds the enum, with its import, in whichever order the relations are read, unprefixedSchema %s',
        async (unprefixedSchema, type, imports) => {
          expectInEveryOrder(await placeholdersInEveryOrder(both, { unprefixedSchema }, ['PgTone_d']), 2,
            { PgTone_d: { type, imports } });
        });

      it('compiles with no lib check skipped, the schemas in both orders',
        async () => {
          for (const order of [both, [...both].reverse()]) {
            const schemas = Object.fromEntries(order.map(schema => [schema, all]));
            expect.soft(await probeErrors({ schemas }, `
              import type * as s from 'zapatos/schema';
              export const calm: s.placeholder_tone.tracks.Selectable['t'] = 'calm';
              // @ts-expect-error not a label of placeholder_tone.mood
              export const warm: s.placeholder_tone.tracks.Selectable['t'] = 'warm';
            `, { skipLibCheck: false }), order.join(', ')).toEqual([]);
          }
        });
    });

    // a domain over an enum shares its placeholder with a domain of another schema that is `any`: a caller that
    // shares no holders keeps the `any` in the enum's own schema, in whichever order the relations are read (#1013)
    describe('a placeholder that a domain over an enum shares with an any of another schema', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA placeholder_cuts;
        CREATE TYPE placeholder_cuts.cut AS (minutes integer);
        CREATE DOMAIN placeholder_cuts.edit_d AS placeholder_cuts.cut;
        CREATE TABLE placeholder_cuts.reels (e placeholder_cuts.edit_d);
        CREATE SCHEMA placeholder_edits;
        CREATE TYPE placeholder_edits.edit AS ENUM ('rough', 'final');
        CREATE DOMAIN placeholder_edits.edit_d AS placeholder_edits.edit;
        CREATE TABLE placeholder_edits.films (e placeholder_edits.edit_d);
      `));
      afterAll(() => t.pool.query('DROP SCHEMA placeholder_cuts, placeholder_edits CASCADE'));

      const both = ['placeholder_cuts', 'placeholder_edits'];

      it('keeps any, with no import, when the holders are not shared', async () => {
        expectInEveryOrder(await placeholdersInEveryOrder(both, {}, ['PgEdit_d'], false), 2,
          { PgEdit_d: { type: 'any', imports: null } });
      });

      it('holds the enum, with its import, when they are, as generate() shares them', async () => {
        expectInEveryOrder(await placeholdersInEveryOrder(both, {}, ['PgEdit_d']), 2,
          { PgEdit_d: { type: 'placeholder_edits.edit', imports: 'placeholder_edits' } });
      });
    });

    // the relation of the enum's schema names it `string`, TypeScript's own type, and
    // imports nothing, as the relation that writes its labels out: their text differs, not their import
    describe('a domain over an enum that may name a global type, used by a relation of another schema', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA placeholder_loans;
        CREATE TABLE placeholder_loans.takes (d placeholder_globals.date_d, s placeholder_globals.string_d);
      `));
      afterAll(() => t.pool.query('DROP SCHEMA placeholder_loans CASCADE'));

      it.each(['placeholder_globals', 'placeholder_loans', null])(
        'gets the labels, in whichever order the relations are read, unprefixedSchema %s',
        async unprefixedSchema => {
          const config = { unprefixedSchema };
          expectInEveryOrder(await placeholdersInEveryOrder(['placeholder_globals', 'placeholder_loans'], config,
            ['PgDate_d', 'PgString_d']), 2,
          { PgDate_d: { type: "'d'", imports: null }, PgString_d: { type: "'s'", imports: null } });
          for (const schemas of [
            { placeholder_globals: all, placeholder_loans: all }, { placeholder_loans: all, placeholder_globals: all },
          ]) {
            const { customTypeSourceFiles: files } = await codegen({ ...config, schemas });
            expect.soft(files.PgDate_d).toBe(placeholder('zapatos', [], `PgDate_d = 'd'`));
            expect.soft(files.PgString_d).toBe(placeholder('zapatos', [], `PgString_d = 's'`));
          }
        });

    });
  });

  describe('intervalsTypedAsObjects, compiled (#499)', () => {
    const config = { schemas: { extra: only('type_zoo') } };

    /** extra.type_zoo.c_interval: `asObjects` before what only the option lets through, `asText` before what only false does. */
    const intervalProbe = (asObjects: string, asText: string) => `
      import * as db from 'zapatos/db';
      import type * as s from 'zapatos/schema';
      declare const client: db.Queryable;
      export const probe = async () => {
        const [row] = await db.sql<s.extra.type_zoo.SQL, s.extra.type_zoo.Selectable[]>\`SELECT * FROM \${'extra.type_zoo'}\`.run(client);
        const json = await db.selectExactlyOne('extra.type_zoo', { id: 1 }).run(client);
        const read = row!.c_interval!;
        // the shortcuts' JSON: the text, either way
        json.c_interval satisfies string | null;
        ${asObjects} Selectable: pg's object
        row!.c_interval satisfies db.PostgresInterval | null;
        ${asObjects} one of its parts
        read.days satisfies number | undefined;
        ${asText} the text, which pg returns only with a type parser of your own
        row!.c_interval satisfies string | null;
        // written back as it was read, either way: Postgres takes the object through toPostgres()
        db.insert('extra.type_zoo', { c_interval: read });
        db.update('extra.type_zoo', { c_interval: read }, { id: 1 });
        db.select('extra.type_zoo', { c_interval: read });
        // the text, either way
        db.insert('extra.type_zoo', { c_interval: '1 day' });
        // @ts-expect-error a plain object, which Postgres refuses (22007), either way
        db.insert('extra.type_zoo', { c_interval: { days: 1 } });
        // @ts-expect-error in an update too
        db.update('extra.type_zoo', { c_interval: { days: 1 } }, { id: 1 });
        // @ts-expect-error and in a filter
        db.select('extra.type_zoo', { c_interval: { days: 1 } });
        // @ts-expect-error vals() of it in upsert()'s updateValues, which compiles its own keys: { hours: 2 } stored 2 seconds
        db.upsert('extra.type_zoo', { c_interval: read }, 'id', { updateValues: { c_interval: db.vals(read) } });
      };`;

    beforeAll(() => t.pool.query(`
      CREATE SCHEMA old_iv;
      CREATE DOMAIN old_iv.span AS interval;
      CREATE DOMAIN old_iv.spans AS interval[];
      CREATE DOMAIN old_iv.outer_span AS old_iv.span;
      CREATE TABLE old_iv.takes (i old_iv.span, a old_iv.spans, n old_iv.outer_span);`));
    afterAll(() => t.pool.query('DROP SCHEMA old_iv CASCADE'));

    it.each([false, true])('compiles fresh and existing interval placeholders, skipLibCheck %s', async skipLibCheck => {
      const config = { schemas: { old_iv: all } };
      const probe = (i: string, a: string, n: string) => `
        import type * as s from 'zapatos/schema';
        import { expectTypeOf } from 'expect-type';
        type Row = s.old_iv.takes.Selectable;
        expectTypeOf<Row['i']>().toEqualTypeOf<${i} | null>();
        expectTypeOf<Row['a']>().toEqualTypeOf<${a} | null>();
        expectTypeOf<Row['n']>().toEqualTypeOf<${n} | null>();
      `;
      const interval = "import('zapatos/db').PostgresInterval";
      expect(await probeErrors(config, probe(interval, interval + '[]', interval), { skipLibCheck })).toEqual([]);

      const outDir = mkdtempSync(join(declarationDir, 'existing-'));
      const disk = { ...config, ...quiet, db: db(), outDir };
      await generate({ ...disk, intervalsTypedAsObjects: false });
      const custom = join(outDir, 'zapatos/custom');
      const edits = {
        PgSpan: readFileSync(join(custom, 'PgSpan.d.ts'), 'utf8'),
        PgSpans: "declare module 'zapatos/custom' { export type PgSpans = any[]; }",
        PgOuter_span: "declare module 'zapatos/custom' { export type PgOuter_span = unknown; }",
      };
      for (const [name, text] of Object.entries(edits)) writeFileSync(join(custom, name + '.d.ts'), text);
      await generate(disk);
      for (const [name, text] of Object.entries(edits)) expect(readFileSync(join(custom, name + '.d.ts'), 'utf8')).toBe(text);
      expect(await probeErrors(config, probe('string', 'any[]', 'unknown'), { skipLibCheck }, edits)).toEqual([]);
    });

    it('types Selectable as pg parses it, takes it back in a write, and refuses a plain object', async () => {
      expect(await probeErrors(config, intervalProbe('//', '// @ts-expect-error')))
        .toEqual([]);
    });

    it('uses text in all five with false, as in Zapatos 6.6.1', async () => {
      const keyed = { ...config, intervalsTypedAsObjects: false };
      expect(await probeErrors(keyed, intervalProbe('// @ts-expect-error', '//'))).toEqual([]);
    });

    it('each refusal of one probe is an unused directive in the other', async () => {
      const both = intervalProbe('// @ts-expect-error', '// @ts-expect-error');
      const unused = "probe.ts TS2578 Unused '@ts-expect-error' directive.";
      expect(await probeErrors({ ...config, intervalsTypedAsObjects: true }, both)).toEqual(Array(2).fill(unused));
      expect(await probeErrors({ ...config, intervalsTypedAsObjects: false }, both)).toEqual([unused]);
    });
  });

  describe('domains typed by their CHECK, compiled', () => {
    const config = { schemas: { unions: all } };

    /** unions.books.format, of unions.book_format: `union` before what only its union refuses, in each context. */
    const unionProbe = (union: string) => `
      import * as db from 'zapatos/db';
      import type * as s from 'zapatos/schema';
      import { expectTypeOf } from 'expect-type';
      declare const client: db.Queryable;
      export const probe = async () => {
        const row = await db.selectExactlyOne('unions.books', { id: 1 }).run(client);
        const [read] = await db.sql<s.unions.books.SQL, s.unions.books.Selectable[]>\`SELECT * FROM \${'unions.books'}\`.run(client);
        expectTypeOf(row.format).not.toBeAny();
        expectTypeOf(read!.format).not.toBeAny();
        for (const format of ['hardback', 'paperback', 'ebook'] as const) {
          format satisfies s.unions.books.Selectable['format'];
          format satisfies s.unions.books.JSONSelectable['format'];
          db.select('unions.books', { format });
          db.select('unions.books', { format: db.conditions.isIn([format]) });
          db.insert('unions.books', { id: 1, format, shelf: 'top' });
          db.update('unions.books', { format }, { id: 1 });
        }
        ${union} not a value of its CHECK: Selectable
        'zzz' satisfies s.unions.books.Selectable['format'];
        ${union} JSONSelectable
        'zzz' satisfies s.unions.books.JSONSelectable['format'];
        ${union} Whereable
        db.select('unions.books', { format: 'zzz' });
        ${union} Insertable
        db.insert('unions.books', { id: 1, format: 'zzz', shelf: 'top' });
        ${union} Updatable
        db.update('unions.books', { format: 'zzz' }, { id: 1 });
        ${union} in a view too
        db.select('unions.ebooks', { format: 'zzz' });
        ${union} and in a materialised view
        'zzz' satisfies s.unions.formats_in_use.Selectable['format'];
        return [row, read];
      };`;

    /** The unions, and their values in the order of their CHECK. */
    const declared = `
      type Format = 'hardback' | 'paperback' | 'ebook';
      expectTypeOf<s.unions.books.Selectable['format']>().toEqualTypeOf<Format>();
      expectTypeOf<s.unions.books.JSONSelectable['format']>().toEqualTypeOf<Format>();
      expectTypeOf<s.unions.book_format>().toEqualTypeOf<Format>();
      expectTypeOf<s.unions.every.book_format>().toEqualTypeOf<['hardback', 'paperback', 'ebook']>();
      expectTypeOf<s.unions.every.quirk>().toEqualTypeOf<["it's", 'back\\\\slash', 'two\\nlines', '']>();
      expectTypeOf<s.unions.every.edition>().toEqualTypeOf<['first']>();
      expectTypeOf<s.unions.every.shelf>().toEqualTypeOf<['top', 'middle', 'bottom']>();`;
    const unused = "probe.ts TS2578 Unused '@ts-expect-error' directive.";

    it('types a column by its union in all five, through its placeholder', async () => {
      expect(await probeErrors(config, unionProbe('// @ts-expect-error') + declared)).toEqual([]);
    });

    it.each([false, true])('types it by a placeholder 7.x wrote, kept on disk, as text, skipLibCheck %s', async skipLibCheck => {
      const written = { PgBook_format: stringPlaceholder('PgBook_format') };
      expect(await probeErrors(config, unionProbe('//'), { skipLibCheck }, written)).toEqual([]);
      expect(await probeErrors(config, unionProbe('// @ts-expect-error'), { skipLibCheck }, written)).toEqual(Array(7).fill(unused));
    });

    // declared, the union would clash with the enum (TS2300), and its placeholder would name the enum's 'U' (#976)
    describe('a domain that shares its TypeScript name with an enum', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA union_twin;
        CREATE TYPE union_twin."age rating" AS ENUM ('U');
        CREATE DOMAIN union_twin.age_rating AS text CHECK (VALUE IN ('PG'));
        CREATE TABLE union_twin.certs (id int PRIMARY KEY, rating union_twin.age_rating, label union_twin."age rating");
      `));
      afterAll(() => t.pool.query('DROP SCHEMA union_twin CASCADE'));

      const twin = { schemas: { union_twin: all } };

      it.each([false, true])('types its columns as a string, the enum\'s by its labels, skipLibCheck %s', async skipLibCheck => {
        expect(await probeErrors(twin, `
          import * as db from 'zapatos/db';
          import type * as s from 'zapatos/schema';
          import { expectTypeOf } from 'expect-type';
          expectTypeOf<s.union_twin.certs.Selectable['rating']>().toEqualTypeOf<string | null>();
          expectTypeOf<s.union_twin.age_rating>().toEqualTypeOf<'U'>();
          db.insert('union_twin.certs', { id: 1, rating: 'PG', label: 'U' });
          // @ts-expect-error not a label of the enum
          db.insert('union_twin.certs', { id: 1, label: 'PG' });`, { skipLibCheck })).toEqual([]);
        expect((await codegen(twin)).customTypeSourceFiles.PgAge_rating).toBe(stringPlaceholder('PgAge_rating'));
      });

      it('notes that the other declarations clash, beside two enums of its name', async () => {
        await t.pool.query(`
          CREATE SCHEMA union_trio;
          CREATE TYPE union_trio."age rating" AS ENUM ('U');
          CREATE TYPE union_trio."age-rating" AS ENUM ('PG');
          CREATE DOMAIN union_trio.age_rating AS text CHECK (VALUE IN ('12'));
          CREATE TABLE union_trio.certs (id int PRIMARY KEY, rating union_trio.age_rating);
        `);
        try {
          expect((await warningsOf({ schemas: { union_trio: all } })).filter(w => w.includes('named age_rating'))).toEqual([
            'Note: domain "union_trio"."age_rating", enum "union_trio"."age rating" and enum "union_trio"."age-rating" are all ' +
            'named age_rating in TypeScript, so the domain is not typed by its CHECK: its placeholder types its columns as a string, ' +
            'and the other declarations clash. To type them apart, rename one of them in the database.',
          ]);
        } finally {
          await t.pool.query('DROP SCHEMA union_trio CASCADE');
        }
      });
    });

    // declared, the union would take a name of the generator's own: an aggregate type (TS2300, and `Table` would be
    // 'PG'), a global type the columns name (`Date`, `Buffer`), the generic of OnlyCols (`Pick`), or TypeScript's
    // own (`string`, TS2457), in a schema's namespace or at the top level (#976)
    describe('a domain named as a type the declarations take or name', () => {
      const names = ['Table', 'Selectable', 'AllTablesAndViews', 'Date', 'Buffer', 'Pick', 'string', 'Schema', 'AllSchemas',
        'SelectableForTable', 'schemaVersionCanary', 'db', 'c'];
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA union_names;
        ${names.map(name => `CREATE DOMAIN union_names."${name}" AS text CHECK (VALUE IN ('PG'));`).join('\n')}
        CREATE TABLE union_names.films (id int PRIMARY KEY, released date, still bytea, rating union_names."Table");
      `));
      afterAll(() => t.pool.query('DROP SCHEMA union_names CASCADE'));

      const probe = (table: string, ns: string) => `
        import * as db from 'zapatos/db';
        import type * as s from 'zapatos/schema';
        import { expectTypeOf } from 'expect-type';
        declare const client: db.Queryable;
        export const probe = async () => {
          const [row] = await db.select('${table}', db.all).run(client);
          const [raw] = await db.sql<s.${ns}films.SQL, s.${ns}films.Selectable[]>\`SELECT * FROM \${'${table}'}\`.run(client);
          const [some] = await db.select('${table}', db.all, { columns: ['id', 'released'] }).run(client);
          expectTypeOf(row!.released).toEqualTypeOf<db.DateString | null>();
          expectTypeOf(raw!.released).toEqualTypeOf<Date | null>();
          expectTypeOf(raw!.still).toEqualTypeOf<Buffer | null>();
          expectTypeOf(raw!.rating).toEqualTypeOf<string | null>();
          expectTypeOf(some!).toEqualTypeOf<{ id: number; released: db.DateString | null }>();
          expectTypeOf<s.Table>().toEqualTypeOf<'${table}'>();
          db.insert('${table}', { id: 1, rating: 'PG', released: new Date() });
          return [row, raw, some];
        };`;

      it.each([
        ['in its namespace', {}, 'union_names.films', 'union_names.'],
        ['at the top level', { unprefixedSchema: 'union_names' }, 'films', ''],
      ])('types the columns as the database stores them %s, each such domain a string', async (_, scope, table, ns) => {
        const config = { schemas: { union_names: all }, ...scope };
        for (const skipLibCheck of [false, true]) {
          expect.soft(await probeErrors(config, probe(table, ns), { skipLibCheck }), `skipLibCheck ${skipLibCheck}`).toEqual([]);
        }
        const { customTypeSourceFiles: files } = await codegen(config);
        expect(files.PgTable).toBe(stringPlaceholder('PgTable'));
      });
    });

    // a placeholder that takes the union's name cannot import it by that name (TS2440); its namespace's name, it can
    describe('a placeholder named as what it would import', () => {
      beforeAll(() => t.pool.query(`
        CREATE SCHEMA union_self;
        CREATE DOMAIN union_self.union_self AS text CHECK (VALUE IN ('same'));
        CREATE TABLE union_self.mirrors (id int PRIMARY KEY, kind union_self.union_self);
      `));
      afterAll(() => t.pool.query('DROP SCHEMA union_self CASCADE'));

      const sameName = { schemas: { unions: all, union_self: all }, unprefixedSchema: 'unions' };
      const probe = `
        import * as db from 'zapatos/db';
        import type * as s from 'zapatos/schema';
        import { expectTypeOf } from 'expect-type';
        expectTypeOf<s.books.Selectable['format']>().toEqualTypeOf<'hardback' | 'paperback' | 'ebook'>();
        expectTypeOf<s.union_self.mirrors.Selectable['kind']>().toEqualTypeOf<'same' | null>();
        // @ts-expect-error not a value of its CHECK
        db.insert('books', { id: 1, format: 'zzz', shelf: 'top' });
        // @ts-expect-error not a value of its CHECK
        db.insert('union_self.mirrors', { id: 1, kind: 'zzz' });`;

      it.each([['my_type', 'my_type' as const], ['a function that keeps the name', (name: string) => name]])(
        'compiles with customTypesTransform %s, with no lib check skipped', async (_, customTypesTransform) => {
          expect(await probeErrors({ ...sameName, customTypesTransform }, probe, { skipLibCheck: false })).toEqual([]);
          const { customTypeSourceFiles: files } = await codegen({ ...sameName, customTypesTransform });
          expect(files.book_format).toContain(`  export type book_format = import('zapatos/schema').book_format;  //`);
          expect(files.book_format).not.toContain('import type');
          expect(files.union_self).toContain(
            `  import type { union_self } from 'zapatos/schema';\n  export type union_self = union_self.union_self;`);
        });
    });
  });

  // an enum named as a type the declarations take in its scope clashes with it, as since Zapatos 6.6.1: TS2300, and
  // under skipLibCheck one of the two is lost; or, named as a type each relation's namespace declares, has that type
  // take its place in its columns. The output stays as it was, with a note (#1006)
  describe('an enum named as a type the declarations take', () => {
    const names = ['AllTablesAndViews', 'Constraint', 'OnlyCols', 'SQL', 'SQLExpression', 'Schema', 'SelectableForTable',
      'Table'];
    // the same enums under other names, whose output is the clashing one's but for those names
    const schemaWith = (schema: string, prefix: string) => `
      CREATE SCHEMA ${schema};
      ${names.map(name => `CREATE TYPE ${schema}."${prefix}${name}" AS ENUM ('z');`).join('\n')}
      CREATE DOMAIN ${schema}.rating_d AS ${schema}."${prefix}Table";
      CREATE TABLE ${schema}.films (id int PRIMARY KEY, rating ${schema}."${prefix}Table", ratings ${schema}."${prefix}Table"[],
        graded ${schema}.rating_d, everything ${schema}."${prefix}AllTablesAndViews", kind ${schema}."${prefix}Schema",
        sort ${schema}."${prefix}SelectableForTable", q ${schema}."${prefix}SQL", e ${schema}."${prefix}SQLExpression",
        o ${schema}."${prefix}OnlyCols", c ${schema}."${prefix}Constraint");`;
    beforeAll(() => t.pool.query(`${schemaWith('enum_names', '')} ${schemaWith('enum_twin', 'X')}
      CREATE SCHEMA enum_norel;
      CREATE TYPE enum_norel."Table" AS ENUM ('z');
      CREATE TYPE enum_norel."SQL" AS ENUM ('z');
      CREATE TYPE enum_norel."OnlyCols" AS ENUM ('z');
      -- a relation that names none of them, but by a domain over one, typed by its placeholder
      CREATE SCHEMA enum_unused;
      CREATE TYPE enum_unused."SQL" AS ENUM ('z');
      CREATE TYPE enum_unused."SQLExpression" AS ENUM ('z');
      CREATE TYPE enum_unused."OnlyCols" AS ENUM ('z');
      CREATE DOMAIN enum_unused.q_d AS enum_unused."SQL";
      CREATE TABLE enum_unused.films (id int PRIMARY KEY, n int, q enum_unused.q_d);
      -- named by an array of one, and by a domain over a domain over one, typed by its base type
      CREATE SCHEMA enum_deep;
      CREATE TYPE enum_deep."SQL" AS ENUM ('z');
      CREATE TYPE enum_deep."OnlyCols" AS ENUM ('z');
      CREATE DOMAIN enum_deep.o_d AS enum_deep."OnlyCols";
      CREATE DOMAIN enum_deep.o_dd AS enum_deep.o_d;
      CREATE TABLE enum_deep.films (id int PRIMARY KEY, qs enum_deep."SQL"[], o enum_deep.o_dd);
    `));
    afterAll(() => t.pool.query('DROP SCHEMA enum_names, enum_twin, enum_norel, enum_unused, enum_deep CASCADE'));

    const
      rename = (schema: string, name: string) =>
        `. To type them apart, rename the enum in the database (ALTER TYPE "${schema}"."${name}" RENAME TO ...).`,
      declared = (schema: string, name: string, module = 'zapatos/schema') => `Note: enum "${schema}"."${name}" is named ` +
        `${name} in TypeScript, which ${module} already declares there, so the two clash: the declarations fail to ` +
        `compile (TS2300), and under skipLibCheck one of the two is lost, which may type its columns wrongly` +
        rename(schema, name),
      inRelations = (schema: string, name: string, what: string, module = 'zapatos/schema') => `Note: enum ` +
        `"${schema}"."${name}" is named ${name} in TypeScript, which ${module} declares in each relation's namespace ` +
        `there, so the relation's type takes its place: ${what}` + rename(schema, name),
      onlyCols = 'its columns fail to compile (TS2314), and under skipLibCheck are any',
      // a domain's placeholder over one the declarations do not take, as Zapatos 6.6.1 wrote it (#1044)
      unimported = (schema: string, name: string, placeholder: string, fix: string) => `Note: the placeholder ` +
        `${join('src/zapatos/custom', placeholder)}.d.ts names enum "${schema}"."${name}" as ${name} with no import of ` +
        `zapatos/schema, as Zapatos 6.6.1 did: it fails to compile (TS2304, or TS2552 where a type of a close name is ` +
        `in scope), and under skipLibCheck its columns are any; where a global type takes that name, it compiles and ` +
        `types them by that type, or fails (TS2314) if that type is generic. ${fix}`,
      typedBy = (name: string) => `its columns are typed by their relation's ${name}`,
      inNamespace = (module?: string) => [declared('enum_names', 'AllTablesAndViews', module),
        inRelations('enum_names', 'OnlyCols', onlyCols, module), inRelations('enum_names', 'SQL', typedBy('SQL'), module),
        inRelations('enum_names', 'SQLExpression', typedBy('SQLExpression'), module), declared('enum_names', 'Table', module)],
      atTopLevel = (module?: string) => [declared('enum_names', 'AllTablesAndViews', module),
        inRelations('enum_names', 'OnlyCols', onlyCols, module), inRelations('enum_names', 'SQL', typedBy('SQL'), module),
        inRelations('enum_names', 'SQLExpression', typedBy('SQLExpression'), module), declared('enum_names', 'Schema', module),
        declared('enum_names', 'SelectableForTable', module), declared('enum_names', 'Table', module)];

    it.each([
      ['in its namespace', { schemas: { enum_names: all } }, inNamespace()],
      ['in its namespace, under constraintNames', { schemas: { enum_names: all }, constraintNames: true }, inNamespace()],
      ['in its namespace, under customTypesTransform my_type', { schemas: { enum_names: all },
        customTypesTransform: 'my_type' as const }, inNamespace()],
      ['at the top level', { schemas: { enum_names: all }, unprefixedSchema: 'enum_names' }, atTopLevel()],
      ['at the top level, under moduleNames pgcast', { schemas: { enum_names: all }, unprefixedSchema: 'enum_names',
        moduleNames: 'pgcast' as const }, atTopLevel('pgcast/schema')],
      ['a schema with no relation', { schemas: { enum_norel: all } }, [declared('enum_norel', 'Table')]],
      ['a schema with no relation, at the top level', { schemas: { enum_norel: all }, unprefixedSchema: 'enum_norel' },
        [declared('enum_norel', 'Table')]],
      ['a schema of other names', { schemas: { enum_twin: all } }, [unimported('enum_twin', 'XTable', 'PgRating_d',
        `Change XTable there to import('zapatos/schema').enum_twin.XTable.`)]],
      ['a schema whose relations name none', { schemas: { enum_unused: all } }, [unimported('enum_unused', 'SQL', 'PgQ_d',
        `Change SQL there to import('zapatos/schema').enum_unused.SQL.`)]],
      ['a schema whose relations name none, at the top level', { schemas: { enum_unused: all },
        unprefixedSchema: 'enum_unused' }, [unimported('enum_unused', 'SQL', 'PgQ_d',
        `Add import type { SQL } from 'zapatos/schema'; inside its declare module.`)]],
      ['a schema that names them by an array and under domains', { schemas: { enum_deep: all } },
        [inRelations('enum_deep', 'OnlyCols', onlyCols), inRelations('enum_deep', 'SQL', typedBy('SQL'))]],
    ])('notes each one %s', async (_, config, notes) => {
      expect(await warningsOf(config)).toEqual(notes);
    });

    it.each([
      ['in its namespace', {}],
      ['at the top level', { unprefixedSchema: 'enum_names' }],
    ])('keeps its output %s', async (_, scope) => {
      const
        clashing = await codegen({ schemas: { enum_names: all }, ...scope }),
        twin = await codegen({ schemas: { enum_twin: all },
          ...'unprefixedSchema' in scope ? { unprefixedSchema: 'enum_twin' } : {} }),
        untwinned = (text: string) => text.replace(/enum_twin/g, 'enum_names').replace(/(?<![A-Za-z\d])X(?=[A-Z])/g, '');
      expect(clashing.ts).toContain(`export type Table = 'z';`);
      expect(clashing.ts).toEqual(untwinned(twin.ts));
      expect(clashing.customTypeSourceFiles).toEqual(Object.fromEntries(Object.entries(twin.customTypeSourceFiles)
        .map(([name, text]) => [name, untwinned(text)])));
    });
  });

  // an enum named as a global type the declarations name unqualified compiles, and keeps 6.6.1's output, where its
  // scope names no such type; where it does, the enum takes the type's place: a note says so (#1006)
  describe('an enum named as a global type its scope names', () => {
    beforeAll(() => t.pool.query(`
      CREATE SCHEMA enum_globals;
      CREATE TYPE enum_globals."Date" AS ENUM ('d');
      CREATE TYPE enum_globals."Buffer" AS ENUM ('b');
      CREATE TYPE enum_globals."Pick" AS ENUM ('p');
      CREATE TABLE enum_globals.films (id int PRIMARY KEY, released timestamptz, still bytea, kind enum_globals."Date");
      CREATE SCHEMA enum_quiet;
      CREATE TYPE enum_quiet."Date" AS ENUM ('d');
      CREATE TYPE enum_quiet."Buffer" AS ENUM ('b');
      CREATE TYPE enum_quiet."Pick" AS ENUM ('p');
      CREATE SCHEMA enum_quiet_rel;
      CREATE TYPE enum_quiet_rel."Date" AS ENUM ('d');
      CREATE TYPE enum_quiet_rel."Buffer" AS ENUM ('b');
      CREATE DOMAIN enum_quiet_rel.kind_d AS enum_quiet_rel."Date";
      CREATE DOMAIN enum_quiet_rel.kind_dd AS enum_quiet_rel.kind_d;
      CREATE SCHEMA enum_dated;
      CREATE TYPE enum_dated.kinds AS ENUM ('Date', 'Buffer');
      CREATE TABLE enum_dated.films (id int PRIMARY KEY, released date);
      -- the enum's own columns, a domain under a domain over it, and labels of the global types' names
      CREATE TABLE enum_quiet_rel.films (id int PRIMARY KEY, kind enum_quiet_rel."Date", still enum_quiet_rel."Buffer",
        kinds enum_quiet_rel."Date"[], rekind enum_quiet_rel.kind_dd, labels enum_dated.kinds);
    `));
    afterAll(() => t.pool.query('DROP SCHEMA enum_globals, enum_quiet, enum_quiet_rel, enum_dated CASCADE'));

    const shadows = (schema: string, name: string, what: string) => `Note: enum "${schema}"."${name}" is named ${name} ` +
      `in TypeScript, which zapatos/schema names there for the global ${name}, so the enum takes its place: ${what}. ` +
      `To type them apart, rename the enum in the database (ALTER TYPE "${schema}"."${name}" RENAME TO ...).`;
    const dates = 'the columns of a date or timestamp type there are typed by its labels';
    const buffers = 'the bytea columns there are typed by its labels';
    const picks = `each relation's OnlyCols fails to compile (TS2315)`;

    it.each([
      ['a scope that names them', { schemas: { enum_globals: all } }, [
        shadows('enum_globals', 'Buffer', buffers), shadows('enum_globals', 'Date', dates),
        shadows('enum_globals', 'Pick', picks)]],
      ['no relation', { schemas: { enum_quiet: all } }, []],
      ['relations that name none of them', { schemas: { enum_quiet_rel: all } }, []],
      ['the top level, over a schema that names them', { schemas: { enum_quiet: all, enum_dated: all },
        unprefixedSchema: 'enum_quiet' }, [shadows('enum_quiet', 'Date', dates), shadows('enum_quiet', 'Pick', picks)]],
      ['the top level, over a schema that declares its own', { schemas: { enum_quiet: all, enum_quiet_rel: all },
        unprefixedSchema: 'enum_quiet' }, [shadows('enum_quiet', 'Pick', picks)]],
      ['the top level, over a schema that names them and declares its own', { schemas: { enum_quiet: all, enum_globals: all },
        unprefixedSchema: 'enum_quiet' }, [shadows('enum_globals', 'Buffer', buffers), shadows('enum_globals', 'Date', dates),
        shadows('enum_globals', 'Pick', picks)]],
    ])('notes each one in %s', async (_, config, notes) => {
      expect(await warningsOf(config)).toEqual(notes);
    });

    it('keeps their output', async () => {
      const { ts: schema, customTypeSourceFiles: files } = await codegen({ schemas: { enum_globals: all } });
      expect(schema).toContain(`export type Date = 'd';`);
      expect(schema).toContain(`kind: Date | null;`);
      expect(files).toEqual({});
    });
  });

  // a domain over an enum whose name has a capital letter, and is no global type the declarations name, gets a
  // placeholder that names it with no import, as Zapatos 6.6.1 wrote it (#444): it fails to compile, and a note says so.
  // Over an array of one named SQL or OnlyCols, Selectable compares that placeholder with the relation's type, not the
  // enum (#1044)
  describe('a domain over an enum with a capital letter, on a grid of shapes (#1044)', () => {
    const shapes: Record<string, (name: string) => string> = {
      scalar: name => `"${name}"`, array: name => `"${name}"[]`, domain: () => 'd', domain_array: () => 'da',
      domain_domain: () => 'dd',
    };
    const grid = ['Mood', 'SQL', 'OnlyCols'].flatMap(name => Object.keys(shapes).map(shape =>
      [name, shape, `grid_${name.toLowerCase()}_${shape}`] as const));
    beforeAll(() => t.pool.query(grid.map(([name, shape, schema]) => `
      CREATE SCHEMA ${schema};
      CREATE TYPE ${schema}."${name}" AS ENUM ('z');
      CREATE DOMAIN ${schema}.d AS ${schema}."${name}";
      CREATE DOMAIN ${schema}.da AS ${schema}."${name}"[];
      CREATE DOMAIN ${schema}.dd AS ${schema}.d;
      CREATE TABLE ${schema}.films (id int PRIMARY KEY, x ${schema}.${shapes[shape](name)});`).join('\n') + `
      -- a placeholder that takes the enum's name, under customTypesTransform my_type
      CREATE SCHEMA grid_self;
      CREATE SCHEMA grid_self_d;
      CREATE TYPE grid_self."Mood" AS ENUM ('z');
      CREATE DOMAIN grid_self_d."Mood" AS grid_self."Mood";
      CREATE TABLE grid_self.films (id int PRIMARY KEY, x grid_self_d."Mood");
      -- a global type the declarations name, which compiles
      CREATE SCHEMA grid_date;
      CREATE TYPE grid_date."Date" AS ENUM ('z');
      CREATE DOMAIN grid_date.d AS grid_date."Date";
      CREATE DOMAIN grid_date.da AS grid_date."Date"[];
      CREATE TABLE grid_date.films (id int PRIMARY KEY, x grid_date.d, xs grid_date.da);
      -- global types the declarations do not name: one that compiles, and a generic one
      CREATE SCHEMA grid_error;
      CREATE TYPE grid_error."Error" AS ENUM ('z');
      CREATE DOMAIN grid_error.d AS grid_error."Error";
      CREATE TABLE grid_error.films (id int PRIMARY KEY, x grid_error.d);
      CREATE SCHEMA grid_map;
      CREATE TYPE grid_map."Map" AS ENUM ('z');
      CREATE DOMAIN grid_map.d AS grid_map."Map";
      CREATE TABLE grid_map.films (id int PRIMARY KEY, x grid_map.d);
      -- a relation that names the enum in a column's type and by a domain over an array of it
      ${['SQL', 'OnlyCols'].map(name => `
      CREATE SCHEMA grid_${name.toLowerCase()}_both;
      CREATE TYPE grid_${name.toLowerCase()}_both."${name}" AS ENUM ('z');
      CREATE DOMAIN grid_${name.toLowerCase()}_both.da AS grid_${name.toLowerCase()}_both."${name}"[];
      CREATE TABLE grid_${name.toLowerCase()}_both.films (id int PRIMARY KEY, x grid_${name.toLowerCase()}_both."${name}",
        y grid_${name.toLowerCase()}_both.da);`).join('')}`));
    afterAll(() => t.pool.query(`DROP SCHEMA ${grid.map(([, , schema]) => schema).join(', ')}, grid_self, grid_self_d, ` +
      'grid_date, grid_error, grid_map, grid_sql_both, grid_onlycols_both CASCADE'));

    const placeholderNote = (schema: string, name: string, placeholder: string, type: string, unprefixed: boolean,
      names = 'zapatos') => {
      const
        any = type.endsWith('[]') ? 'any[]' : 'any',
        self = placeholder === name,
        fix = unprefixed && !self ? `Add import type { ${name} } from '${names}/schema'; inside its declare module.` :
          `Change ${type} there to import('${names}/schema').${unprefixed ? '' : `${schema}.`}${type}.`;
      return `Note: the placeholder ${join('src', names, 'custom', placeholder)}.d.ts names enum "${schema}"."${name}" ` +
        `as ${type} with no import of ${names}/schema, as Zapatos 6.6.1 did: it fails to compile (` +
        (self ? 'TS2456' : 'TS2304, or TS2552 where a type of a close name is in scope') + `), and under skipLibCheck ` +
        `its columns are ${any}${self ? '' : '; where a global type takes that name, it compiles and types them by ' +
          'that type, or fails (TS2314) if that type is generic'}. ${fix}`;
    };
    const enumNote = (schema: string, name: string, what: string, names = 'zapatos') => `Note: enum "${schema}"."${name}" ` +
      `is named ${name} in TypeScript, which ${names}/schema declares in each relation's namespace there, so the ` +
      `relation's type takes its place: ${what}. To type them apart, rename the enum in the database (ALTER TYPE ` +
      `"${schema}"."${name}" RENAME TO ...).`;
    // what the relation's type breaks: in a column's type, and where a domain over an array of it compares its placeholder
    const breaks: Record<string, readonly [string, string]> = {
      SQL: [`its columns are typed by their relation's SQL`, `a column of a domain over an array of it takes its ` +
        `placeholder's type in Selectable, where pg returns a string`],
      OnlyCols: ['its columns fail to compile (TS2314), and under skipLibCheck are any', `a column of a domain over an ` +
        `array of it fails to compile (TS2314), and under skipLibCheck takes its placeholder's type in Selectable once ` +
        `that compiles, where pg returns a string`],
    };

    /** The notes each shape gets: on the enum SQL or OnlyCols, then on the placeholder. */
    const notesOf = (name: string, shape: string, schema: string, unprefixed: boolean, names?: string) => [
      ...!(name in breaks) || shape === 'domain' ? [] :
        [enumNote(schema, name, breaks[name][shape === 'domain_array' ? 1 : 0], names)],
      ...shape === 'domain' ? [placeholderNote(schema, name, 'PgD', name, unprefixed, names)] :
        shape === 'domain_array' ? [placeholderNote(schema, name, 'PgDa', `${name}[]`, unprefixed, names)] : [],
    ];
    it.each(grid.flatMap(([name, shape, schema]) => [
      [`${name}, ${shape}, in its namespace`, { schemas: { [schema]: all } }, notesOf(name, shape, schema, false)],
      [`${name}, ${shape}, at the top level`, { schemas: { [schema]: all }, unprefixedSchema: schema },
        notesOf(name, shape, schema, true)],
      [`${name}, ${shape}, under moduleNames pgcast`, { schemas: { [schema]: all }, moduleNames: 'pgcast' as const },
        notesOf(name, shape, schema, false, 'pgcast')],
    ] as [string, Config, string[]][]))('notes %s', async (_, config, notes) => {
      expect(await warningsOf(config)).toEqual(notes);
    });

    it.each([
      ['in its namespace', {}, false],
      ['at the top level', { unprefixedSchema: 'grid_self' }, true],
    ])('notes a placeholder named as its enum, %s', async (_, scope, unprefixed) => {
      expect(await warningsOf({ schemas: { grid_self: all }, customTypesTransform: 'my_type', ...scope }))
        .toContain(placeholderNote('grid_self', 'Mood', 'Mood', 'Mood', unprefixed));
    });

    it.each([{}, { unprefixedSchema: 'grid_date' }])('leaves one named as a global type the declarations name, %o',
      async scope => {
        expect(await warningsOf({ schemas: { grid_date: all }, ...scope })).toEqual([]);
      });

    // the placeholder as the note's fix writes it
    const fixedPlaceholder = (text: string, schema: string, placeholder: string, type: string, unprefixed: boolean) => {
      const enumName = type.replace(/\[\]$/, '');
      return unprefixed && placeholder !== enumName ?
        text.replace(/(\n {2}export type)/, `\n  import type { ${enumName} } from 'zapatos/schema';$1`) :
        text.replace(`= ${type};`, `= import('zapatos/schema').${unprefixed ? '' : `${schema}.`}${type};`);
    };

    // a global type the declarations do not name, as the generator cannot see them all (DOM types): one that compiles
    // types the column by itself, a generic one fails; the note's fix types both by the labels
    it.each([
      ['Error', [], `new Error('z')`],
      ['Map', [`custom.d.ts TS2314 Generic type 'Map<K, V>' requires 2 type argument(s).`], undefined],
    ] as const)('notes one named as a global type the declarations do not name, %s', async (name, errors, global) => {
      const
        schema = `grid_${name.toLowerCase()}`,
        config: Config = { schemas: { [schema]: all } },
        probe = (accepted: string, refused: string) => `
          import type * as s from 'zapatos/schema';
          export const ok: s.${schema}.films.Selectable['x'] = ${accepted};
          // @ts-expect-error the other type
          export const ko: s.${schema}.films.Selectable['x'] = ${refused};`,
        { customTypeSourceFiles: files } = await codegen(config);
      expect(await warningsOf(config)).toEqual([placeholderNote(schema, name, 'PgD', name, false)]);
      expect(await probeErrors(config, global === undefined ? '' : probe(global, `'z'`))).toEqual(errors);
      expect(await probeErrors(config, probe(`'z'`, `'y'`), {},
        { PgD: fixedPlaceholder(files.PgD, schema, 'PgD', name, false) })).toEqual([]);
    });

    // both apply in a relation: the enum in a column's type, and a domain over an array of it, the two texts joined
    it.each(['SQL', 'OnlyCols'])('notes %s in a column\'s type and by a domain over an array of it', async name => {
      const schema = `grid_${name.toLowerCase()}_both`;
      expect(await warningsOf({ schemas: { [schema]: all } })).toEqual([
        enumNote(schema, name, `${breaks[name][0]}; ${breaks[name][1]}`),
        placeholderNote(schema, name, 'PgDa', `${name}[]`, false),
      ]);
    });

    // on disk: one as generated, whitespace aside, is noted; an edited one is the user's
    it('notes it on disk as generated, whitespace aside, and not once edited', async () => {
      const outDir = mkdtempSync(join(projects, 'pgcast-capitalised-'));
      try {
        const warnings: string[] = [];
        const config = { schemas: { grid_mood_domain: all, grid_mood_domain_array: all }, ...quiet,
          warningListener: (s: string) => warnings.push(s), db: db(), outDir };
        await generate(config);
        const folder = join(outDir, 'zapatos/custom');
        const fresh = readFileSync(join(folder, 'PgD.d.ts'), 'utf8');
        expect(warnings.filter(w => w.includes('with no import of'))).toEqual([
          placeholderNote('grid_mood_domain', 'Mood', 'PgD', 'Mood', false).replace(join('src', 'zapatos'), join(outDir, 'zapatos')),
          placeholderNote('grid_mood_domain_array', 'Mood', 'PgDa', 'Mood[]', false).replace(join('src', 'zapatos'), join(outDir, 'zapatos')),
        ]);
        writeFileSync(join(folder, 'PgD.d.ts'), fresh.replace(/\n/g, '\r\n'));
        writeFileSync(join(folder, 'PgDa.d.ts'), readFileSync(join(folder, 'PgDa.d.ts'), 'utf8')
          .replace('PgDa = Mood[];', `PgDa = import('zapatos/schema').grid_mood_domain_array.Mood[];`));
        warnings.length = 0;
        await generate(config);
        expect(warnings.filter(w => w.includes('with no import of'))).toEqual([
          placeholderNote('grid_mood_domain', 'Mood', 'PgD', 'Mood', false).replace(join('src', 'zapatos'), join(outDir, 'zapatos')),
        ]);
        expect(readFileSync(join(folder, 'PgD.d.ts'), 'utf8')).toBe(fresh.replace(/\n/g, '\r\n'));
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    });

    // as the note says; the fix it gives compiles and types the column by its labels
    it.each([
      ['grid_mood_domain', 'PgD', 'Mood', false],
      ['grid_mood_domain', 'PgD', 'Mood', true],
      ['grid_mood_domain_array', 'PgDa', 'Mood[]', false],
      ['grid_mood_domain_array', 'PgDa', 'Mood[]', true],
      ['grid_sql_domain', 'PgD', 'SQL', false],
      ['grid_sql_domain', 'PgD', 'SQL', true],
      ['grid_sql_domain_array', 'PgDa', 'SQL[]', false],
      ['grid_sql_domain_array', 'PgDa', 'SQL[]', true],
      ['grid_self', 'Mood', 'Mood', false],
      ['grid_self', 'Mood', 'Mood', true],
    ] as const)('%s fails to compile, and compiles as the note says, at the top level %s', async (schema, placeholder, type,
      unprefixed) => {
      const
        config: Config = { schemas: { [schema]: all }, ...unprefixed ? { unprefixedSchema: schema } : {},
          ...schema === 'grid_self' ? { customTypesTransform: 'my_type' as const } : {} },
        table = unprefixed ? 's.films' : `s.${schema}.films`,
        array = type.endsWith('[]'),
        probe = (refused: string) => `
          import type * as s from 'zapatos/schema';
          export const ok: ${table}.JSONSelectable['x'] = ${array ? `['z']` : `'z'`};
          ${refused} not a label
          export const ko: ${table}.JSONSelectable['x'] = ${array ? `['y']` : `'y'`};` + (array ? `
          // @ts-expect-error any[], or the labels', not any
          export const one: ${table}.JSONSelectable['x'] = 1;` : ''),
        { customTypeSourceFiles: files } = await codegen(config),
        enumName = type.replace(/\[\]$/, ''),
        fixed = fixedPlaceholder(files[placeholder], schema, placeholder, type, unprefixed);
      expect(files[placeholder]).toContain(`export type ${placeholder} = ${type};`);
      for (const skipLibCheck of [false, true]) {
        expect.soft(await probeErrors(config, probe('//'), { skipLibCheck })).toEqual(skipLibCheck ? [] :
          [placeholder === enumName ? `custom.d.ts TS2456 Type alias '${enumName}' circularly references itself.` :
            `custom.d.ts TS2304 Cannot find name '${enumName}'.`]);
        expect.soft(await probeErrors(config, probe('// @ts-expect-error'), { skipLibCheck },
          { [placeholder]: fixed })).toEqual([]);
      }
    });

    // pg returns an array of an enum as its text: Selectable is a string, but where the relation's SQL takes the
    // enum's place, the placeholder's type, once it compiles
    it.each([
      ['grid_mood_domain_array', 'Mood', `'{z}'`, `['z']`],
      ['grid_sql_domain_array', 'SQL', `['z']`, `'{z}'`],
    ])('%s selects its placeholder as the note says', async (schema, name, accepted, refused) => {
      const
        config: Config = { schemas: { [schema]: all }, unprefixedSchema: schema },
        { customTypeSourceFiles: files } = await codegen(config),
        fixed = files.PgDa.replace(/(\n {2}export type)/, `\n  import type { ${name} } from 'zapatos/schema';$1`);
      expect(await probeErrors(config, `
        import type * as s from 'zapatos/schema';
        export const ok: s.films.Selectable['x'] = ${accepted};
        // @ts-expect-error the other type
        export const ko: s.films.Selectable['x'] = ${refused};`, {}, { PgDa: fixed })).toEqual([]);
    });

    // where the relation's OnlyCols takes the enum's place, the column fails to compile; under skipLibCheck Selectable
    // is a string while the placeholder fails too, and the placeholder's type once it compiles
    it.each([false, true])('grid_onlycols_domain_array selects as the note says, at the top level %s', async unprefixed => {
      const
        schema = 'grid_onlycols_domain_array',
        config: Config = { schemas: { [schema]: all }, ...unprefixed ? { unprefixedSchema: schema } : {} },
        table = unprefixed ? 's.films' : `s.${schema}.films`,
        probe = (accepted: string, refused: string) => `
          import type * as s from 'zapatos/schema';
          export const ok: ${table}.Selectable['x'] = ${accepted};
          // @ts-expect-error the other type
          export const ko: ${table}.Selectable['x'] = ${refused};`,
        { customTypeSourceFiles: files } = await codegen(config),
        fixed = { PgDa: fixedPlaceholder(files.PgDa, schema, 'PgDa', 'OnlyCols[]', unprefixed) };
      expect(await probeErrors(config, probe(`['z']`, `'{z}'`), {}, fixed)).toEqual(
        [`schema.d.ts TS2314 Generic type 'OnlyCols' requires 1 type argument(s).`]);
      expect(await probeErrors(config, probe(`'{z}'`, `['z']`), { skipLibCheck: true })).toEqual([]);
      expect(await probeErrors(config, probe(`['z']`, `'{z}'`), { skipLibCheck: true }, fixed)).toEqual([]);
    });
  });

  // a namespace named db or c, a relation's or a schema's, conflicts with zapatos/schema's import of that name at the
  // top level (TS2440), and hides it in a schema's namespace (TS2694, or TS2724 beside a close name), where each
  // relation names db, and those whose columns a placeholder types, c, whose types take the place of the placeholders
  // of their names; as since Zapatos 6.6.1. The output stays as it was, with a note (#1048)
  describe('a relation or a schema named as an import of the declarations (#1048)', () => {
    const kinds = {
      table: (schema: string, name: string) => `CREATE TABLE ${schema}.${name} (id int)`,
      view: (schema: string, name: string) => `CREATE VIEW ${schema}.${name} AS SELECT 1 AS id`,
      mview: (schema: string, name: string) => `CREATE MATERIALIZED VIEW ${schema}.${name} AS SELECT 1 AS id`,
      fdw: (schema: string, name: string) => `CREATE FOREIGN TABLE ${schema}.${name} (id int) SERVER fixture_files ` +
        `OPTIONS (filename '/dev/null')`,
    };
    const alter = { table: 'TABLE', view: 'VIEW', mview: 'MATERIALIZED VIEW', fdw: 'FOREIGN TABLE' } as const;
    beforeAll(() => t.pool.query(`
      CREATE SCHEMA imp_types;
      CREATE DOMAIN imp_types.label AS text;
      CREATE DOMAIN imp_types."Table" AS text;
      CREATE DOMAIN imp_types."OnlyCols" AS text;
      CREATE SCHEMA imp_other;
      CREATE TABLE imp_other.tags (v imp_types.label);
      ${Object.entries(kinds).map(([kind, create]) => `
      CREATE SCHEMA imp_${kind};
      ${create(`imp_${kind}`, 'db')}; ${create(`imp_${kind}`, 'c')};
      CREATE TABLE imp_${kind}.films (id int, released timestamptz);
      CREATE TABLE imp_${kind}.tags (v imp_types.label);`).join('')}
      CREATE SCHEMA db;
      CREATE TABLE db.films (id int);
      CREATE SCHEMA c;
      CREATE TABLE c.films (id int);
      CREATE TABLE c.tags (v imp_types.label);
      -- c. in a JSDoc and in column names, which name no import
      CREATE SCHEMA imp_text;
      CREATE TABLE imp_text.c (id int);
      CREATE TABLE imp_text.films ("c.x" int, "'" int, "/*" int, released timestamptz);
      COMMENT ON COLUMN imp_text.films.released IS 'as c.films keeps it';
      CREATE TABLE imp_text.tags (v imp_types.label);
      -- placeholders named as a type of the relation c, or close to one
      CREATE SCHEMA imp_named;
      CREATE TABLE imp_named.c (id int);
      CREATE TABLE imp_named.films (id int, v imp_types."Table");
      CREATE TABLE imp_named.tags (v imp_types.label);
      CREATE TABLE imp_named.lists (v imp_types."OnlyCols");
      -- names the declarations use unqualified that a namespace does not hide: the global Symbol, a value; the types
      -- Pick and Date; and the namespace every, which a relation's merges with
      CREATE SCHEMA imp_names;
      CREATE TYPE imp_names.mood AS ENUM ('ok');
      CREATE TABLE imp_names."Symbol" (id int);
      CREATE TABLE imp_names."Pick" (id int);
      CREATE TABLE imp_names."Date" (id int, released date);
      CREATE TABLE imp_names.every (id int);
      CREATE TABLE imp_names.films (id int, released timestamptz, m imp_names.mood);
      CREATE SCHEMA "Symbol";
      CREATE TABLE "Symbol".films (id int);
      CREATE SCHEMA every;
      CREATE TABLE every.films (id int);
    `));
    afterAll(() => t.pool.query(
      'DROP SCHEMA imp_types, imp_other, imp_table, imp_view, imp_mview, imp_fdw, db, c, imp_text, imp_named, ' +
      'imp_names, "Symbol", every CASCADE'));

    const
      modules = { db: 'db', c: 'custom' } as const,
      closeName = 'TS2694, or TS2724 where a type of a close name is in scope',
      relationFix = (kind: keyof typeof alter, label: string) => `To type them, rename the relation in the database ` +
        `(ALTER ${alter[kind]} ${label} RENAME TO ...), or add it to its schema's exclude.`,
      schemaFix = (schema: string) => `To type them, rename the schema in the database (ALTER SCHEMA "${schema}" ` +
        `RENAME TO ...), or leave it out of schemas.`,
      atTopLevel = (what: string, name: 'db' | 'c', fix: string, names = 'zapatos') => `Note: ${what} is named ${name} ` +
        `in TypeScript, as ${names}/schema imports ${names}/${modules[name]} at its top level, so the two clash: the ` +
        `declarations fail to compile (TS2440), and under skipLibCheck the shortcuts type each row as {} and check no ` +
        `condition. ${fix}`,
      hides = (schema: string, name: 'db' | 'c', names: string) => `Note: relation "${schema}"."${name}" is named ` +
        `${name} in TypeScript, so in the namespace of schema "${schema}" it hides ${names}/schema's import of ` +
        `${names}/${modules[name]} as ${name}`,
      inNamespace = (schema: string, name: 'db' | 'c', fix: string, names = 'zapatos', codes = closeName,
        typed = '') => `${hides(schema, name, names)}: the declarations fail to compile (${name === 'db' ? 'TS2694' :
        codes}), and under skipLibCheck ` + (name === 'db' ? `the columns of the relations there are any in Whereable, ` +
          `Insertable and Updatable, and where a type of ${names}/db types them in Selectable and JSONSelectable` :
          `the columns there typed by a placeholder are any${typed && `, but those typed by ${typed}, typed by c's ` +
          `type of that name`}`) + `. ${fix}`,
      typedByOwnTypes = (schema: string, typed: string, fix: string, names = 'zapatos') => `${hides(schema, 'c', names)}, ` +
        `so its own type takes the place of each placeholder of its name: the columns there typed by ${typed} are ` +
        `typed by c's type of that name. ${fix}`,
      namedFix = relationFix('table', '"imp_named"."c"'),
      myType = { customTypesTransform: 'my_type' } as const,
      grid = Object.keys(kinds).flatMap(kindName => {
        const
          kind = kindName as keyof typeof alter,
          schema = `imp_${kind}`,
          relation = (name: string) => `relation "${schema}"."${name}"`,
          fix = (name: string) => relationFix(kind, `"${schema}"."${name}"`);
        return [
          [`${kind} db at the top level`, { schemas: { [schema]: only('db', 'films') }, unprefixedSchema: schema },
            [atTopLevel(relation('db'), 'db', fix('db'))], 'TS2440'],
          [`${kind} db at the top level, under moduleNames pgcast`, { schemas: { [schema]: only('db', 'films') },
            unprefixedSchema: schema, moduleNames: 'pgcast' }, [atTopLevel(relation('db'), 'db', fix('db'), 'pgcast')],
            'TS2440'],
          [`${kind} db at the top level, with custom types`, { schemas: { [schema]: only('db', 'tags') },
            unprefixedSchema: schema }, [atTopLevel(relation('db'), 'db', fix('db'))], 'TS2440'],
          [`${kind} c at the top level, with no custom types`, { schemas: { [schema]: only('c', 'films') },
            unprefixedSchema: schema }, [], null],
          [`${kind} c at the top level, with custom types`, { schemas: { [schema]: only('c', 'tags') },
            unprefixedSchema: schema }, [atTopLevel(relation('c'), 'c', fix('c'))], 'TS2440'],
          [`${kind} c at the top level, with custom types in another schema`, { schemas: { [schema]: only('c', 'films'),
            imp_other: all }, unprefixedSchema: schema }, [atTopLevel(relation('c'), 'c', fix('c'))], 'TS2440'],
          [`${kind} db in its namespace`, { schemas: { [schema]: only('db', 'films') } },
            [inNamespace(schema, 'db', fix('db'))], 'TS2694'],
          [`${kind} db in its namespace, under moduleNames pgcast`, { schemas: { [schema]: only('db', 'films') },
            moduleNames: 'pgcast' }, [inNamespace(schema, 'db', fix('db'), 'pgcast')], 'TS2694'],
          [`${kind} c in its namespace, with no custom types`, { schemas: { [schema]: only('c', 'films') } }, [], null],
          [`${kind} c in its namespace, with custom types there`, { schemas: { [schema]: only('c', 'tags') } },
            [inNamespace(schema, 'c', fix('c'))], 'TS2694'],
          [`${kind} c in its namespace, with custom types there, under moduleNames pgcast`,
            { schemas: { [schema]: only('c', 'tags') }, moduleNames: 'pgcast' },
            [inNamespace(schema, 'c', fix('c'), 'pgcast')], 'TS2694'],
          [`${kind} c in its namespace, with custom types in another schema only`,
            { schemas: { [schema]: only('c', 'films'), imp_other: all } }, [], null],
          [`${kind} db and c excluded`, { schemas: { [schema]: { include: '*', exclude: ['db', 'c'] } } }, [], null],
        ] as [string, Config, string[], string | null][];
      });

    it.each([
      ...grid,
      ['a schema db', { schemas: { db: all } }, [atTopLevel('schema "db"', 'db', schemaFix('db'))], 'TS2440'],
      ['a schema db, under moduleNames pgcast', { schemas: { db: all }, moduleNames: 'pgcast' },
        [atTopLevel('schema "db"', 'db', schemaFix('db'), 'pgcast')], 'TS2440'],
      ['a schema db as unprefixedSchema', { schemas: { db: all }, unprefixedSchema: 'db' },
        [atTopLevel('schema "db"', 'db', schemaFix('db'))], 'TS2440'],
      ['a schema c, with no custom types', { schemas: { c: only('films') } }, [], null],
      ['a schema c, with custom types', { schemas: { c: all } }, [atTopLevel('schema "c"', 'c', schemaFix('c'))],
        'TS2440'],
      ['a schema c, with custom types in another schema', { schemas: { c: only('films'), imp_other: all } },
        [atTopLevel('schema "c"', 'c', schemaFix('c'))], 'TS2440'],
      ['a schema c as unprefixedSchema, with custom types', { schemas: { c: all }, unprefixedSchema: 'c' },
        [atTopLevel('schema "c"', 'c', schemaFix('c'))], 'TS2440'],
      ['c in its namespace, with c. in a JSDoc and in column names', { schemas: { imp_text: only('c', 'films') } }, [],
        null],
      ['c in its namespace, with c. in a JSDoc and in column names, and custom types there',
        { schemas: { imp_text: all } }, [inNamespace('imp_text', 'c', relationFix('table', '"imp_text"."c"'))], 'TS2694'],
      ['c in its namespace, beside a placeholder named close to one of its types', { schemas: { imp_named:
        only('c', 'films') } }, [inNamespace('imp_named', 'c', namedFix)], 'TS2724'],
      ['c in its namespace, beside a placeholder named as one of its types', { schemas: { imp_named:
        only('c', 'films') }, ...myType }, [typedByOwnTypes('imp_named', 'Table', namedFix)], null],
      ['c in its namespace, beside a placeholder named as one of its types, under moduleNames pgcast', { schemas: {
        imp_named: only('c', 'films') }, ...myType, moduleNames: 'pgcast' },
        [typedByOwnTypes('imp_named', 'Table', namedFix, 'pgcast')], null],
      ['c in its namespace, beside placeholders named as one of its types and not', { schemas: { imp_named:
        only('c', 'films', 'tags') }, ...myType }, [inNamespace('imp_named', 'c', namedFix, 'zapatos', closeName,
        'Table')], 'TS2694'],
      ['c in its namespace, beside a placeholder named as its generic OnlyCols', { schemas: { imp_named:
        only('c', 'lists') }, ...myType }, [inNamespace('imp_named', 'c', namedFix, 'zapatos',
        'TS2314 for a placeholder named OnlyCols')], 'TS2314'],
      ['other names at the top level', { schemas: { imp_names: all }, unprefixedSchema: 'imp_names' }, [], null],
      ['other names in their namespace', { schemas: { imp_names: all } }, [], null],
      ['schemas Symbol and every', { schemas: { imp_names: only('films'), Symbol: all, every: all },
        unprefixedSchema: 'imp_names' }, [], null],
    ] as [string, Config, string[], string | null][])('%s', async (_, config, notes, code) => {
      expect.soft(await warningsOf(config)).toEqual(notes);
      const codes = new Set((await probeErrors(config, '', { skipLibCheck: false })).map(error => error.split(' ')[1]));
      if (code === null) expect(codes).toEqual(new Set());
      else expect(codes).toContain(code);
    });

    // what the notes say of skipLibCheck
    it.each([
      ['a relation at the top level', { schemas: { imp_table: only('db', 'films') }, unprefixedSchema: 'imp_table' },
        `expectTypeOf(await db.selectOne('films', db.all).run(pool)).toEqualTypeOf<{} | undefined>();
        await db.select('films', { nope: 1 }).run(pool);`],
      ['a schema', { schemas: { db: all } },
        `expectTypeOf(await db.selectOne('db.films', db.all).run(pool)).toEqualTypeOf<{} | undefined>();
        await db.select('db.films', { nope: 1 }).run(pool);`],
      ['a relation db in its namespace', { schemas: { imp_table: only('db', 'films') } },
        `expectTypeOf<s.imp_table.films.Whereable['id']>().toBeAny();
        expectTypeOf<s.imp_table.films.Insertable['id']>().toBeAny();
        expectTypeOf<s.imp_table.films.Updatable['id']>().toBeAny();
        expectTypeOf<s.imp_table.films.Selectable['id']>().toEqualTypeOf<number | null>();
        expectTypeOf<s.imp_table.films.Selectable['released']>().toEqualTypeOf<Date | null>();
        expectTypeOf<s.imp_table.films.JSONSelectable['released']>().toBeAny();`],
      ['a relation c in its namespace', { schemas: { imp_table: only('c', 'tags') } },
        `expectTypeOf<s.imp_table.tags.Selectable['v']>().toBeAny();
        expectTypeOf<s.imp_table.tags.Whereable['v']>().toBeAny();`],
      ['a relation c beside a placeholder named close to one of its types', { schemas: { imp_named:
        only('c', 'films') } }, `expectTypeOf<s.imp_named.films.Selectable['v']>().toBeAny();`],
      ['a relation c beside placeholders named as one of its types and not', { schemas: { imp_named:
        only('c', 'films', 'tags') }, ...myType },
        `expectTypeOf<s.imp_named.films.Selectable['v']>().toEqualTypeOf<'imp_named.c' | null>();
        expectTypeOf<s.imp_named.films.Whereable['v']>().toEqualTypeOf<db.WhereableValue<'imp_named.c'> | undefined>();
        expectTypeOf<s.imp_named.tags.Selectable['v']>().toBeAny();`],
      ['a relation c beside a placeholder named as its generic OnlyCols', { schemas: { imp_named:
        only('c', 'lists') }, ...myType }, `expectTypeOf<s.imp_named.lists.Selectable['v']>().toBeAny();`],
    ] as [string, Config, string][])('types %s as its note says under skipLibCheck', async (_, config, body) => {
      expect(await probeErrors(config, `
        import * as db from 'zapatos/db';
        ${body.includes('s.') ? `import type * as s from 'zapatos/schema';` : ''}
        import { expectTypeOf } from 'expect-type';
        declare const pool: db.Queryable;
        export const probe = async () => {
          ${body}
        };`, { skipLibCheck: true })).toEqual([]);
    });

  });

  it('holds no orphan file', () => {
    const expected = variants.flatMap(([name]) =>
      withoutCustomTypes.includes(name) ? [`${name}.d.ts`] : [`${name}.custom.d.ts`, `${name}.d.ts`]);
    expect(readdirSync(snapshotPath).sort()).toEqual(expected.sort());
  });
});

describe('surprises, frozen as they are', () => {
  it('drops COMMENT ON of tables, views, schemas and types', async () => {
    const { ts: schema } = await codegen(main);
    for (const comment of [
      'People who can sign in', 'Users not currently sad', 'Balances per owner, refreshed on demand',
      'Second application schema', 'How a user feels', 'Case-insensitive e-mail address',
    ]) expect(schema).not.toContain(comment);
  });

  it('src/db type-checks against the stub schema of src/typings, and against a generated one', () => {
    // test/generated/tsconfig.json, with 'zapatos/db' read from the sources instead of their declarations; upsert()
    // gave TS7053 and TS2345 here until its options were read through callerValue() (#550, #552)
    const root = fileURLToPath(new URL('../..', import.meta.url));
    const configPath = join(generatedDir, 'tsconfig.json');
    const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
    const { options, fileNames } = ts.parseJsonConfigFileContent(config, ts.sys, generatedDir);
    const program = ts.createProgram(fileNames, { ...options, paths: { 'zapatos/db': [join(root, 'src/db')] } });
    const errors = ts.getPreEmitDiagnostics(program).map(d => `${relative(root, d.file!.fileName)} TS${d.code}`);
    expect([...new Set(errors)]).toEqual([]);
  });
});

it.each([
  { id: 1, seats: 1, code: '23505', constraint: 'bookings_first_pkey' },
  { id: 2, seats: 0, code: '23514', constraint: 'seats_positive' },
])('reports the partition for $code on a write through bookings', async ({ id, seats, code, constraint }) => {
  await t.client.query('INSERT INTO cinema.bookings (id, seats) VALUES (1, 1)');
  await expect(t.client.query('INSERT INTO cinema.bookings (id, seats) VALUES ($1, $2)', [id, seats]))
    .rejects.toMatchObject({ code, table: 'bookings_first', constraint });
});

describe('UniqueIndex', () => {
  it("lists only the table's own unique indexes, in Constraint", async () => {
    const { ts: schema } = await codegen({ ...main, constraintNames: true });
    // shared_name_idx is unique on extra.articles, and a plain index on public.transfers
    const constraintOf = (table: string) => /export type Constraint = ([^;]*);/.exec(tableBlock(schema, table))![1].split(' | ');
    expect(constraintOf('articles')).toContain("'shared_name_idx'");
    expect(constraintOf('transfers')).not.toContain("'shared_name_idx'");
    expect(tableBlock(schema, 'articles')).toContain("export type UniqueIndex = 'articles_pkey';");
  });

  it('keeps a name that unique constraints of two schemas share, for each', async () => {
    // tsForConfig() reads through its own connection: the schemas are committed, then dropped
    await t.pool.query(`
      CREATE SCHEMA shared_a; CREATE SCHEMA shared_b; CREATE SCHEMA shared_c;
      CREATE TABLE shared_a.items_a (k int, CONSTRAINT shared_key UNIQUE (k));
      CREATE TABLE shared_b.items_b (k int, CONSTRAINT shared_key UNIQUE (k));
      CREATE TABLE shared_c.items_c (k int);
      CREATE INDEX shared_key ON shared_c.items_c (k);`);
    try {
      const { ts: schema } = await codegen({ schemas: { shared_a: all, shared_b: all, shared_c: all } });
      expect(tableBlock(schema, 'items_a')).toContain(`export type UniqueIndex = 'shared_key';`);
      expect(tableBlock(schema, 'items_b')).toContain(`export type UniqueIndex = 'shared_key';`);
      expect(tableBlock(schema, 'items_c')).toContain('export type UniqueIndex = never;');  // a plain index
    } finally {
      await t.pool.query('DROP SCHEMA shared_a, shared_b, shared_c CASCADE');
    }
  });

  it("gives a partition in another schema than its parent's the unique indexes the catalog gives it", async () => {
    await t.pool.query(`
      CREATE SCHEMA part_a; CREATE SCHEMA part_b;
      CREATE TABLE part_a.events (id int, k int, CONSTRAINT events_k_key UNIQUE (k, id)) PARTITION BY RANGE (id);
      CREATE TABLE part_b.events_1 PARTITION OF part_a.events FOR VALUES FROM (0) TO (100);
      CREATE TABLE part_b.events_2 (id int, k int);
      CREATE UNIQUE INDEX events_2_own ON part_b.events_2 (k, id);
      ALTER TABLE part_a.events ATTACH PARTITION part_b.events_2 FOR VALUES FROM (100) TO (200);
      CREATE TABLE part_b.events_3 (id int, k int);
      CREATE UNIQUE INDEX events_k_key ON part_b.events_3 (k, id);  -- the parent's name, in the partition's schema
      ALTER TABLE part_a.events ATTACH PARTITION part_b.events_3 FOR VALUES FROM (200) TO (300);`);
    try {
      const schemas = { part_a: all, part_b: all };
      const { ts: schema } = await codegen({ schemas, constraintNames: true });
      const { rows } = await t.pool.query<{ relname: string; names: string[] }>(`
        SELECT c.relname, coalesce(array_agg(i.relname::text ORDER BY i.relname) FILTER (WHERE i.oid IS NOT NULL), '{}') AS names
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_index x ON x.indrelid = c.oid AND x.indisunique
        LEFT JOIN pg_class i ON i.oid = x.indexrelid
        WHERE n.nspname IN ('part_a', 'part_b') AND c.relkind IN ('r', 'p')
        GROUP BY c.relname`);
      const fromCatalog = Object.fromEntries(rows.map(r => [r.relname, r.names.map(n => `'${n}'`).join(' | ') || 'never']));
      // the names of UniqueIndex, then those Constraint adds: here, each a unique index
      const names = (block: string) => [/export type UniqueIndex = (.*);/, /export type Constraint = (.*);/]
        .flatMap(re => re.exec(block)![1].split(' | ')).filter(name => name !== 'UniqueIndex' && name !== 'never').sort();
      const generated = Object.fromEntries(rows.map(r => [r.relname, names(tableBlock(schema, r.relname)).join(' | ') || 'never']));
      expect(generated).toEqual(fromCatalog);
      expect(fromCatalog).toEqual({
        events: "'events_k_key'",
        events_1: "'events_1_k_id_key'",
        // attached: its own unique index, and the one Postgres adds for the parent's constraint
        events_2: "'events_2_k_id_key' | 'events_2_own'",
        events_3: "'events_3_k_id_key' | 'events_k_key'",
      });
      const { ts: defaults } = await codegen({ schemas });
      expect(tableBlock(defaults, 'events_2')).toContain("UniqueIndex = 'events_2_k_id_key';");
      expect(tableBlock(defaults, 'events_3')).toContain("UniqueIndex = 'events_3_k_id_key';");
    } finally {
      await t.pool.query('DROP SCHEMA part_a, part_b CASCADE');
    }
  });
});

describe('UniqueIndex and ON CONFLICT ON CONSTRAINT', () => {
  // a schema of its own, committed to this file's database: no other test configures it
  let version = 0;
  beforeAll(async () => {
    ({ rows: [{ version }] } = await t.pool.query("SELECT current_setting('server_version_num')::int AS version"));
    await t.pool.query(`
      CREATE SCHEMA arb;
      CREATE TABLE arb.items (
        id int PRIMARY KEY, sku text, code text, slug text, title text, a int, b int,
        deleted boolean NOT NULL DEFAULT false, during int4range,
        CONSTRAINT items_sku_key UNIQUE (sku),
        CONSTRAINT items_ab_key UNIQUE (a, b) DEFERRABLE,
        CONSTRAINT items_during_excl EXCLUDE USING gist (during WITH &&));
      CREATE UNIQUE INDEX items_code_idx ON arb.items (code);
      CREATE UNIQUE INDEX items_slug_live_idx ON arb.items (slug) WHERE NOT deleted;
      CREATE UNIQUE INDEX items_title_lower_idx ON arb.items (lower(title));
      -- a foreign key's conindid is items_pkey, of another table
      CREATE TABLE arb.item_notes (item_id int REFERENCES arb.items, note text);
      CREATE TABLE arb.renamed (id int, CONSTRAINT renamed_old_key UNIQUE (id));
      ALTER INDEX arb.renamed_old_key RENAME TO renamed_new_key;  -- the constraint takes the new name
      CREATE TABLE arb.parts (id int, k int, CONSTRAINT parts_id_k_key UNIQUE (id, k)) PARTITION BY LIST (k);
      CREATE TABLE arb.parts_1 PARTITION OF arb.parts FOR VALUES IN (1);
      -- the documented way to build a partitioned table's constraint: invalid until each partition's index is attached
      CREATE TABLE arb.halves (id int, k int) PARTITION BY LIST (k);
      CREATE TABLE arb.halves_1 PARTITION OF arb.halves FOR VALUES IN (1);
      ALTER TABLE ONLY arb.halves ADD CONSTRAINT halves_id_k_key UNIQUE (id, k);
      CREATE TABLE arb.dupes (id int);
      INSERT INTO arb.dupes VALUES (1), (1);
      CREATE MATERIALIZED VIEW arb.item_counts AS SELECT 1 AS id;
      CREATE UNIQUE INDEX item_counts_id_key ON arb.item_counts (id);` +
      (version >= 150000 ? `CREATE TABLE arb.nnd (id int, CONSTRAINT nnd_id_key UNIQUE NULLS NOT DISTINCT (id));` : '') +
      // an exclusion constraint to Postgres, whose index is unique: range columns, so no btree_gist
      (version >= 180000 ? `
        CREATE TABLE arb.spans (id int4range, valid daterange, PRIMARY KEY (id, valid WITHOUT OVERLAPS));
        CREATE TABLE arb.deferred_spans (id int4range, valid daterange, PRIMARY KEY (id, valid WITHOUT OVERLAPS) DEFERRABLE);` : ''));
    // a failed CREATE UNIQUE INDEX CONCURRENTLY leaves its index behind, invalid; outside a transaction block
    await t.pool.query('CREATE UNIQUE INDEX CONCURRENTLY dupes_id_idx ON arb.dupes (id)')
      .then(() => { throw new Error('dupes_id_idx was built'); }, (e: pg.DatabaseError) => { if (e.code !== '23505') throw e; });
  });
  afterAll(() => t.pool.query('DROP SCHEMA arb CASCADE'));

  const arb = { schemas: { arb: all }, schemaJSDoc: false };
  /** Each relation's `UniqueIndex`, as written: a relation's namespace starts with its `Table`, a schema's doesn't. */
  const uniqueIndexes = async (config: Config) => {
    const { ts: schema } = await codegen(config);
    return Object.fromEntries([...schema.matchAll(
      /export namespace (\w+) \{\s*export type Table = [^;]*;[^]*?export type UniqueIndex = ([^;]*);/g)]
      .map(([, rel, type]) => [rel, type]));
  };
  /** Relations available from Postgres 15 and 18, and their `UniqueIndex` types. */
  const gated = (nnd: string, spans: string, deferred_spans: string) => ({
    ...version >= 150000 ? { nnd } : {},
    ...version >= 180000 ? { spans, deferred_spans } : {},
  });

  it('lists only the non-deferrable UNIQUE and PRIMARY KEY constraints', async () => {
    expect(await uniqueIndexes(arb)).toEqual({
      dupes: 'never',
      halves: 'never',
      halves_1: 'never',
      item_counts: 'never',
      item_notes: 'never',
      items: "'items_pkey' | 'items_sku_key'",
      parts: "'parts_id_k_key'",
      parts_1: "'parts_1_id_k_key'",
      renamed: "'renamed_new_key'",
      ...gated("'nnd_id_key'", 'never', 'never'),
    });
  });

  it('keeps each name that ON CONFLICT ON CONSTRAINT takes, and only them, as Postgres answers', async () => {
    const answers: Record<string, string | null> = {}, nothing: Record<string, string | null> = {};
    // every unique index, as the catalog lists them
    const { rows: indexes } = await t.pool.query<{ relation: string; names: string[] }>(`
      SELECT r.relname AS relation, array_agg(i.relname::text ORDER BY i.relname) AS names
      FROM pg_class r JOIN pg_namespace n ON n.oid = r.relnamespace
      JOIN pg_index x ON x.indrelid = r.oid AND x.indisunique
      JOIN pg_class i ON i.oid = x.indexrelid
      WHERE n.nspname = 'arb' GROUP BY r.relname`);
    // a row, since Postgres refuses a deferrable arbiter only once it inserts one
    const span = "(id, valid) VALUES ('[1,2)', '[2026-01-01,2026-02-01)')";
    const rows: Record<string, string> = {
      parts: '(id, k) VALUES (1, 1)', parts_1: '(id, k) VALUES (1, 1)', halves: '(id, k) VALUES (1, 1)',
      spans: span, deferred_spans: span,
    };
    for (const { relation: rel, names } of indexes) {
      for (const name of names) {
        for (const [into, action] of [[answers, 'DO UPDATE SET id = EXCLUDED.id'], [nothing, 'DO NOTHING']] as const) {
          await t.client.query('SAVEPOINT arbiter');
          try {
            await t.client.query(`INSERT INTO arb.${rel} ${rows[rel] ?? '(id) VALUES (1)'} ON CONFLICT ON CONSTRAINT ${name} ${action}`);
            into[name] = null;
          } catch (e) {
            into[name] = (e as pg.DatabaseError).code!;
          }
          await t.client.query('ROLLBACK TO SAVEPOINT arbiter');
        }
      }
    }
    expect(answers).toEqual({
      dupes_id_idx: '42704',  // an index left by a failed CREATE UNIQUE INDEX CONCURRENTLY, with no constraint
      halves_id_k_key: '42P10',  // there is no unique or exclusion constraint matching the ON CONFLICT specification
      item_counts_id_key: '42704',  // a materialised view has no constraint
      items_ab_key: '55000',  // ON CONFLICT does not support deferrable unique constraints
      items_code_idx: '42704',  // constraint "items_code_idx" for table "items" does not exist
      items_pkey: null,
      items_sku_key: null,
      items_slug_live_idx: '42704',
      items_title_lower_idx: '42704',
      parts_id_k_key: null,
      parts_1_id_k_key: null,
      renamed_new_key: null,
      ...version >= 150000 ? { nnd_id_key: null } : {},
      ...version >= 180000 ? { spans_pkey: '42809', deferred_spans_pkey: '42809' } : {},
    });
    // DO NOTHING accepts a non-deferrable WITHOUT OVERLAPS key.
    expect(nothing).toEqual({ ...answers, ...version >= 180000 ? { spans_pkey: null, deferred_spans_pkey: '55000' } : {} });
    const on = Object.values(await uniqueIndexes(arb))
      .flatMap(type => type === 'never' ? [] : type.slice(1, -1).split("' | '"));
    expect(on.sort()).toEqual(Object.keys(answers).filter(name => answers[name] === null).sort());
  });

  it('lists no exclusion constraint: Postgres takes one only with DO NOTHING', async () => {
    const update = `INSERT INTO arb.items (id) SELECT 1 WHERE false ON CONFLICT ON CONSTRAINT items_during_excl DO UPDATE SET id = 1`;
    expect(await pgError(t.client, () => t.client.query(update)))
      .toEqual({ code: '42809', message: 'ON CONFLICT DO UPDATE not supported with exclusion constraints' });
    expect((await uniqueIndexes(arb)).items).not.toContain('items_during_excl');
  });

  it('matches the owning catalog entries', async () => {
    const { rows } = await t.pool.query<{ relation: string; names: string }>(`
      SELECT r.relname AS relation, coalesce(string_agg(quote_literal(i.relname), ' | ' ORDER BY i.relname)
        FILTER (WHERE x.indisunique AND c.contype IN ('p', 'u') AND NOT c.condeferrable
          AND x.indisvalid AND NOT x.indisexclusion), 'never') AS names
      FROM pg_class r JOIN pg_namespace n ON n.oid = r.relnamespace
      LEFT JOIN pg_index x ON x.indrelid = r.oid
      LEFT JOIN pg_class i ON i.oid = x.indexrelid
      LEFT JOIN pg_constraint c ON c.conrelid = r.oid AND c.conindid = i.oid AND c.contype IN ('p', 'u', 'x')
      WHERE n.nspname = 'arb' AND r.relkind IN ('r', 'p', 'm')
      GROUP BY r.oid`);
    expect(await uniqueIndexes(arb)).toEqual(Object.fromEntries(rows.map(r => [r.relation, r.names])));
    expect(await warningsOf(arb)).toEqual([]);
  });

  // through 7.x, uniqueIndexConstraintsOnly: false filled uniqueIndexesNotArbiters, and domainsTypedByContext: false
  // domainsNotByContext and domainsUnderDomains; the parameters after them keep their place
  it('never fills the out-parameters of definitionForRelationInSchema() that the removed options filled', async () => {
    const q = (query: pg.QueryConfig) => t.pool.query(query);
    const relations = await relationsInSchema('extra', q);
    for (const name of ['articles', 'type_zoo']) {
      const notArbiters: string[] = [], notByContext: string[] = [], underDomains: string[] = [], intervals: string[] = [];
      const definition = await definitionForRelationInSchema(relations.find(rel => rel.name === name)!, 'extra', {}, {},
        finaliseConfig({}), q, undefined, undefined, undefined, undefined, notArbiters, notByContext, undefined,
        underDomains, undefined, intervals);
      expect([notArbiters, notByContext, underDomains], name).toEqual([[], [], []]);
      expect(intervals, name).toEqual(name === 'type_zoo' ? ['extra.type_zoo.c_interval (interval)'] : []);
      if (name === 'articles') expect(definition).toContain("UniqueIndex = 'articles_pkey';");
    }
  });
});

describe('a domain typed by context', () => {
  // a schema of its own, committed to this file's database: no other test configures it
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA ctx;
    CREATE DOMAIN ctx.ticket_no AS bigint;
    CREATE DOMAIN ctx.amount AS numeric(12, 2);
    CREATE DOMAIN ctx.release_day AS date;
    CREATE DOMAIN ctx.local_ts AS timestamp;
    CREATE DOMAIN ctx.starts AS timestamptz;
    CREATE DOMAIN ctx.blob AS bytea;
    CREATE DOMAIN ctx.cost AS money;
    CREATE DOMAIN ctx.ticket_nos AS bigint[];
    -- typed alike in every context, or any: nothing to change
    CREATE DOMAIN ctx.label AS text;
    CREATE DOMAIN ctx.minutes AS int4;
    CREATE DOMAIN ctx.notes AS jsonb;
    CREATE TYPE ctx.genre AS ENUM ('comedy', 'drama');
    CREATE DOMAIN ctx.genre_d AS ctx.genre;
    -- a domain over a domain, and an array of a domain, any as generated: information_schema gives the inner domain
    -- as the udt of the first, the array type of the second (#484)
    CREATE DOMAIN ctx.vip_ticket_no AS ctx.ticket_no;
    CREATE DOMAIN ctx.premium_ticket_no AS ctx.vip_ticket_no;
    CREATE DOMAIN ctx.vip_day AS ctx.release_day;
    CREATE DOMAIN ctx.vip_label AS ctx.label;
    CREATE DOMAIN ctx.vip_genre AS ctx.genre_d;
    CREATE DOMAIN ctx.ticket_list AS ctx.ticket_no[];
    -- whose base type, an array of a domain, has a root of its own
    CREATE DOMAIN ctx.vip_ticket_list AS ctx.ticket_list;
    -- any under its domains too: a point, an array of a domain over an array
    CREATE DOMAIN ctx.spot AS point;
    CREATE DOMAIN ctx.vip_spot AS ctx.spot;
    -- an enum of another schema, whose name ctx gives another enum
    CREATE SCHEMA ctx_box;
    CREATE TYPE ctx_box.tone AS ENUM ('warm', 'dry');
    CREATE TYPE ctx.tone AS ENUM ('loud');
    CREATE DOMAIN ctx_box.tone_d AS ctx_box.tone;
    CREATE DOMAIN ctx.vip_tone AS ctx_box.tone_d;
    CREATE TABLE ctx.tickets (
      id int PRIMARY KEY, no ctx.ticket_no NOT NULL, amount ctx.amount, day ctx.release_day, ts ctx.local_ts,
      at ctx.starts, data ctx.blob, cost ctx.cost, nos ctx.ticket_nos);
    CREATE MATERIALIZED VIEW ctx.ticket_days AS SELECT id, day FROM ctx.tickets;
    CREATE TABLE ctx.quiet (label ctx.label, minutes ctx.minutes, notes ctx.notes, genre ctx.genre_d, spot ctx.vip_spot,
      nos ctx.ticket_nos[]);
    CREATE TABLE ctx.nested (
      id int PRIMARY KEY, premium ctx.premium_ticket_no NOT NULL, vip ctx.vip_ticket_no, day ctx.vip_day,
      label ctx.vip_label, genre ctx.vip_genre, arr ctx.ticket_no[], labels ctx.label[], list ctx.ticket_list,
      tone ctx.vip_tone, vip_list ctx.vip_ticket_list);
    CREATE MATERIALIZED VIEW ctx.nested_days AS SELECT day, arr FROM ctx.nested;
    CREATE TABLE ctx_box.films (id int PRIMARY KEY, tones ctx_box.tone_d[]);
  `));
  afterAll(() => t.pool.query('DROP SCHEMA ctx, ctx_box CASCADE'));

  const ctx = { schemas: { ctx: all }, schemaJSDoc: false, unprefixedSchema: 'ctx' };
  const on = ctx;
  /** The line of `column` in each interface of `table`: Selectable, JSONSelectable, Whereable, Insertable, Updatable. */
  const linesOf = (schema: string, table: string, column: string) =>
    tableBlock(schema, table).split('\n').map(line => line.trim()).filter(line => new RegExp(`^${column}\\??: `).test(line));

  /** The five lines of a nullable column with no default, given its Selectable type and its type in each other context. */
  const nullable = (column: string, selectable: string, json: string, input: string) => [
    `${column}: ${selectable} | null;`,
    `${column}: ${json} | null;`,
    `${column}?: db.WhereableValue<${input}>;`,
    `${column}?: db.InsertableValue<${input}, null | db.DefaultType>;`,
    `${column}?: db.UpdatableValue<${input}, null | db.DefaultType>;`,
  ];

  it('types the four other contexts as the base type, unless the placeholder was edited', async () => {
    const { ts: schema } = await codegen(on);
    const inContext = (placeholder: string, generated: string) => (type: string) =>
      `db.DomainInContext<${placeholder}, ${generated}, ${type}>`;
    const no = inContext('c.PgTicket_no', 'db.Int8String'), noInput = no('(number | db.Int8String | bigint)');
    expect(linesOf(schema, 'tickets', 'no')).toEqual([
      'no: c.PgTicket_no;',
      `no: ${no('number')};`,
      `no?: db.WhereableValue<${noInput}>;`,
      `no: db.InsertableValue<${noInput}>;`,
      `no?: db.UpdatableValue<${noInput}>;`,
    ]);
    const cases: [string, string, string, string, string][] = [
      ['amount', 'c.PgAmount', 'db.NumericString', 'number', '(number | db.NumericString)'],
      ['day', 'c.PgRelease_day', 'Date', 'db.DateString', '(db.DateString | Date)'],
      ['ts', 'c.PgLocal_ts', 'Date', 'db.TimestampString', '(db.TimestampString | Date)'],
      ['at', 'c.PgStarts', 'Date', 'db.TimestampTzString', '(db.TimestampTzString | Date)'],
      ['data', 'c.PgBlob', 'Buffer', 'db.ByteArrayString', '(db.ByteArrayString | Buffer)'],
      ['cost', 'c.PgCost', 'string', 'string', '(number | string)'],
      ['nos', 'c.PgTicket_nos', 'db.Int8String[]', 'number[]', '(number | db.Int8String | bigint)[]'],
    ];
    for (const [column, placeholder, generated, json, input] of cases) {
      const typed = inContext(placeholder, generated);
      expect.soft(linesOf(schema, 'tickets', column), column).toEqual(nullable(column, placeholder, typed(json), typed(input)));
    }
    // a materialised view has a Selectable, a JSONSelectable and a Whereable
    const day = inContext('c.PgRelease_day', 'Date');
    expect(linesOf(schema, 'ticket_days', 'day')).toEqual(nullable('day', 'c.PgRelease_day', day('db.DateString'), day('(db.DateString | Date)')).slice(0, 3));
  });

  it('types a bigint domain\'s JSON for customJSONParsingForLargeNumbers', async () => {
    const { ts: schema } = await codegen({ ...on, customJSONParsingForLargeNumbers: true });
    expect(linesOf(schema, 'tickets', 'no')[1]).toBe('no: db.DomainInContext<c.PgTicket_no, db.Int8String, (number | db.Int8String)>;');
  });

  describe('a domain over a domain, or an array of a domain (#484)', () => {
    const inAny = (placeholder: string) => (type: string) => `db.DomainInContext<${placeholder}, any, ${type}>`;
    const int8Input = '(number | db.Int8String | bigint)';

    it('types all five by the base type of the innermost domain, while the placeholder holds any', async () => {
      const { ts: schema } = await codegen(on);
      const premium = inAny('c.PgPremium_ticket_no'), premiumInput = premium(int8Input);
      // three domains deep, NOT NULL
      expect(linesOf(schema, 'nested', 'premium')).toEqual([
        `premium: ${premium('db.Int8String')};`,
        `premium: ${premium('number')};`,
        `premium?: db.WhereableValue<${premiumInput}>;`,
        `premium: db.InsertableValue<${premiumInput}>;`,
        `premium?: db.UpdatableValue<${premiumInput}>;`,
      ]);
      // column, placeholder, Selectable, JSONSelectable, Whereable, Insertable and Updatable
      const cases: [string, string, string, string, string][] = [
        ['vip', 'c.PgVip_ticket_no', 'db.Int8String', 'number', int8Input],
        ['day', 'c.PgVip_day', 'Date', 'db.DateString', '(db.DateString | Date)'],
        ['label', 'c.PgVip_label', 'string', 'string', 'string'],
        ['genre', 'c.PgVip_genre', 'genre', 'genre', 'genre'],
        // pg returns an array of a domain, or a domain over one, as its text: an OID it does not know
        ['arr', 'c.Pg_ticket_no', 'string', 'number[]', '(number | db.Int8String | bigint)[]'],
        ['labels', 'c.Pg_label', 'string', 'string[]', 'string[]'],
        ['list', 'c.PgTicket_list', 'string', 'number[]', '(number | db.Int8String | bigint)[]'],
        ['vip_list', 'c.PgVip_ticket_list', 'string', 'number[]', '(number | db.Int8String | bigint)[]'],
      ];
      for (const [column, placeholder, selectable, json, input] of cases) {
        const typed = inAny(placeholder);
        expect.soft(linesOf(schema, 'nested', column), column)
          .toEqual(nullable(column, typed(selectable), typed(json), typed(input)));
      }
      // a materialised view has a Selectable, a JSONSelectable and a Whereable
      const day = inAny('c.PgVip_day'), arr = inAny('c.Pg_ticket_no');
      expect(linesOf(schema, 'nested_days', 'day'))
        .toEqual(nullable('day', day('Date'), day('db.DateString'), day('(db.DateString | Date)')).slice(0, 3));
      expect(linesOf(schema, 'nested_days', 'arr'))
        .toEqual(nullable('arr', arr('string'), arr('number[]'), arr('(number | db.Int8String | bigint)[]')).slice(0, 3));
    });

    it('types an enum of the relation\'s schema by its name, and one of another schema by its labels, never by its name', async () => {
      const box = { ...on, schemas: { ctx: all, ctx_box: all } };
      const tones = inAny('c.Pg_tone_d'), tone = inAny('c.PgVip_tone'), labels = "('warm' | 'dry')";
      const { ts: schema } = await codegen(box);
      // in a prefixed schema: its namespace's enum
      expect(linesOf(schema, 'films', 'tones')).toEqual(nullable('tones', tones('string'), tones('tone[]'), tones('tone[]')));
      // ctx_box.tone, not ctx.tone
      expect(linesOf(schema, 'nested', 'tone')).toEqual(nullable('tone', tone(labels), tone(labels), tone(labels)));
    });

    it('types what pg, the shortcuts and Postgres give: a domain over a domain parsed, an array of a domain as text', async () => {
      const row = await runtime.insert('ctx.nested' as any, {
        id: 1, premium: BigInt(1), vip: '2', day: '2030-03-01', label: 'x', genre: 'comedy',
        arr: [1, BigInt(2)], labels: ['a'], list: ['3'], tone: 'dry', vip_list: [4, BigInt(5)],
      }).run(t.client) as any;
      // the shortcuts' JSON
      expect(row).toEqual({ id: 1, premium: 1, vip: 2, day: '2030-03-01', label: 'x', genre: 'comedy',
        arr: [1, 2], labels: ['a'], list: [3], tone: 'dry', vip_list: [4, 5] });
      // pg's own parsing
      const { rows: [fromPg] } = await t.client.query('SELECT premium, vip, day, arr, labels, list, vip_list FROM ctx.nested');
      expect({ ...fromPg, day: fromPg.day instanceof Date }).toEqual({
        premium: '1', vip: '2', day: true, arr: '{1,2}', labels: '{a}', list: '{3}', vip_list: '{4,5}' });
    });
  });

  it('leaves the domains typed alike in every context, or any, typed by their placeholder in all five', async () => {
    const { ts: schema } = await codegen(on);
    for (const [column, placeholder] of [['label', 'c.PgLabel'], ['minutes', 'c.PgMinutes'], ['notes', 'c.PgNotes'],
      ['genre', 'c.PgGenre_d'], ['spot', 'c.PgVip_spot'], ['nos', 'c.Pg_ticket_nos']]) {
      expect.soft(linesOf(schema, 'quiet', column), column).toEqual(nullable(column, placeholder, placeholder, placeholder));
    }
  });

  it('emits no migration note', async () => {
    expect(await warningsOf(ctx)).toEqual([]);
  });

  it('types what Postgres and the shortcuts give: a write it takes, a row as JSON', async () => {
    const row = await runtime.insert('ctx.tickets' as any, {
      id: 1, no: 1, amount: 1.5, day: '2030-03-01', ts: '2030-03-01T19:30:00', at: '2030-03-01T19:30:00+00:00',
      data: '\\xdead', cost: 5, nos: [1, 2],
    }).run(t.client) as any;
    expect(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Array.isArray(v) ? v.map(e => typeof e) : typeof v])))
      .toEqual({ id: 'number', no: 'number', amount: 'number', day: 'string', ts: 'string', at: 'string',
        data: 'string', cost: 'string', nos: ['number', 'number'] });
    expect(row.data).toBe('\\xdead');
  });
});

describe('enumArraysTypedAsText', () => {
  // a schema of its own, committed to this file's database: no other test configures it
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA arr;
    CREATE TYPE arr.mood AS ENUM ('sad', 'ok', 'happy');
    CREATE TYPE arr.tone AS ENUM ('dry', 'a b', 'c,d');
    CREATE DOMAIN arr.moods AS arr.mood[];
    CREATE DOMAIN arr.one_mood AS arr.mood;
    CREATE TABLE arr.films (
      id int PRIMARY KEY, moods arr.mood[], moods_nn arr.mood[] NOT NULL DEFAULT '{}', grid arr.mood[][],
      tones arr.tone[], dmoods arr.moods,
      -- not arrays of an enum, or any as generated: nothing to change
      mood arr.mood, texts text[], omoods arr.one_mood[]);
    CREATE VIEW arr.films_v AS SELECT id, moods FROM arr.films;
    CREATE MATERIALIZED VIEW arr.films_m AS SELECT id, moods FROM arr.films;
    -- an enum of another schema: by name, the enum of the same name in arr_box; any in arr_solo, which has none
    CREATE SCHEMA arr_box;
    CREATE TYPE arr_box.mood AS ENUM ('blue', 'grey');
    CREATE TABLE arr_box.films (id int PRIMARY KEY, moods arr.mood[], own arr_box.mood[]);
    CREATE SCHEMA arr_solo;
    CREATE TABLE arr_solo.films (id int PRIMARY KEY, moods arr.mood[]);
    -- enums named like built-ins: an array of the built-in is no array of an enum, the enum's own array is
    CREATE SCHEMA arr_edge;
    CREATE TYPE arr_edge.int4 AS ENUM ('x', 'y');
    CREATE TYPE arr_edge.text AS ENUM ('p');
    CREATE TABLE arr_edge.films (id int PRIMARY KEY, nums int4[], words text[], own arr_edge.int4[]);
  `));
  afterAll(() => t.pool.query('DROP SCHEMA arr, arr_box, arr_solo, arr_edge CASCADE'));

  const config = { schemas: { arr: all, arr_box: all, arr_solo: all }, schemaJSDoc: false, unprefixedSchema: 'arr' };
  const on = { ...config, enumArraysTypedAsText: true };
  /** The line of `column` in each interface of `table`: Selectable, JSONSelectable, Whereable, Insertable, Updatable. */
  const linesOf = (schema: string, table: string, column: string) =>
    tableBlock(schema, table).split('\n').map(line => line.trim()).filter(line => new RegExp(`^${column}\\??: `).test(line));
  /** The Selectable line of `column`, then its JSONSelectable line. */
  const readsOf = (schema: string, table: string, column: string) => linesOf(schema, table, column).slice(0, 2);

  /** The five lines of a nullable column with no default, given its Selectable type and its type in each other context. */
  const nullable = (column: string, selectable: string, other: string) => [
    `${column}: ${selectable} | null;`,
    `${column}: ${other} | null;`,
    `${column}?: db.WhereableValue<${other}>;`,
    `${column}?: db.InsertableValue<${other}, null | db.DefaultType>;`,
    `${column}?: db.UpdatableValue<${other}, null | db.DefaultType>;`,
  ];

  it('with false: an array of an enum is an array in Selectable, as in Zapatos 6.6.1', async () => {
    const { ts: schema } = await codegen({ ...config, enumArraysTypedAsText: false });
    expect(linesOf(schema, 'films', 'moods')).toEqual(nullable('moods', 'mood[]', 'mood[]'));
    expect(readsOf(schema, 'films', 'dmoods')).toEqual(['dmoods: c.PgMoods | null;', 'dmoods: c.PgMoods | null;']);
  });

  it('types an array of an enum as a string in Selectable, and only there', async () => {
    const { ts: schema } = await codegen(on);
    expect(linesOf(schema, 'films', 'moods')).toEqual(nullable('moods', 'string', 'mood[]'));
    expect(linesOf(schema, 'films', 'tones')).toEqual(nullable('tones', 'string', 'tone[]'));
    // pg returns a two-dimensional array as its text too
    expect(readsOf(schema, 'films', 'grid')).toEqual(['grid: string | null;', 'grid: mood[] | null;']);
    expect(readsOf(schema, 'films', 'moods_nn')).toEqual(['moods_nn: string;', 'moods_nn: mood[];']);
    expect(readsOf(schema, 'films_v', 'moods')).toEqual(['moods: string | null;', 'moods: mood[] | null;']);
    expect(readsOf(schema, 'films_m', 'moods')).toEqual(['moods: string | null;', 'moods: mood[] | null;']);
  });

  it('types a domain over an array of an enum as a string in Selectable while its placeholder holds what the generator wrote', async () => {
    const { ts: schema, customTypeSourceFiles } = await codegen(on);
    expect(linesOf(schema, 'films', 'dmoods')).toEqual(
      nullable('dmoods', 'db.DomainInContext<c.PgMoods, mood[], string>', 'c.PgMoods'));
    expect(customTypeSourceFiles.PgMoods).toContain('export type PgMoods = mood[];');
  });

  it('types the labels\' array of an enum of another schema', async () => {
    const { ts: schema } = await codegen(on);
    const labels = `('sad' | 'ok' | 'happy')[]`;
    expect(readsOf(tableBlock(schema, 'arr_box'), 'films', 'moods')).toEqual(['moods: string | null;', `moods: ${labels} | null;`]);
    expect(readsOf(tableBlock(schema, 'arr_solo'), 'films', 'moods')).toEqual(['moods: string | null;', `moods: ${labels} | null;`]);
  });

  it('leaves the placeholders, any, and the columns that are no array of an enum as they were', async () => {
    const off = await codegen({ ...config, enumArraysTypedAsText: false }), typed = await codegen(on);
    expect(typed.customTypeSourceFiles).toEqual(off.customTypeSourceFiles);
    for (const column of ['id', 'mood', 'texts', 'omoods']) {
      expect(linesOf(typed.ts, 'films', column)).toEqual(linesOf(off.ts, 'films', column));
    }
  });

  it('leaves an array of a built-in as it was, though its relation\'s schema has an enum of the built-in\'s name', async () => {
    const edge = { schemas: { arr_edge: all }, schemaJSDoc: false };
    for (const given of [{}, { unprefixedSchema: null }]) {
      const off = (await codegen({ ...edge, ...given, enumArraysTypedAsText: false })).ts, typed = (await codegen({ ...edge, ...given, enumArraysTypedAsText: true })).ts;
      for (const column of ['id', 'nums', 'words']) {
        expect(linesOf(tableBlock(typed, 'arr_edge'), 'films', column)).toEqual(linesOf(tableBlock(off, 'arr_edge'), 'films', column));
      }
      expect(readsOf(tableBlock(typed, 'arr_edge'), 'films', 'nums')).toEqual(['nums: number[] | null;', 'nums: number[] | null;']);
      expect(readsOf(tableBlock(typed, 'arr_edge'), 'films', 'words')).toEqual(['words: string[] | null;', 'words: string[] | null;']);
      // the enum's own array, typed number[] by the built-in's name as in Zapatos 6.6.1, is the text pg returns
      expect(readsOf(tableBlock(typed, 'arr_edge'), 'films', 'own')).toEqual(['own: string | null;', 'own: number[] | null;']);
      expect(await warningsOf({ ...edge, ...given })).toEqual([]);
    }
  });

  it.each([{}, { enumArraysTypedAsText: true }, { enumArraysTypedAsText: false }, JSON.parse('{"enumArraysTypedAsText":null}')])(
    'emits no migration note with %j', async setting => {
      expect(await warningsOf({ ...config, ...setting })).toEqual([]);
    });

  it('types what pg and the shortcuts give: an array of an enum as its text, and as JSON', async () => {
    const row = await runtime.insert('arr.films' as any, { id: 1, moods: ['happy', 'sad'], dmoods: ['ok'] })
      .run(t.client) as any;
    expect([row.moods, row.dmoods, row.moods_nn]).toEqual([['happy', 'sad'], ['ok'], []]);
    const { rows: [fromPg] } = await t.client.query('SELECT moods, dmoods, moods_nn FROM arr.films');
    expect(fromPg).toEqual({ moods: '{happy,sad}', dmoods: '{ok}', moods_nn: '{}' });
    const { rows: [fromView] } = await t.client.query('SELECT moods FROM arr.films_v');
    expect(fromView).toEqual({ moods: '{happy,sad}' });
  });

  it('reads omission and JSON null as true', async () => {
    const typed = await codegen({ ...config, enumArraysTypedAsText: true });
    expect(await codegen(config)).toEqual(typed);
    expect(await codegen({ ...config, ...JSON.parse('{"enumArraysTypedAsText":null}') })).toEqual(typed);
  });

  it('is optional in Config', () => {
    expect(finaliseConfig({}).enumArraysTypedAsText).toBeUndefined();
    const right: Config = { enumArraysTypedAsText: true };
    void right;
    // @ts-expect-error a boolean
    const wrong: Config = { enumArraysTypedAsText: 'yes' };
    void wrong;
  });
});

describe('intervalsTypedAsObjects', () => {
  // a schema of its own, committed to this file's database: no other test configures it
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA iv;
    CREATE DOMAIN iv.span AS interval;
    -- a domain over a domain, and an array of a domain: any as generated, typed by the root (#484)
    CREATE DOMAIN iv.vip_span AS iv.span;
    CREATE TABLE iv.runs (id int PRIMARY KEY, runtime interval, breaks interval[], span iv.span, vip iv.vip_span, spans iv.span[]);
    -- a domain over interval[], and a domain over an array of a domain
    CREATE DOMAIN iv.span_list AS interval[];
    CREATE DOMAIN iv.span_set AS iv.span[];
    -- an array of a domain over interval[], and a domain over one: any, even typed by the root
    CREATE DOMAIN iv.list_set AS iv.span_list[];
    CREATE TYPE iv.cut AS ENUM ('rough', 'final');
    CREATE DOMAIN iv.cuts AS iv.cut[];
    CREATE TABLE iv.lists (cuts iv.cuts, list iv.span_list, set iv.span_set, lists iv.span_list[], list_set iv.list_set);
    CREATE TABLE iv.gaps (gap interval);
    CREATE TABLE iv.quiet (id int PRIMARY KEY, label text);
  `));
  afterAll(() => t.pool.query('DROP SCHEMA iv CASCADE'));

  const iv = { schemas: { iv: all }, schemaJSDoc: false, unprefixedSchema: 'iv' };
  const on = { ...iv, intervalsTypedAsObjects: true };
  /** The line of `column` in each interface of `table`: Selectable, JSONSelectable, Whereable, Insertable, Updatable. */
  const linesOf = (schema: string, table: string, column: string) =>
    tableBlock(schema, table).split('\n').map(line => line.trim()).filter(line => new RegExp(`^${column}\\??: `).test(line));
  /** The five lines of a nullable column with no default, given its Selectable type and its type in each other context. */
  const nullable = (column: string, selectable: string, json: string, input: string) => [
    `${column}: ${selectable} | null;`,
    `${column}: ${json} | null;`,
    `${column}?: db.WhereableValue<${input}>;`,
    `${column}?: db.InsertableValue<${input}, null | db.DefaultType>;`,
    `${column}?: db.UpdatableValue<${input}, null | db.DefaultType>;`,
  ];
  const placeholder = (name: string, type: string) =>
    `${type.startsWith('db.') ? `  import type * as db from 'zapatos/db';\n` : ''}  export type ${name} = ${type};`;
  const object = 'db.PostgresInterval', input = '(string | db.PostgresInterval)';
  const inContext = (custom: string, generated: string) => (type: string) => `db.DomainInContext<${custom}, ${generated}, ${type}>`;

  for (const intervalsTypedAsObjects of [false, true]) {
    it.each([false, true])(`interval objects ${intervalsTypedAsObjects}, enum text %s`, async enumArraysTypedAsText => {
      const flags = { intervalsTypedAsObjects, enumArraysTypedAsText };
      const read = async (schemas: Schemas) => {
        const queries: string[] = [];
        const result = await tsForConfig(finaliseConfig({ ...iv, ...flags, schemas, ...quiet, db: db() }), s => queries.push(s));
        expect(queries.filter(s => s.startsWith('>>> query ') && s.includes('WITH RECURSIVE bases AS'))).toHaveLength(1);
        expect(queries.filter(s => s.startsWith('>>> query ') && s.includes('pg_constraint c ON c.contypid'))).toHaveLength(1);
        return result;
      };
      const extra = only('type_zoo'), forward = await read({ iv: all, extra }), reverse = await read({ extra, iv: all });
      expect(reverse.customTypeSourceFiles).toEqual(forward.customTypeSourceFiles);
      for (const table of ['gaps', 'lists', 'runs', 'quiet', 'type_zoo']) {
        expect(tableBlock(reverse.ts, table)).toBe(tableBlock(forward.ts, table));
      }
      const span = 'c.PgSpan', vip = 'c.PgVip_span', spans = 'c.Pg_span';
      const raw = intervalsTypedAsObjects ? object : 'string', write = intervalsTypedAsObjects ? input : 'string';
      const domain = (type: string) => intervalsTypedAsObjects ? inContext(span, raw)(type) : span;
      const nested = (name: string, type: string) => inContext(name, 'any')(type);
      expect(linesOf(forward.ts, 'runs', 'span')).toEqual(nullable('span', span, domain('string'), domain(write)));
      expect(linesOf(forward.ts, 'runs', 'vip')).toEqual(nullable('vip', nested(vip, raw), nested(vip, 'string'), nested(vip, write)));
      expect(linesOf(forward.ts, 'runs', 'spans')).toEqual(nullable('spans', nested(spans, 'string'),
        nested(spans, 'string[]'), nested(spans, write + '[]')));
      const list = 'c.PgSpan_list', generated = intervalsTypedAsObjects ? `${object}[]` : 'string[]';
      const typed = (type: string) => intervalsTypedAsObjects ? inContext(list, generated)(type) : list;
      expect(linesOf(forward.ts, 'lists', 'list')).toEqual(nullable('list', list, typed('string[]'), typed(`${input}[]`)));
      const cuts = 'c.PgCuts';
      expect(linesOf(forward.ts, 'lists', 'cuts')).toEqual(nullable('cuts',
        enumArraysTypedAsText ? inContext(cuts, 'cut[]')('string') : cuts, cuts, cuts));
    });
  }

  it('reads the two settings in the public generator helpers', async () => {
    const q = (query: pg.QueryConfig) => t.pool.query(query);
    const rel = (await relationsInSchema('iv', q)).find(r => r.name === 'lists')!;
    for (const value of [undefined, null, true, false]) {
      const setting = value === undefined ? {} : JSON.parse(JSON.stringify({
        enumArraysTypedAsText: value, intervalsTypedAsObjects: value,
      }));
      const config = finaliseConfig({ ...iv, ...quiet, ...setting });
      const domainColumns: string[] = [], nestedColumns: string[] = [], intervals: string[] = [];
      const enumArrays: [string, string | null][] = [];
      const def = await definitionForRelationInSchema(rel, 'iv', { cut: ['rough', 'final'] }, {}, config, q,
        undefined, undefined, undefined, undefined, undefined, domainColumns, undefined, nestedColumns, enumArrays, intervals);
      expect(enumArrays).toEqual(value == null ? [['iv.lists.cuts (iv.cuts)', 'PgCuts']] : []);
      expect(intervals).toEqual(value == null ? ['iv.lists.list (iv.span_list)', 'iv.lists.set (iv.span_set)'] : []);
      expect(nestedColumns).toEqual([]);
      expect(domainColumns).toEqual([]);
      expect(linesOf(def, 'lists', 'cuts')[0]).toBe(value === false ? 'cuts: c.PgCuts | null;' :
        'cuts: db.DomainInContext<c.PgCuts, cut[], string> | null;');
      expect(linesOf(def, 'lists', 'list')[1]).toBe(value === false ? 'list: c.PgSpan_list | null;' :
        'list: db.DomainInContext<c.PgSpan_list, db.PostgresInterval[], string[]> | null;');
      expect(tsTypeForPgType('_interval', {}, 'Selectable', config)).toBe(value === false ? 'string[]' : 'db.PostgresInterval[]');
    }
  });

  it('uses text in all five with false, as in Zapatos 6.6.1', async () => {
    const { ts: schema, customTypeSourceFiles: files } = await codegen({ ...iv, intervalsTypedAsObjects: false });
    expect(linesOf(schema, 'runs', 'runtime')).toEqual(nullable('runtime', 'string', 'string', 'string'));
    expect(linesOf(schema, 'runs', 'breaks')).toEqual(nullable('breaks', 'string[]', 'string[]', 'string[]'));
    expect(linesOf(schema, 'runs', 'span')).toEqual(nullable('span', 'c.PgSpan', 'c.PgSpan', 'c.PgSpan'));
    expect(files.PgSpan).toContain(placeholder('PgSpan', 'string'));
  });

  it('types Selectable as pg parses it, and a write takes that back; the JSON stays the text', async () => {
    const { ts: schema, customTypeSourceFiles: files } = await codegen(on);
    expect(linesOf(schema, 'runs', 'runtime')).toEqual(nullable('runtime', object, 'string', input));
    expect(linesOf(schema, 'runs', 'breaks')).toEqual(nullable('breaks', `${object}[]`, 'string[]', `${input}[]`));
    // a domain over one: its placeholder, which as generated holds what pg returns
    expect(files.PgSpan).toContain(placeholder('PgSpan', object));
  });

  it('types a domain over one by context, and one under other domains by its base type', async () => {
    const { ts: schema } = await codegen(on);
    const span = inContext('c.PgSpan', object), vip = inContext('c.PgVip_span', 'any'), spans = inContext('c.Pg_span', 'any');
    expect(linesOf(schema, 'runs', 'span')).toEqual(nullable('span', 'c.PgSpan', span('string'), span(input)));
    expect(linesOf(schema, 'runs', 'vip')).toEqual(nullable('vip', vip(object), vip('string'), vip(input)));
    // pg returns an array of a domain as its text
    expect(linesOf(schema, 'runs', 'spans')).toEqual(nullable('spans', spans('string'), spans('string[]'), spans(`${input}[]`)));
  });

  it('leaves a domain over one alike in every context with intervalsTypedAsObjects false', async () => {
    const { ts: schema } = await codegen({ ...iv, intervalsTypedAsObjects: false });
    const vip = inContext('c.PgVip_span', 'any'), spans = inContext('c.Pg_span', 'any');
    expect(linesOf(schema, 'runs', 'span')).toEqual(nullable('span', 'c.PgSpan', 'c.PgSpan', 'c.PgSpan'));
    expect(linesOf(schema, 'runs', 'vip')).toEqual(nullable('vip', vip('string'), vip('string'), vip('string')));
    expect(linesOf(schema, 'runs', 'spans')).toEqual(nullable('spans', spans('string'), spans('string[]'), spans('string[]')));
  });

  it('leaves out an array of a domain over interval[], or a domain over one, whose types it never changes', async () => {
    const keyed = (key?: boolean) => codegen({ ...iv, ...key === undefined ? {} : { intervalsTypedAsObjects: key } });
    const types = ({ ts: schema, customTypeSourceFiles: files }: Awaited<ReturnType<typeof codegen>>) =>
      [linesOf(schema, 'lists', 'lists'), linesOf(schema, 'lists', 'list_set'), files.Pg_span_list, files.PgList_set];
    const absent = types(await keyed());
    expect(types(await keyed(true))).toEqual(absent);
    expect(types(await keyed(false))).toEqual(absent);
  });

  it.each([{}, { intervalsTypedAsObjects: true }, { intervalsTypedAsObjects: false }, JSON.parse('{"intervalsTypedAsObjects":null}')])(
    'emits no migration note with %j', async setting => {
      expect(await warningsOf({ ...iv, ...setting })).toEqual([]);
    });

  describe('a type of yours named interval', () => {
    // an enum, a composite and a domain over text, each named interval, next to pg_catalog's interval and its array
    beforeAll(() => t.pool.query(`
      CREATE SCHEMA iv_enum;
      CREATE TYPE iv_enum."interval" AS ENUM ('short', 'long');
      CREATE DOMAIN iv_enum.enum_wrap AS iv_enum."interval";
      CREATE DOMAIN iv_enum.enum_wrap2 AS iv_enum.enum_wrap;
      CREATE TABLE iv_enum.cuts (id int PRIMARY KEY, a iv_enum."interval", b iv_enum."interval"[], w2 iv_enum.enum_wrap2,
        c pg_catalog.interval, d pg_catalog.interval[]);
      CREATE SCHEMA iv_domain;
      CREATE DOMAIN iv_domain."interval" AS text;
      CREATE DOMAIN iv_domain.text_wrap AS iv_domain."interval";
      CREATE TABLE iv_domain.takes (id int PRIMARY KEY, a iv_domain."interval", b iv_domain."interval"[], w iv_domain.text_wrap,
        x iv_enum."interval", c pg_catalog.interval, d pg_catalog.interval[]);
      CREATE SCHEMA iv_row;
      CREATE TABLE iv_row."interval" (n int);
      CREATE TABLE iv_row.reels (id int PRIMARY KEY, a iv_row."interval", b iv_row."interval"[], c pg_catalog.interval);
    `));
    afterAll(() => t.pool.query('DROP SCHEMA iv_enum, iv_domain, iv_row CASCADE'));

    const named = { schemas: { iv_enum: all, iv_domain: all, iv_row: all }, schemaJSDoc: false };
    const alike = (column: string, type: string) => nullable(column, type, type, type);

    it('is typed as without the key, and pg_catalog\'s by the key', async () => {
      for (const key of [undefined, false, true]) {
        const { ts: schema, customTypeSourceFiles: files } =
          await codegen({ ...named, ...key === undefined ? {} : { intervalsTypedAsObjects: key } });
        // by its name, as text, as in Zapatos 6.6.1, whatever the key
        expect(linesOf(schema, 'cuts', 'a')).toEqual(alike('a', 'string'));
        expect(linesOf(schema, 'cuts', 'b')).toEqual(nullable('b', 'string', 'string[]', 'string[]'));
        expect(linesOf(schema, 'cuts', 'w2'))
          .toEqual(alike('w2', 'db.DomainInContext<c.PgEnum_wrap2, any, string>'));
        expect(linesOf(schema, 'takes', 'a')).toEqual(alike('a', 'c.PgInterval'));
        expect(linesOf(schema, 'takes', 'b')).toEqual(alike('b', 'string[]'));
        expect(linesOf(schema, 'takes', 'w')).toEqual(alike('w', 'c.PgText_wrap'));
        expect(linesOf(schema, 'takes', 'x')).toEqual(alike('x', 'string'));
        expect(linesOf(schema, 'reels', 'a')).toEqual(alike('a', 'string'));
        expect(linesOf(schema, 'reels', 'b')).toEqual(alike('b', 'string[]'));
        expect([files.PgEnum_wrap2, files.PgInterval, files.PgText_wrap]).toEqual([
          expect.stringContaining(placeholder('PgEnum_wrap2', 'any')), expect.stringContaining(placeholder('PgInterval', 'string')),
          expect.stringContaining(placeholder('PgText_wrap', 'string')),
        ]);
        // pg_catalog's, by the key
        for (const table of ['cuts', 'takes', 'reels']) {
          expect(linesOf(schema, table, 'c')).toEqual(key !== false ? nullable('c', object, 'string', input) : alike('c', 'string'));
        }
        for (const table of ['cuts', 'takes']) {
          expect(linesOf(schema, table, 'd'))
            .toEqual(key !== false ? nullable('d', `${object}[]`, 'string[]', `${input}[]`) : alike('d', 'string[]'));
        }
      }
    });
  });

  it('types what pg, the shortcuts and Postgres give: an object from pg, the text as JSON', async () => {
    const written = await runtime.insert('iv.runs' as any, {
      id: 1, runtime: '1 day 02:00:00', breaks: ['01:00:00'], span: '3 mons', vip: '1 year', spans: ['00:05:00'],
    }).run(t.client) as any;
    // the shortcuts' JSON, at the top level and in a lateral
    const text = { id: 1, runtime: '1 day 02:00:00', breaks: ['01:00:00'], span: '3 mons', vip: '1 year', spans: ['00:05:00'] };
    expect(written).toEqual(text);
    const withLateral = await runtime.selectExactlyOne('iv.runs' as any, { id: 1 } as any, {
      lateral: { again: runtime.selectExactlyOne('iv.runs' as any, { id: runtime.parent('id' as any) } as any) },
    } as any).run(t.client) as any;
    expect(withLateral.again).toEqual(text);
    // pg's own parsing: an object of each part that isn't zero, with toPostgres() and toISO(); an array of a domain as text
    const { rows: [fromPg] } = await t.client.query('SELECT runtime, breaks, span, vip, spans FROM iv.runs');
    const parts = (v: any) => ({ ...v, toPostgres: typeof v.toPostgres, toISO: typeof v.toISO });
    expect({ runtime: parts(fromPg.runtime), breaks: fromPg.breaks.map(parts), span: parts(fromPg.span), vip: parts(fromPg.vip),
      spans: fromPg.spans }).toEqual({
      runtime: { days: 1, hours: 2, toPostgres: 'function', toISO: 'function' },
      breaks: [{ hours: 1, toPostgres: 'function', toISO: 'function' }],
      span: { months: 3, toPostgres: 'function', toISO: 'function' },
      vip: { years: 1, toPostgres: 'function', toISO: 'function' },
      spans: '{00:05:00}',
    });
    // written back as it was read
    await runtime.update('iv.runs' as any, { runtime: fromPg.span, breaks: [fromPg.runtime] } as any, { id: 1 } as any).run(t.client);
    const { rows: [stored] } = await t.client.query('SELECT runtime::text, breaks::text FROM iv.runs');
    expect(stored).toEqual({ runtime: '3 mons', breaks: '{"1 day 02:00:00"}' });
    // a plain object, sent as JSON, is no interval to Postgres 17 and later: each key is a unit with no value (Postgres
    // commit 617f9b7d4); earlier ones skip those and read its number as seconds. Last, as the error aborts the transaction
    const { rows: [{ version }] } = await t.client.query("SELECT current_setting('server_version_num')::int AS version");
    const plain = runtime.insert('iv.runs' as any, [{ id: 2, runtime: { days: 1 } }, { id: 3, runtime: { minutes: 15 } }] as any)
      .run(t.client);
    if (version >= 170000) await expect(plain).rejects.toMatchObject({ code: '22007' });
    else expect((await plain as any[]).map(row => row.runtime)).toEqual(['00:00:01', '00:00:15']);
  });

  it('reads omission and JSON null as true', async () => {
    const typed = await codegen({ ...iv, intervalsTypedAsObjects: true });
    expect(await codegen(iv)).toEqual(typed);
    expect(await codegen({ ...iv, ...JSON.parse('{"intervalsTypedAsObjects":null}') })).toEqual(typed);
  });

  it('is optional in Config', () => {
    expect(finaliseConfig({}).intervalsTypedAsObjects).toBeUndefined();
    const right: Config = { intervalsTypedAsObjects: true };
    void right;
    // @ts-expect-error a boolean
    const wrong: Config = { intervalsTypedAsObjects: 'yes' };
    void wrong;
  });
});

describe('domains typed by their CHECK', () => {
  // the fixture's schema unions holds each form of decision note 008 § 1; these schemas, committed to this file's
  // database, hold what no other test configures: #42's shared name, a TypeScript name shared with an enum, a domain
  // of a schema the run does not generate
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA union_a;
    CREATE DOMAIN union_a.cut AS text CHECK (VALUE IN ('rough', 'final'));
    CREATE TABLE union_a.reels (id int PRIMARY KEY, cut union_a.cut);
    CREATE SCHEMA union_b;
    CREATE DOMAIN union_b.cut AS integer CHECK (VALUE > 0);
    CREATE TABLE union_b.takes (id int PRIMARY KEY, cut union_b.cut);
    CREATE SCHEMA union_clash;
    CREATE TYPE union_clash."odd format" AS ENUM ('wide');
    CREATE DOMAIN union_clash.odd_format AS text CHECK (VALUE IN ('narrow'));
    CREATE TABLE union_clash.prints (id int PRIMARY KEY, format union_clash.odd_format);
    CREATE SCHEMA union_user;
    CREATE TABLE union_user.loans (id int PRIMARY KEY, format unions.book_format);
    CREATE SCHEMA union_top;
    CREATE TYPE union_top.union_mark AS ENUM ('top');
    CREATE TABLE union_top.marks (id int PRIMARY KEY, mark union_top.union_mark);
    CREATE SCHEMA union_mark;
    CREATE DOMAIN union_mark.union_mark AS text CHECK (VALUE IN ('stamp'));
    CREATE TABLE union_mark.stamps (id int PRIMARY KEY, mark union_mark.union_mark);
    CREATE SCHEMA union_clash_b;
    CREATE DOMAIN union_clash_b.odd_format AS integer CHECK (VALUE > 0);
    CREATE TABLE union_clash_b.sizes (id int PRIMARY KEY, format union_clash_b.odd_format);
    CREATE SCHEMA union_pair;
    CREATE DOMAIN union_pair.age_rating AS text CHECK (VALUE IN ('PG'));
    CREATE DOMAIN union_pair."age rating" AS text CHECK (VALUE IN ('U'));
    CREATE TABLE union_pair.certs (id int PRIMARY KEY, rating union_pair.age_rating, label union_pair."age rating");
    CREATE SCHEMA union_fixed;
    CREATE DOMAIN union_fixed."Table" AS text CHECK (VALUE IN ('PG'));
    CREATE DOMAIN union_fixed."Date" AS text CHECK (VALUE IN ('PG'));
    CREATE TABLE union_fixed.films (id int PRIMARY KEY, rating union_fixed."Table");
    CREATE SCHEMA union_ops;
    CREATE FUNCTION union_ops.same_letters(text, text) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT lower($1) OPERATOR(pg_catalog.=) lower($2)';
    CREATE OPERATOR union_ops.= (LEFTARG = text, RIGHTARG = text, FUNCTION = union_ops.same_letters);
    SET search_path = union_ops, pg_catalog;
    CREATE DOMAIN union_ops.one AS text CHECK (VALUE = 'PG');
    CREATE DOMAIN union_ops.many AS text CHECK (VALUE IN ('DVD', 'BD'));
    RESET search_path;
    CREATE TABLE union_ops.discs (id int PRIMARY KEY, one union_ops.one, many union_ops.many);
  `));
  afterAll(() => t.pool.query('DROP SCHEMA union_a, union_b, union_clash, union_user, union_top, union_mark, union_clash_b, ' +
    'union_pair, union_fixed, union_ops CASCADE'));

  const unionsOnly = { schemas: { unions: all }, unprefixedSchema: 'unions' };
  const read = ['PgBook_format', 'PgCover', 'PgEdition', 'PgQuirk', 'PgShelf'];
  const leftOut = ['PgAny_case_format', 'PgDigital_format', 'PgEither', 'PgFree_text', 'PgPadded_format', 'PgShort_format',
    'PgTwice', 'PgUnchecked', 'PgWith_null', 'Pg_book_format'];
  /** A placeholder that names `type`, imported as `imported` from zapatos/schema. */
  const naming = (name: string, imported: string, type = imported) =>
    `  import type { ${imported} } from 'zapatos/schema';\n  export type ${name} = ${type};`;
  /** The domains section of the first schema of a generated file, less its margin. */
  const domainsOf = (schema: string) => {
    const start = schema.indexOf('/* --- domains --- */'), margin = start - schema.lastIndexOf('\n', start) - 1;
    return schema.slice(start, schema.indexOf('/* --- tables --- */')).replace(new RegExp(`^ {${margin}}`, 'gm'), '').trimEnd();
  };
  const notesOf = (warnings: string[]) => warnings.filter(w => w.includes('is typed by the values of its CHECK'));

  it('reads each form of the CHECK of decision note 008, and leaves the others out', async () => {
    const { ts: schema, customTypeSourceFiles: files } = await codegen({ ...unionsOnly, schemaJSDoc: false });
    expect(domainsOf(schema)).toBe(`/* --- domains --- */

export type book_format = 'hardback' | 'paperback' | 'ebook';
export namespace every {
  export type book_format = ['hardback', 'paperback', 'ebook'];
}
export type cover = 'matt' | 'gloss';
export namespace every {
  export type cover = ['matt', 'gloss'];
}
export type edition = 'first';
export namespace every {
  export type edition = ['first'];
}
export type quirk = 'it\\'s' | 'back\\\\slash' | 'two\\nlines' | '';
export namespace every {
  export type quirk = ['it\\'s', 'back\\\\slash', 'two\\nlines', ''];
}
export type shelf = 'top' | 'middle' | 'bottom';
export namespace every {
  export type shelf = ['top', 'middle', 'bottom'];
}`);
    expect(files.PgBook_format).toContain(naming('PgBook_format', 'book_format'));
    expect(files.PgShelf).toContain(naming('PgShelf', 'shelf'));
    // NULL, varchar, char, citext, a domain over a domain, NOT VALID, an OR, two of the form, none, an array of one:
    // each placeholder as Zapatos 6.6.1 writes it, its base type; the unions variant freezes their columns
    const anyTyped = ['PgDigital_format', 'Pg_book_format'];
    for (const name of leftOut) {
      expect.soft(files[name], name).toBe(anyTyped.includes(name) ? stringPlaceholder(name).replace('= string;', '= any;') :
        stringPlaceholder(name));
    }
  });

  it('names the union through its schema\'s namespace in a prefixed schema', async () => {
    const { ts: schema, customTypeSourceFiles: files } = await codegen({ schemas: { unions: all } });
    expect(schema).toContain('\n    export type edition = \'first\';\n');
    expect(files.PgEdition).toContain(naming('PgEdition', 'unions', 'unions.edition'));
  });

  it('gives the union a JSDoc, with its comment, under schemaJSDoc', async () => {
    const { ts: schema } = await codegen(unionsOnly);
    expect(domainsOf(schema).split('export type book_format')[0]).toBe(`/* --- domains --- */

/**
 * **book_format**
 * - Domain in database
 *
 * How a book is printed
 */
`);
    expect(domainsOf(schema)).toContain(`
/**
 * **cover**
 * - Domain in database
 *
 * Finish of the cover, *\\/ closed
 * on two lines
 */
export type cover = 'matt' | 'gloss';`);
    expect(domainsOf(schema)).toContain(`}\n/**\n * **edition**\n * - Domain in database\n */\nexport type edition = 'first';`);
  });

  it('keeps the placeholder of a domain whose value holds a backslash, with standard_conforming_strings off', async ({ skip }) => {
    const { rows: [{ version }] } = await t.client.query("SELECT current_setting('server_version_num')::int AS version");
    // Postgres 19 release notes § E.1.2: force standard_conforming_strings to always be on in the database server.
    if (version >= 190000) skip();
    // pg_get_constraintdef() then writes 'back\\slash'::text for back\slash, with no E before the quote
    const offStrings = { ...unionsOnly, ...quiet, moduleNames: 'zapatos' as const, db: { ...db(), options: '-c standard_conforming_strings=off' } };
    const { ts: schema, customTypeSourceFiles: files } = await tsForConfig(finaliseConfig(offStrings), noDebug);
    expect(files.PgQuirk).toBe(stringPlaceholder('PgQuirk'));
    expect(domainsOf(schema)).not.toContain('quirk');
    // the others are read as usual
    expect(files.PgBook_format).toContain(naming('PgBook_format', 'book_format'));
    expect(domainsOf(schema)).toContain(`export type book_format = 'hardback' | 'paperback' | 'ebook';`);
  });

  it('keeps 7.x\'s placeholder of a name two types share (#42), with no note of a placeholder on disk', async () => {
    const outDir = mkdtempSync(join(projects, 'pgcast-unions-shared-'));
    try {
      const both = { schemas: { union_a: all, union_b: all }, unprefixedSchema: null, outDir };
      const { ts: schema, customTypeSourceFiles: files } = await codegen(both);
      // union_b's, which sorts last, as in 7.x: its base type, never the union
      expect(files.PgCut).toMatch(/PgCut = number;/);
      expect(files.PgCut).not.toContain('import type');
      expect(schema).toContain(`export type cut = 'rough' | 'final';`);  // declared all the same
      // a second run, its placeholder on disk, which names no union: no note of it
      const warnings: string[] = [];
      await generate({ ...both, ...quiet, warningListener: s => warnings.push(s), db: db() });
      await generate({ ...both, ...quiet, warningListener: s => warnings.push(s), db: db() });
      expect(notesOf(warnings)).toEqual([]);
      expect(warnings.filter(w => w.includes('PgCut'))).not.toEqual([]);  // #42's own note
      // union_a alone: the name is the domain's only, and its placeholder names the union
      expect((await codegen({ ...both, schemas: { union_a: all } })).customTypeSourceFiles.PgCut)
        .toContain(naming('PgCut', 'union_a', 'union_a.cut'));
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('keeps 7.x\'s placeholder of a domain whose schema the run does not generate', async () => {
    const { ts: schema, customTypeSourceFiles: files } = await codegen({ schemas: { union_user: all } });
    expect(files.PgBook_format).toBe(stringPlaceholder('PgBook_format'));
    expect(domainsOf(schema)).toBe('/* --- domains --- */\n/* (none) */');
  });

  // declared beside the enum, the union would clash with it, and the placeholder would name the enum's union
  it('leaves out a domain whose TypeScript name an enum takes, its placeholder a string, and notes it', async () => {
    const config = { schemas: { union_clash: all } };
    expect((await warningsOf(config)).filter(w => w.includes('clash'))).toEqual([
      'Note: domain "union_clash"."odd_format" and enum "union_clash"."odd format" are both named odd_format in ' +
      'TypeScript, so the domain is not typed by its CHECK: its placeholder types its columns as a string. ' +
      'To type them apart, rename one of them in the database.',
    ]);
    const { ts: schema, customTypeSourceFiles: files } = await codegen(config);
    expect(domainsOf(schema)).toBe('/* --- domains --- */\n/* (none) */');
    expect(files.PgOdd_format).toBe(stringPlaceholder('PgOdd_format'));
  });

  // `Table` would clash with the schema's aggregate type (TS2300), `Date` take the type of its date columns
  it('leaves out a domain named as a type the declarations take or name, in both scopes, and notes it', async () => {
    for (const scope of [{}, { unprefixedSchema: 'union_fixed' }]) {
      const config = { schemas: { union_fixed: all }, ...scope };
      expect((await warningsOf(config)).filter(w => w.includes('not typed by')), JSON.stringify(scope)).toEqual(
        ['Date', 'Table'].map(name => `Note: domain "union_fixed"."${name}" is named ${name} in TypeScript, which ` +
          `zapatos/schema already declares or names there, so the domain is not typed by its CHECK: its placeholder ` +
          `types its columns as a string. To type it by its CHECK, rename it in the database.`));
      const { ts: schema, customTypeSourceFiles: files } = await codegen(config);
      expect(domainsOf(schema)).toBe('/* --- domains --- */\n/* (none) */');
      expect(files.PgTable).toBe(stringPlaceholder('PgTable'));
    }
  });

  it('leaves out two domains of one TypeScript name, and notes them once', async () => {
    const config = { schemas: { union_pair: all } };
    expect((await warningsOf(config)).filter(w => w.includes('not typed by'))).toEqual([
      'Note: domains "union_pair"."age rating" and "union_pair"."age_rating" are both named age_rating in TypeScript, ' +
      'so the domains are not typed by their CHECK: their placeholders type their columns as a string. ' +
      'To type them apart, rename one of them in the database.',
    ]);
    const { ts: schema, customTypeSourceFiles: files } = await codegen(config);
    expect(domainsOf(schema)).toBe('/* --- domains --- */\n/* (none) */');
    expect(files.PgAge_rating).toBe(stringPlaceholder('PgAge_rating'));
  });

  // union_clash_b, which sorts last, gives the placeholder its base type (#42): the note says which
  it('notes the type of a placeholder that a domain left out shares with a type of another schema', async () => {
    const config = { schemas: { union_clash: all, union_clash_b: all } };
    const warnings = await warningsOf(config);
    expect(warnings.filter(w => w.includes('not typed by'))).toEqual([
      'Note: domain "union_clash"."odd_format" and enum "union_clash"."odd format" are both named odd_format in ' +
      'TypeScript, so the domain is not typed by its CHECK: its placeholder PgOdd_format, which it shares with ' +
      '"union_clash_b"."odd_format", types its columns as number. To type them apart, rename one of them in the database.',
    ]);
    expect(warnings.filter(w => w.startsWith('Note: custom types') && w.includes('PgOdd_format'))).toHaveLength(1);
    expect((await codegen(config)).customTypeSourceFiles.PgOdd_format).toMatch(/ PgOdd_format = number; /);
  });

  // with search_path union_ops first, pg_get_constraintdef() writes its = as pg_catalog's, and Postgres stores 'pg'
  it('leaves out a domain whose CHECK compares with an equality not pg_catalog\'s, by = or = ANY', async () => {
    const config = { schemas: { union_ops: all }, ...quiet, moduleNames: 'zapatos' as const, db: { ...db(), options: '-c search_path=union_ops,pg_catalog' } };
    const { ts: schema, customTypeSourceFiles: files } = await tsForConfig(finaliseConfig(config), noDebug);
    expect(domainsOf(schema)).toBe('/* --- domains --- */\n/* (none) */');
    expect(files.PgOne).toBe(stringPlaceholder('PgOne'));
    expect(files.PgMany).toBe(stringPlaceholder('PgMany'));
    expect((await t.pool.query(`SELECT 'pg'::union_ops.one AS one, 'dvd'::union_ops.many AS many`)).rows)
      .toEqual([{ one: 'pg', many: 'dvd' }]);
  });

  describe('a placeholder on disk', () => {
    let outDir: string;
    beforeEach(() => { outDir = mkdtempSync(join(projects, 'pgcast-unions-')); });
    afterEach(() => rmSync(outDir, { recursive: true, force: true }));

    const note = (domain: string, union: string, placeholder: string) => `Note: ${domain} is typed by the values of its ` +
      `CHECK as ${union} in zapatos/schema, but its placeholder ` +
      `${join(outDir, 'zapatos/custom', placeholder)}.d.ts, written before, still types its columns. To type them by the ` +
      `database, delete it: the next run writes it naming the union.`;
    const run = async (config: Config, gen: (config: Config) => Promise<unknown> = generate) => {
      const warnings: string[] = [];
      await gen({ ...unionsOnly, ...quiet, warningListener: s => warnings.push(s), db: db(), outDir, ...config });
      return warnings;
    };
    const onDisk = (placeholder: string) => readFileSync(join(outDir, 'zapatos/custom', placeholder + '.d.ts'), 'utf8');
    /** A run's files on disk, the placeholders of `read` as Zapatos 6.6.1 and 7.x by default wrote them. */
    const writeStrings = async () => {
      await run({});
      for (const name of read) writeFileSync(join(outDir, 'zapatos/custom', name + '.d.ts'), stringPlaceholder(name));
    };

    it('is kept, and named by a note, once per run, in the order of the domains, when it holds what Zapatos 6.6.1 and 7.x wrote', async () => {
      await writeStrings();
      const warnings = await run({});
      expect(notesOf(warnings)).toEqual([
        note('unions.book_format', 'book_format', 'PgBook_format'), note('unions.cover', 'cover', 'PgCover'),
        note('unions.edition', 'edition', 'PgEdition'), note('unions.quirk', 'quirk', 'PgQuirk'),
        note('unions.shelf', 'shelf', 'PgShelf'),
      ]);
      // after #42's notes, before those of other keys
      expect(warnings.findIndex(w => w.includes('is typed by the values of its CHECK'))).toBe(0);
      for (const name of read) expect.soft(onDisk(name), name).toBe(stringPlaceholder(name));
      // check() and the CLI's --check give the note too, and count a placeholder only when missing
      const checked: string[] = [];
      expect(await checkFiles({ ...unionsOnly, ...quiet, warningListener: s => checked.push(s), db: db(), outDir }))
        .toBe(true);
      expect(checked).toEqual(warnings);
    });

    // a CRLF checkout and a formatter's spacing leave it untouched; a quote style or a type is an edit
    it('is noted whitespace aside, and not once edited, bar a literal union other than its CHECK\'s', async () => {
      await writeStrings();
      const edit = (name: string, from: string, to: string) =>
        writeFileSync(join(outDir, 'zapatos/custom', name + '.d.ts'), stringPlaceholder(name).replace(from, to));
      edit('PgCover', `PgCover = string;`, `PgCover = import('zapatos/schema').cover;`);
      edit('PgEdition', `PgEdition = string;`, `PgEdition = 'G';`);
      edit('PgQuirk', `'zapatos/custom'`, `"zapatos/custom"`);
      writeFileSync(join(outDir, 'zapatos/custom/PgShelf.d.ts'), stringPlaceholder('PgShelf').replace(/\n/g, '\r\n'));
      writeFileSync(join(outDir, 'zapatos/custom/PgBook_format.d.ts'),
        stringPlaceholder('PgBook_format').replace(`string;  //`, `string; //`).replace(/^  /gm, '    ') + '\n');
      expect(notesOf(await run({}))).toEqual([
        note('unions.book_format', 'book_format', 'PgBook_format'),
        `Note: unions.edition is typed by the values of its CHECK as edition in zapatos/schema, but its placeholder ` +
        `${join(outDir, 'zapatos/custom/PgEdition.d.ts')} types its columns as 'G', and its CHECK holds 'first'. To ` +
        `type them by the database, update it, or delete it: the next run writes it naming the union.`,
        note('unions.shelf', 'shelf', 'PgShelf'),
      ]);
    });

    it('is noted under moduleNames \'pgcast\' when it holds what a release wrote there', async () => {
      await run({ moduleNames: 'pgcast' });
      const file = join(outDir, 'pgcast/custom/PgCover.d.ts');
      writeFileSync(file, stringPlaceholder('PgCover').replace(`'zapatos/custom'`, `'pgcast/custom'`));
      expect(notesOf(await run({ moduleNames: 'pgcast' }))).toEqual([`Note: unions.cover is typed by the values of its ` +
        `CHECK as cover in pgcast/schema, but its placeholder ${file}, written before, still types its columns. To type ` +
        `them by the database, delete it: the next run writes it naming the union.`]);
      // the zapatos/custom text in a pgcast/custom folder is not what a release wrote there
      writeFileSync(file, stringPlaceholder('PgCover'));
      expect(notesOf(await run({ moduleNames: 'pgcast' }))).toEqual([]);
    });

    // 6.10.0 imported union_mark's namespace, and with it union_top's enum union_mark, under the placeholder's name
    it('is noted as failing to compile when it imports a type of its own name, as 6.10.0 wrote it', async () => {
      const marks = { schemas: { union_top: all, union_mark: all }, unprefixedSchema: 'union_top',
        customTypesTransform: 'my_type' as const };
      const file = join(outDir, 'zapatos/custom/union_mark.d.ts');
      mkdirSync(join(outDir, 'zapatos/custom'), { recursive: true });
      writeFileSync(file, `/*
** Please edit this file as needed **
It's been generated by Zapatos as a custom type definition placeholder, and won't be overwritten
*/

declare module 'zapatos/custom' {
  import type { union_mark } from 'zapatos/schema';
  export type union_mark = union_mark.union_mark;  // replace with your custom type or interface as desired
}
`);
      expect(notesOf(await run(marks))).toEqual([`Note: union_mark.union_mark is typed by the values of its CHECK as ` +
        `union_mark.union_mark in zapatos/schema, and its placeholder ${file}, written before, ` +
        `names it too, but imports union_mark from zapatos/schema, which also declares a type of that name, the ` +
        `placeholder's own: it fails to compile (TS2440). Delete it: the next run writes it naming the union with no import.`]);
      rmSync(file);
      expect(notesOf(await run(marks))).toEqual([]);
      expect(onDisk('union_mark')).toContain(`  export type union_mark = import('zapatos/schema').union_mark.union_mark;  //`);
    });

    it('is rewritten naming the union once deleted, and then never noted', async () => {
      await writeStrings();
      rmSync(join(outDir, 'zapatos/custom/PgBook_format.d.ts'));
      expect(notesOf(await run({}))).not.toContainEqual(note('unions.book_format', 'book_format', 'PgBook_format'));
      expect(onDisk('PgBook_format')).toContain(naming('PgBook_format', 'book_format'));
      expect(notesOf(await run({}))).toEqual([
        note('unions.cover', 'cover', 'PgCover'), note('unions.edition', 'edition', 'PgEdition'),
        note('unions.quirk', 'quirk', 'PgQuirk'), note('unions.shelf', 'shelf', 'PgShelf'),
      ]);
    });

    /** A placeholder of `name` whose module holds `body` in place of the type `string`. */
    const edited = (name: string, body: string, names = 'zapatos') => stringPlaceholder(name)
      .replace(`'zapatos/custom'`, `'${names}/custom'`).replace(`  export type ${name} = string;  // replace with your custom type or interface as desired`, body);
    const writeEdited = (name: string, body: string, names = 'zapatos') => {
      mkdirSync(join(outDir, names, 'custom'), { recursive: true });
      writeFileSync(join(outDir, names, 'custom', name + '.d.ts'), edited(name, body, names));
    };
    const driftNote = (domain: string, union: string, placeholder: string, edit: string, check: string, names = 'zapatos') =>
      `Note: ${domain} is typed by the values of its CHECK as ${union} in ${names}/schema, but its placeholder ` +
      `${join(outDir, names, 'custom', placeholder)}.d.ts types its columns as ${edit}, and its CHECK holds ${check}. To type ` +
      `them by the database, update it, or delete it: the next run writes it naming the union.`;

    it('is noted when it holds a union of literals other than its CHECK\'s, narrower or wider, order and quotes aside', async () => {
      // narrower, refusing what Postgres accepts; wider, its import kept, letting through what Postgres refuses (23514)
      writeEdited('PgBook_format', `  export type PgBook_format = 'hardback' | 'paperback';`);
      writeEdited('PgCover', `  import type { cover } from 'zapatos/schema';\n  export type PgCover = 'matt' | 'gloss' | 'foil';`);
      // in another order, quoted otherwise, a leading | and no semicolon, a value twice: its CHECK's
      writeEdited('PgShelf', `  export type PgShelf =\n    | "bottom"\n    | 'top'\n    | "middle"\n    | 'top'`);
      // escapes read as TypeScript reads them: its CHECK's
      writeEdited('PgQuirk', `  export type PgQuirk = "it's" | 'back\\\\slash' | "two\\nlines" | '' | 'it\\'s';`);
      // comments aside, around the type and among its members, and a value holding // and /*
      writeEdited('PgEdition', `  // the editions we print\n  export type PgEdition = /* 'second' */ 'first' | ` +
        `'a // b' | "c /* d"; /* until 2027 */`);
      const warnings = await run({});
      expect(notesOf(warnings)).toEqual([
        driftNote('unions.book_format', 'book_format', 'PgBook_format', `'hardback' | 'paperback'`,
          `'hardback' | 'paperback' | 'ebook'`),
        driftNote('unions.cover', 'cover', 'PgCover', `'matt' | 'gloss' | 'foil'`, `'matt' | 'gloss'`),
        driftNote('unions.edition', 'edition', 'PgEdition', `'first' | 'a // b' | 'c /* d'`, `'first'`),
      ]);
      // never rewritten
      expect(onDisk('PgCover')).toBe(edited('PgCover',
        `  import type { cover } from 'zapatos/schema';\n  export type PgCover = 'matt' | 'gloss' | 'foil';`));
      const checked: string[] = [];
      await checkFiles({ ...unionsOnly, ...quiet, warningListener: s => checked.push(s), db: db(), outDir });
      expect(notesOf(checked)).toEqual(notesOf(warnings));
    });

    it('is noted under moduleNames \'pgcast\' when it holds a union of literals other than its CHECK\'s', async () => {
      writeEdited('PgCover', `  export type PgCover = 'matt';`, 'pgcast');
      expect(notesOf(await run({ moduleNames: 'pgcast' }))).toEqual([
        driftNote('unions.cover', 'cover', 'PgCover', `'matt'`, `'matt' | 'gloss'`, 'pgcast')]);
      // a zapatos/custom module in a pgcast/custom folder declares nothing pgcast reads
      writeFileSync(join(outDir, 'pgcast/custom/PgCover.d.ts'), edited('PgCover', `  export type PgCover = 'matt';`));
      expect(notesOf(await run({ moduleNames: 'pgcast' }))).toEqual([]);
    });

    it.each([
      ['as generated, naming the union', naming('PgCover', 'cover')],
      ['an alias of the union', `  export type PgCover = import('zapatos/schema').cover;`],
      // the silent way to narrow it: it still follows the CHECK
      ['a narrower type that excludes a value', naming('PgCover', 'cover', `Exclude<cover, 'gloss'>`)],
      ['a member that is no literal', `  export type PgCover = 'matt' | string;`],
      ['null among the members', `  export type PgCover = 'matt' | null;`],
      ['a number among the members', `  export type PgCover = 'matt' | 1;`],
      ['an escape it does not read', `  export type PgCover = 'm\\u0061tt';`],
      ['a template literal', '  export type PgCover = `matt`;'],
      ['an interface beside', `  export type PgCover = 'matt';\n  export interface Extra { a: 1 }`],
      ['the type unexported', `  type PgCover = 'matt';`],
      ['another name', `  export type Cover = 'matt';`],
      ['the type commented out', `  // export type PgCover = 'matt';`],
      ['an unclosed comment', `  export type PgCover = 'matt'; /*`],
      // a quote with no closing one on its line does not compile (TS1002): it is no value, not even ''
      ['an unterminated string', `  export type PgCover = 'matt' | ';`],
      ['an import from an unterminated string', `  import type { cover } from ';\n  export type PgCover = 'matt';`],
    ])('is not noted when it holds %s', async (_, body) => {
      writeEdited('PgCover', body);
      expect(notesOf(await run({}))).toEqual([]);
    });

    /** A placeholder as a run that typed its domain wrote it: naming the union. */
    const unionPlaceholder = (name: string, imported: string, type: string) => stringPlaceholder(name)
      .replace(`  export type ${name} = string;`, naming(name, imported, type));
    const leftOutNote = (domain: string, file: string, union: string, now: string, fresh = 'string') => `Note: ${domain} ` +
      `is not typed by the values of its CHECK, but its placeholder ${file}, written before as its union, still names ` +
      `${union} in zapatos/schema, now ${now}. Delete it: the next run writes it holding ${fresh}.`;
    const isNote = (w: string) => w.includes('is not typed by the values of its CHECK');

    // 7.x with the key on wrote it before the enum "odd format" took its name: it now names the enum's 'wide'
    it.each([
      ['an enum', { schemas: { union_clash: all } }, 'PgOdd_format', 'union_clash.odd_format', 'enum "union_clash"."odd format"'],
      // 'age rating' and age_rating are both union_pair.age_rating, which zapatos/schema no longer declares (TS2694)
      ['another domain, with customTypesTransform my_type', { schemas: { union_pair: all }, customTypesTransform: 'my_type' as const },
        'age_rating', 'union_pair.age_rating', 'no type'],
      ['a type the declarations take', { schemas: { union_fixed: all } }, 'PgTable', 'union_fixed.Table',
        'one of its own declarations'],
    ])('is noted when its domain is left out for %s, and a run that typed it wrote it', async (_, schemas, name, union, now) => {
      const config = { ...schemas, unprefixedSchema: null }, file = join(outDir, 'zapatos/custom', name + '.d.ts');
      const written = unionPlaceholder(name, union.split('.')[0], union);
      mkdirSync(join(outDir, 'zapatos/custom'), { recursive: true });
      writeFileSync(file, written);
      expect((await run(config)).filter(isNote)).toEqual([leftOutNote(union, file, union, now)]);
      expect(onDisk(name)).toBe(written);
      const checked: string[] = [];
      await checkFiles({ ...unionsOnly, ...config, ...quiet, warningListener: s => checked.push(s), db: db(), outDir });
      expect(checked.filter(isNote)).toEqual([leftOutNote(union, file, union, now)]);
      // edited, it is yours: no note
      writeFileSync(file, written.replace(`= ${union};`, `= 'PG';`));
      expect((await run(config)).filter(isNote)).toEqual([]);
      // deleted, it is written holding string, and never noted
      rmSync(file);
      expect((await run(config)).filter(isNote)).toEqual([]);
      expect(onDisk(name)).toBe(stringPlaceholder(name));
    });

    // 7.3.0 with the key on wrote it for union_clash alone; then the enum "odd format" took its name, and union_clash_b's
    // integer domain its placeholder (#42), which a fresh run writes holding number
    it('is noted when its domain is left out, its placeholder shared now, as 7.3.0 wrote it', async () => {
      const config = { schemas: { union_clash: all, union_clash_b: all }, unprefixedSchema: null };
      const file = join(outDir, 'zapatos/custom/PgOdd_format.d.ts');
      const written = `/*
** Please edit this file as needed **
It's been generated by Zapatos as a custom type definition placeholder, and won't be overwritten
*/

declare module 'zapatos/custom' {
  import type { union_clash } from 'zapatos/schema';
  export type PgOdd_format = union_clash.odd_format;  // replace with your custom type or interface as desired
}
`;
      mkdirSync(join(outDir, 'zapatos/custom'), { recursive: true });
      writeFileSync(file, written);
      const enumNow = 'enum "union_clash"."odd format"';
      const clashNote = (typing: string) => 'Note: domain "union_clash"."odd_format" and enum "union_clash"."odd format" ' +
        `are both named odd_format in TypeScript, so the domain is not typed by its CHECK: its placeholder ${typing}. ` +
        'To type them apart, rename one of them in the database.';
      const isClash = (w: string) => w.includes('not typed by its CHECK');
      const warnings = await run(config);
      expect(warnings.filter(isNote)).toEqual([
        leftOutNote('union_clash.odd_format', file, 'union_clash.odd_format', enumNow, 'number')]);
      expect(warnings.filter(isClash)).toEqual([clashNote(
        `PgOdd_format, written before as its union, still names union_clash.odd_format, now ${enumNow}, until deleted`)]);
      expect(onDisk('PgOdd_format')).toBe(written);
      const checked: string[] = [];
      expect(await checkFiles({ ...unionsOnly, ...config, ...quiet, warningListener: s => checked.push(s), db: db(), outDir }))
        .toBe(true);
      expect(checked.filter(isNote)).toEqual(warnings.filter(isNote));
      // deleted, it is written holding number, and the clash note says so
      rmSync(file);
      const fresh = await run(config);
      expect(fresh.filter(isNote)).toEqual([]);
      expect(fresh.filter(isClash)).toEqual([clashNote(
        'PgOdd_format, which it shares with "union_clash_b"."odd_format", types its columns as number')]);
      expect(onDisk('PgOdd_format')).toMatch(/ PgOdd_format = number; /);
    });

    // 7.3.0 with the key on read union_ops.one as a union; it is left out now, its = union_ops's, not pg_catalog's
    it('is noted when its domain is left out for an equality not pg_catalog\'s, as 7.3.0 wrote it', async () => {
      const config = { schemas: { union_ops: all }, unprefixedSchema: null,
        db: { ...db(), options: '-c search_path=union_ops,pg_catalog' } };
      const file = join(outDir, 'zapatos/custom/PgOne.d.ts');
      const written = `/*
** Please edit this file as needed **
It's been generated by Zapatos as a custom type definition placeholder, and won't be overwritten
*/

declare module 'zapatos/custom' {
  import type { union_ops } from 'zapatos/schema';
  export type PgOne = union_ops.one;  // replace with your custom type or interface as desired
}
`;
      mkdirSync(join(outDir, 'zapatos/custom'), { recursive: true });
      writeFileSync(file, written);
      expect((await run(config)).filter(isNote)).toEqual([leftOutNote('union_ops.one', file, 'union_ops.one', 'no type')]);
      expect(onDisk('PgOne')).toBe(written);
      rmSync(file);
      expect((await run(config)).filter(isNote)).toEqual([]);
      expect(onDisk('PgOne')).toBe(stringPlaceholder('PgOne'));
    });

    it('gives no note when the placeholder is what the run writes', async () => {
      expect(notesOf(await run({}))).toEqual([]);
      expect(notesOf(await run({}))).toEqual([]);
    });
  });

  it('reads the domains in one query, of the run\'s schemas only', async () => {
    const debug: string[] = [];
    await tsForConfig(finaliseConfig({ ...unionsOnly, ...quiet, db: db() }), s => debug.push(s));
    const queries = debug.filter(s => s.startsWith('>>> query ') && s.includes('pg_constraint c ON c.contypid'));
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('+ [["unions"]]');
  });
});

describe('column comments', () => {
  /** The comment lines of each column's JSDoc in the `Selectable` of `table`, their indentation trimmed. */
  const commentLines = (schema: string, table: string) => {
    const block = tableBlock(schema, table);
    const selectable = block.slice(block.indexOf('interface Selectable {'), block.indexOf('interface JSONSelectable {'));
    // a JSDoc: `* **name**`, `*`, the comment lines, then `* - <type>`, `* - <nullability>` and the line of `*/`
    return Object.fromEntries([...selectable.matchAll(/\/\*\*\n([\s\S]*?)\*\/\n\s*(\w+)/g)].map(([, doc, column]) =>
      [column, doc.split('\n').map(line => line.trimStart()).slice(2, -3)]));
  };

  it('puts every line of a multi-line comment behind its own *', async () => {
    const { ts: schema } = await codegen(main);
    expect(commentLines(schema, 'users').manager_id).toEqual(['* Line manager.', '* Nullable: the top of the tree has none.']);
  });

  it('prefixes every line whatever its line break, on a table and a materialized view', async () => {
    // tsForConfig() reads through its own connection: the schema is committed, then dropped
    await t.pool.query(String.raw`
      CREATE SCHEMA comment_lines;
      CREATE TABLE comment_lines.notes (lf int, crlf int, cr int, blank int, trail int, lead int, indented int, one int, ls int, ps int);
      COMMENT ON COLUMN comment_lines.notes.lf IS E'First line\nsecond line';
      COMMENT ON COLUMN comment_lines.notes.crlf IS E'First line\r\nsecond line';
      COMMENT ON COLUMN comment_lines.notes.cr IS E'First line\rsecond line';
      COMMENT ON COLUMN comment_lines.notes.blank IS E'Paragraph one\n\nParagraph two';
      COMMENT ON COLUMN comment_lines.notes.trail IS E'Ends with a line break\n';
      COMMENT ON COLUMN comment_lines.notes.lead IS E'\nStarts with a line break';
      COMMENT ON COLUMN comment_lines.notes.indented IS E'A list:\n  - one\n  - two';
      COMMENT ON COLUMN comment_lines.notes.one IS 'A single line';
      COMMENT ON COLUMN comment_lines.notes.ls IS E'Before\u2028after';
      COMMENT ON COLUMN comment_lines.notes.ps IS E'Before\u2029after';
      CREATE MATERIALIZED VIEW comment_lines.note_totals AS SELECT count(*) AS n FROM comment_lines.notes;
      COMMENT ON COLUMN comment_lines.note_totals.n IS E'Count of notes\nrefreshed on demand';`);
    try {
      const { ts: schema } = await codegen({ schemas: { comment_lines: all } });
      expect({ ...commentLines(schema, 'notes'), ...commentLines(schema, 'note_totals') }).toEqual({
        lf: ['* First line', '* second line'],
        crlf: ['* First line', '* second line'],
        cr: ['* First line', '* second line'],
        blank: ['* Paragraph one', '* ', '* Paragraph two'],
        trail: ['* Ends with a line break', '* '],
        lead: ['* ', '* Starts with a line break'],
        indented: ['* A list:', '*   - one', '*   - two'],
        one: ['* A single line'],
        // one line, as under Zapatos 6.6.1: TypeScript does not end a JSDoc line at U+2028 or U+2029, nor
        // does the namespace's indentation now, which 6.6.1 wrote after them (#481)
        ls: ['* Before\u2028after'],
        ps: ['* Before\u2029after'],
        n: ['* Count of notes', '* refreshed on demand'],
      });
      expect(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA comment_lines CASCADE');
    }
  });

  it('prefixes every line of a multi-line default, in an unprefixed and a prefixed schema', async () => {
    /** Each column's JSDoc in the `Selectable` of `table`, from its default line to its end, indentation trimmed. */
    const defaultLines = (schema: string, table: string) => {
      const block = tableBlock(schema, table);
      const selectable = block.slice(block.indexOf('interface Selectable {'), block.indexOf('interface JSONSelectable {'));
      return Object.fromEntries([...selectable.matchAll(/\/\*\*\n([\s\S]*?)\*\/\n\s*(\w+)/g)].map(([, doc, column]) => {
        const lines = doc.split('\n').map(line => line.trimStart());
        return [column, lines.slice(lines.findIndex(line => line.includes(', default: ')), -1)];
      }));
    };
    const columns = (schema: string) => String.raw`lf text DEFAULT E'two\nlines', crlf text DEFAULT E'two\r\nlines', cr text DEFAULT E'two\rlines',
      blank text DEFAULT E'a\n\nb', trail text DEFAULT E'ends\n', lead text DEFAULT E'\nstarts',
      indented text DEFAULT E'a\n  b', star text DEFAULT E'a\n* b', arr text[] DEFAULT ARRAY[E'a\nb'],
      seq bigint DEFAULT nextval(E'${schema}."two\nlines"'), closer text DEFAULT E'a\n*/ b', tagged text DEFAULT E'a\nb',
      one text DEFAULT 'single line', at text DEFAULT 'a @x', ls text DEFAULT E'a\u2028b'`;
    // tsForConfig() reads through its own connection: the schemas are committed, then dropped
    await t.pool.query(String.raw`
      CREATE SCHEMA default_lines;
      CREATE SCHEMA default_lines_ns;
      CREATE SEQUENCE default_lines."two${'\n'}lines";
      CREATE TABLE default_lines.unprefixed (${columns('default_lines')});
      CREATE SEQUENCE default_lines_ns."two${'\n'}lines";
      CREATE TABLE default_lines_ns.prefixed (${columns('default_lines_ns')});
      COMMENT ON COLUMN default_lines.unprefixed.tagged IS E'Old.\n@deprecated use lf';
      COMMENT ON COLUMN default_lines_ns.prefixed.tagged IS E'Old.\n@deprecated use lf';`);
    try {
      const { ts: schema } = await codegen({ schemas: { default_lines: all, default_lines_ns: all }, unprefixedSchema: 'default_lines' });
      const expected = (sequence: string) => ({
        lf: ["* - Nullable, default: `'two", "* lines'::text`"],
        crlf: ["* - Nullable, default: `'two", "* lines'::text`"],
        cr: ["* - Nullable, default: `'two", "* lines'::text`"],
        blank: ["* - Nullable, default: `'a", '* ', "* b'::text`"],
        trail: ["* - Nullable, default: `'ends", "* '::text`"],
        lead: ["* - Nullable, default: `'", "* starts'::text`"],
        // its indentation, and a * it starts with, kept behind the JSDoc's own *
        indented: ["* - Nullable, default: `'a", "*   b'::text`"],
        star: ["* - Nullable, default: `'a", "* * b'::text`"],
        arr: ["* - Nullable, default: `ARRAY['a", "* b'::text]`"],
        seq: [`* - Nullable, default: \`nextval('${sequence}"two`, `* lines"'::regclass)\``],
        closer: ["* - Nullable, default: `'a", "* *\\/ b'::text`"],
        // the comment's tag still after the generated lines (#309)
        tagged: ["* - Nullable, default: `'a", "* b'::text`", '*', '* @deprecated use lf'],
        // one line: as under Zapatos 6.6.1, byte for byte
        one: ["* - Nullable, default: `'single line'::text`"],
        at: ["* - Nullable, default: `'a @x'::text`"],
        // one line too at U+2028, at which no JSDoc line ends, and no namespace's indentation after it (#481)
        ls: [`* - Nullable, default: \`'a\u2028b'::text\``],
      });
      expect.soft(defaultLines(schema, 'unprefixed')).toEqual(expected('default_lines.'));
      expect.soft(defaultLines(schema, 'prefixed')).toEqual(expected('default_lines_ns.'));
      expect.soft(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA default_lines, default_lines_ns CASCADE');
    }
  });

  it('writes a comment holding */ with its */ escaped, every line behind its own *', async () => {
    // a */ would end the JSDoc: Zapatos 6.6.1 wrote it as it is, and only a /* after it kept the file parsing
    await t.pool.query(String.raw`
      CREATE SCHEMA comment_closer;
      CREATE TABLE comment_closer.notes (reopen int, later int, plain int);
      COMMENT ON COLUMN comment_closer.notes.reopen IS E'Closes here */\n/* and reopens';
      COMMENT ON COLUMN comment_closer.notes.later IS E'line one\nCloses */\n/* reopens';
      COMMENT ON COLUMN comment_closer.notes.plain IS E'First line\nsecond line';`);
    try {
      const { ts: schema } = await codegen({ schemas: { comment_closer: all } });
      expect.soft(commentLines(schema, 'notes')).toEqual({
        reopen: ['* Closes here *\\/', '* /* and reopens'],
        later: ['* line one', '* Closes *\\/', '* /* reopens'],
        plain: ['* First line', '* second line'],
      });
      expect.soft(schema).toMatch(/\* Closes here \*\\\/\n +\* \/\* and reopens\n/);  // the line after it, behind its *
      expect.soft(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA comment_closer CASCADE');
    }
  });

  it('keeps the comments of views, foreign tables and partitioned tables', async () => {
    const { ts: schema } = await codegen(main);
    expect({
      kind: commentLines(schema, 'events').kind,
      line: commentLines(schema, 'imported_lines').line,
      display_name: commentLines(schema, 'active_users').display_name,
    }).toEqual({
      kind: ['* Partitioned table column comment'],
      line: ['* Foreign table column comment'],
      display_name: ['* View column comment'],
    });
  });

  it('gives each relation its own comments, and invents none', async () => {
    // Postgres copies no comment to a partition, an inheriting table or a view
    await t.pool.query(String.raw`
      CREATE SCHEMA comment_kinds;
      CREATE TABLE comment_kinds.shows (id int NOT NULL, kind text NOT NULL, note text) PARTITION BY LIST (kind);
      COMMENT ON COLUMN comment_kinds.shows.kind IS 'Kind of show';
      COMMENT ON COLUMN comment_kinds.shows.note IS E'Free note\nover two lines';
      CREATE TABLE comment_kinds.shows_live PARTITION OF comment_kinds.shows FOR VALUES IN ('live');
      COMMENT ON COLUMN comment_kinds.shows_live.note IS 'Note on a live show';
      CREATE TABLE comment_kinds.shows_film PARTITION OF comment_kinds.shows FOR VALUES IN ('film');
      CREATE TABLE comment_kinds.shows_other (note text, kind text NOT NULL, id int NOT NULL);
      COMMENT ON COLUMN comment_kinds.shows_other.id IS 'Third column here, first in shows';
      ALTER TABLE comment_kinds.shows ATTACH PARTITION comment_kinds.shows_other DEFAULT;
      CREATE TABLE comment_kinds.parent_t (a int, b int);
      COMMENT ON COLUMN comment_kinds.parent_t.a IS 'Parent a';
      CREATE TABLE comment_kinds.child_t (c int) INHERITS (comment_kinds.parent_t);
      COMMENT ON COLUMN comment_kinds.child_t.b IS 'Child b';
      CREATE VIEW comment_kinds.parent_view AS SELECT a, b FROM comment_kinds.parent_t;
      CREATE VIEW comment_kinds.own_view AS SELECT a AS va, b AS vb FROM comment_kinds.parent_t;
      COMMENT ON COLUMN comment_kinds.own_view.vb IS 'View vb';
      CREATE FOREIGN TABLE comment_kinds.lines (line text, n int) SERVER fixture_files OPTIONS (filename '/dev/null');
      COMMENT ON COLUMN comment_kinds.lines.n IS 'Foreign n';`);
    try {
      const { ts: schema } = await codegen({ schemas: { comment_kinds: all } });
      const relations = ['shows', 'shows_live', 'shows_film', 'shows_other', 'parent_t', 'child_t', 'parent_view', 'own_view', 'lines'];
      expect(Object.fromEntries(relations.map(rel => [rel, commentLines(schema, rel)]))).toEqual({
        shows: { id: [], kind: ['* Kind of show'], note: ['* Free note', '* over two lines'] },
        shows_live: { id: [], kind: [], note: ['* Note on a live show'] },
        shows_film: { id: [], kind: [], note: [] },
        shows_other: { id: ['* Third column here, first in shows'], kind: [], note: [] },
        parent_t: { a: ['* Parent a'], b: [] },
        child_t: { a: [], b: ['* Child b'], c: [] },
        parent_view: { a: [], b: [] },
        own_view: { va: [], vb: ['* View vb'] },
        lines: { line: [], n: ['* Foreign n'] },
      });
      expect(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA comment_kinds CASCADE');
    }
  });

  it('escapes a comment holding */ on every kind of relation, a materialized view included', async () => {
    await t.pool.query(String.raw`
      CREATE SCHEMA comment_kinds_closer;
      CREATE TABLE comment_kinds_closer.t (x int);
      COMMENT ON COLUMN comment_kinds_closer.t.x IS E'Closes */\n/* reopens';
      CREATE VIEW comment_kinds_closer.v AS SELECT 1 AS x, 2 AS y, 3 AS z;
      COMMENT ON COLUMN comment_kinds_closer.v.x IS 'Ends */ early';
      COMMENT ON COLUMN comment_kinds_closer.v.y IS E'Closes */\n/* reopens';
      COMMENT ON COLUMN comment_kinds_closer.v.z IS 'Plain';
      CREATE FOREIGN TABLE comment_kinds_closer.f (x text, y text) SERVER fixture_files OPTIONS (filename '/dev/null');
      COMMENT ON COLUMN comment_kinds_closer.f.x IS 'Ends */ early';
      COMMENT ON COLUMN comment_kinds_closer.f.y IS 'Plain';
      CREATE TABLE comment_kinds_closer.p (x int, y int) PARTITION BY RANGE (x);
      COMMENT ON COLUMN comment_kinds_closer.p.x IS 'Ends */ early';
      COMMENT ON COLUMN comment_kinds_closer.p.y IS 'Plain';
      CREATE MATERIALIZED VIEW comment_kinds_closer.m AS SELECT 1 AS x, 2 AS y;
      COMMENT ON COLUMN comment_kinds_closer.m.x IS 'Ends */ early';
      COMMENT ON COLUMN comment_kinds_closer.m.y IS E'Closes */\n/* reopens';`);
    try {
      const { ts: schema } = await codegen({ schemas: { comment_kinds_closer: all } });
      expect.soft(Object.fromEntries(['t', 'v', 'f', 'p', 'm'].map(rel => [rel, commentLines(schema, rel)]))).toEqual({
        t: { x: ['* Closes *\\/', '* /* reopens'] },
        v: { x: ['* Ends *\\/ early'], y: ['* Closes *\\/', '* /* reopens'], z: ['* Plain'] },
        f: { x: ['* Ends *\\/ early'], y: ['* Plain'] },
        p: { x: ['* Ends *\\/ early'], y: ['* Plain'] },
        m: { x: ['* Ends *\\/ early'], y: ['* Closes *\\/', '* /* reopens'] },
      });
      expect.soft(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA comment_kinds_closer CASCADE');
    }
  });

  describe('a comment holding a JSDoc tag', () => {
    /** Each column's JSDoc as TypeScript reads it, by interface: its text and its tags, as the editor's hover shows them. */
    const hovers = (schema: string, table: string) => {
      const
        // an inline `{@link name text}` as TypeScript writes it back
        text = (comment: string | ts.NodeArray<ts.JSDocComment> | undefined) => ts.getTextOfJSDocComment(comment) ?? '',
        source = ts.createSourceFile('schema.d.ts', schema, ts.ScriptTarget.Latest, true),
        found: Record<string, Record<string, { text: string, tags: string[] }>> = {},
        visit = (node: ts.Node): void => {
          if (ts.isPropertySignature(node) && ts.isInterfaceDeclaration(node.parent) &&
            ts.isModuleBlock(node.parent.parent) && node.parent.parent.parent.name.text === table) {
            const doc = node.getChildren().find(ts.isJSDoc)!;
            (found[node.parent.name.text] ??= {})[node.name.getText()] = {
              text: text(doc.comment),
              // `@see` reads its first word as a name, the rest as its text
              tags: (doc.tags ?? []).map(tag =>
                `@${tag.tagName.text} ${ts.isJSDocSeeTag(tag) && tag.name ? tag.name.getText() : ''}${text(tag.comment)}`.trimEnd()),
            };
          }
          ts.forEachChild(node, visit);
        };
      visit(source);
      return found;
    };

    // tsForConfig() reads through its own connection: the schema is committed, then dropped
    beforeAll(() => t.pool.query(String.raw`
      CREATE SCHEMA comment_tags;
      CREATE TABLE comment_tags.roles (
        dep int, first int, indented int, crlf int, two int, mid int, kept int, seen int, after int,
        email int, spaced int, ticked int, linked int, linkcode int, linkplain int, unclosed int,
        runs int, bare int, runtag int, asked int);
      COMMENT ON COLUMN comment_tags.roles.dep IS E'Billing order.\n@deprecated use lead';
      COMMENT ON COLUMN comment_tags.roles.first IS '@deprecated use lead';
      COMMENT ON COLUMN comment_tags.roles.indented IS E'Billing order.\n  @deprecated use lead';
      COMMENT ON COLUMN comment_tags.roles.crlf IS E'Billing order.\r\n@deprecated use lead';
      COMMENT ON COLUMN comment_tags.roles.two IS E'Billing order.\n@deprecated use lead\n@see lead';
      COMMENT ON COLUMN comment_tags.roles.mid IS E'Billing order.\nSince 2026 @deprecated use lead';
      COMMENT ON COLUMN comment_tags.roles.kept IS E'@deprecated use lead\nkept for old credits';
      COMMENT ON COLUMN comment_tags.roles.seen IS '{@see lead @casting}';
      COMMENT ON COLUMN comment_tags.roles.after IS '{@link lead} or @casting';
      COMMENT ON COLUMN comment_tags.roles.email IS 'Ask casting@example.com';
      COMMENT ON COLUMN comment_tags.roles.spaced IS 'Fee @ 5 a day';
      COMMENT ON COLUMN comment_tags.roles.ticked IS E'Billing order.\n\`@deprecated\` is not a tag';
      COMMENT ON COLUMN comment_tags.roles.linked IS '{@link lead see @casting}';
      COMMENT ON COLUMN comment_tags.roles.linkcode IS '{@linkcode lead see @casting}';
      COMMENT ON COLUMN comment_tags.roles.linkplain IS '{@linkplain lead see @casting}';
      COMMENT ON COLUMN comment_tags.roles.unclosed IS '{@link lead see @casting';
      COMMENT ON COLUMN comment_tags.roles.runs IS E'{@link lead\nsee @casting}';
      COMMENT ON COLUMN comment_tags.roles.bare IS E'{@link\nsee @casting}';
      COMMENT ON COLUMN comment_tags.roles.runtag IS E'{@link lead\n@deprecated use lead';
      COMMENT ON COLUMN comment_tags.roles.asked IS E'See {@link lead\nthe lead, ask @casting}';`));
    afterAll(() => t.pool.query('DROP SCHEMA comment_tags CASCADE'));

    it('keeps the type and nullability lines out of the tag, and keeps the tag', async () => {
      const
        { ts: schema } = await codegen({ schemas: { comment_tags: all } }),
        { Selectable, ...others } = hovers(schema, 'roles'),
        generated = '- `int4` in database\n- Nullable, no default';
      expect.soft(Selectable).toEqual({
        dep: { text: `**comment_tags.roles.dep**\n\nBilling order.\n${generated}`, tags: ['@deprecated use lead'] },
        // nothing before the tag: the name, then the generated lines, as for a column without a comment
        first: { text: `**comment_tags.roles.first**\n${generated}`, tags: ['@deprecated use lead'] },
        indented: { text: `**comment_tags.roles.indented**\n\nBilling order.\n${generated}`, tags: ['@deprecated use lead'] },
        crlf: { text: `**comment_tags.roles.crlf**\n\nBilling order.\n${generated}`, tags: ['@deprecated use lead'] },
        two: { text: `**comment_tags.roles.two**\n\nBilling order.\n${generated}`, tags: ['@deprecated use lead', '@see lead'] },
        // TypeScript also starts a tag at an @ after a space, in the middle of a line
        mid: { text: `**comment_tags.roles.mid**\n\nBilling order.\n${generated}\n\nSince 2026`, tags: ['@deprecated use lead'] },
        kept: { text: `**comment_tags.roles.kept**\n${generated}`, tags: ['@deprecated use lead\nkept for old credits'] },
        // {@see} is no inline link: the @ after its space starts a tag, as after an inline link's closing }
        seen: { text: `**comment_tags.roles.seen**\n${generated}\n\n{@see lead`, tags: ['@casting }'] },
        after: { text: `**comment_tags.roles.after**\n${generated}\n\n{@link lead} or`, tags: ['@casting'] },
        email: { text: `**comment_tags.roles.email**\n\nAsk casting@example.com\n${generated}`, tags: [] },
        spaced: { text: `**comment_tags.roles.spaced**\n\nFee @ 5 a day\n${generated}`, tags: [] },
        ticked: { text: `**comment_tags.roles.ticked**\n\nBilling order.\n\`@deprecated\` is not a tag\n${generated}`, tags: [] },
        // an @ inside an inline link, closed or not, is the link's text
        linked: { text: `**comment_tags.roles.linked**\n\n{@link lead see @casting}\n${generated}`, tags: [] },
        linkcode: { text: `**comment_tags.roles.linkcode**\n\n{@linkcode lead see @casting}\n${generated}`, tags: [] },
        linkplain: { text: `**comment_tags.roles.linkplain**\n\n{@linkplain lead see @casting}\n${generated}`, tags: [] },
        // unclosed, the link takes in the line break and the next line's *, which TypeScript reads as on master
        unclosed: { text: `**comment_tags.roles.unclosed**\n\n{@link lead see @casting}        * ${generated}`, tags: [] },
        // a link whose line ends on {@link or on its name runs on through the next line, * included
        runs: { text: `**comment_tags.roles.runs**\n\n{@link lead * see @casting}\n${generated}`, tags: [] },
        bare: { text: `**comment_tags.roles.bare**\n\n{@link  * see @casting}\n${generated}`, tags: [] },
        runtag: { text: `**comment_tags.roles.runtag**\n\n{@link lead * @deprecated use lead}        * ${generated}`, tags: [] },
        asked: { text: `**comment_tags.roles.asked**\n\nSee {@link lead * the lead, ask @casting}\n${generated}`, tags: [] },
      });
      // the same JSDoc on every interface that has the column
      expect.soft(Object.keys(others)).toEqual(['JSONSelectable', 'Whereable', 'Insertable', 'Updatable']);
      for (const columns of Object.values(others)) expect.soft(columns).toEqual(Selectable);
      expect.soft(syntaxErrors(schema)).toEqual([]);
    });

    it('writes the lines before the tag, the generated lines, a * line, then the tag lines', async () => {
      const { ts: schema } = await codegen({ schemas: { comment_tags: all } });
      expect.soft(schema).toContain([
        '* **comment_tags.roles.two**',
        '*',
        '* Billing order.',
        '* - `int4` in database',
        '* - Nullable, no default',
        '*',
        '* @deprecated use lead',
        '* @see lead',
        '*/',
      ].join('\n        '));
      // a comment without a tag keeps its JSDoc as it was: the comment's lines, then the generated ones
      expect.soft(commentLines(schema, 'roles').spaced).toEqual(['* Fee @ 5 a day']);
      expect.soft(commentLines(schema, 'roles').unclosed).toEqual(['* {@link lead see @casting']);
      expect.soft(commentLines(schema, 'roles').runs).toEqual(['* {@link lead', '* see @casting}']);
      expect.soft(commentLines(schema, 'roles').bare).toEqual(['* {@link', '* see @casting}']);
      expect.soft(commentLines(schema, 'roles').runtag).toEqual(['* {@link lead', '* @deprecated use lead']);
      expect.soft(commentLines(schema, 'roles').asked).toEqual(['* See {@link lead', '* the lead, ask @casting}']);
    });
  });
});

describe('quotes and */', () => {
  // a schema of its own, committed to this file's database: no other test configures it
  beforeAll(() => t.pool.query(String.raw`
    CREATE SCHEMA quoting;
    CREATE TYPE quoting.marks AS ENUM ('back\slash', 'trail\', 'it''s');
    CREATE DOMAIN quoting."code*/" AS text;
    CREATE TABLE quoting.takes ("back\slash" int, "say ""cut""" int, m quoting.marks, code quoting."code*/");
    CREATE UNIQUE INDEX "idx\back" ON quoting.takes ("back\slash");
  `));
  afterAll(() => t.pool.query('DROP SCHEMA quoting CASCADE'));

  it('edge: writes */ as *\\/ in a column name, a DEFAULT and a comment', async () => {
    const { ts: schema } = await codegen({ schemas: { edge: all } });
    expect.soft(schema).toContain('* **edge.odd table.*\\/**');
    expect.soft(schema).toContain("* - Nullable, default: `'*\\/'::text`");
    expect.soft(schema).toContain('* Column comment with *\\/ inside');
    expect.soft(schema).not.toMatch(/\*\/\*\*|'\*\/'|with \*\/ inside/);
  });

  it('escapes the */ that the ** before a name makes with its leading /, prefixed or not', async () => {
    await t.pool.query(`
      CREATE SCHEMA "/lead";
      CREATE TABLE "/lead".films (id int);
      CREATE SCHEMA slash_reels;
      CREATE TABLE slash_reels."/reels" (id int);`);
    try {
      const { ts: schema } = await codegen({ schemas: { '/lead': all, slash_reels: all }, unprefixedSchema: 'slash_reels' });
      expect.soft(schema).toContain('* **\\/lead.films**\n');
      expect.soft(schema).toContain('* **\\/lead.films.id**\n');
      expect.soft(schema).toContain('* **\\/reels**\n');
      expect.soft(schema).toContain('* **\\/reels.id**\n');
      expect.soft(schema).not.toMatch(/\*\*\//);
      expect.soft(syntaxErrors(schema)).toEqual([]);  // its namespaces legalised: _lead, _reels
    } finally {
      await t.pool.query('DROP SCHEMA "/lead" CASCADE; DROP SCHEMA slash_reels CASCADE');
    }
  });

  it('escapes a quote and a backslash in a label, an index and a column name, and */ in a type name', async () => {
    const { ts: schema } = await codegen({ schemas: { quoting: all }, constraintNames: true });
    expect.soft(schema).toContain(`export type marks = 'back\\\\slash' | 'trail\\\\' | 'it\\'s';`);
    expect.soft(schema).toContain(`export type marks = ['back\\\\slash', 'trail\\\\', 'it\\'s'];`);
    expect.soft(schema).toContain('"back\\\\slash": number | null;');
    expect.soft(schema).toContain('"say \\"cut\\"": number | null;');
    expect.soft(schema).toContain(`export type Constraint = 'idx\\\\back';`);
    expect.soft(schema).toContain('* - `code*\\/` (base type: `text`) in database');
    expect.soft(syntaxErrors(schema)).toEqual([]);
  });

  it('escapes a backslash before a digit in a label, which TypeScript reads as an octal escape', async () => {
    await t.pool.query(String.raw`
      CREATE SCHEMA octal;
      CREATE TYPE octal.reels AS ENUM ('a\1', 'b\8');
      CREATE TABLE octal.takes (r octal.reels);`);
    try {
      const { ts: schema } = await codegen({ schemas: { octal: all } });
      expect.soft(schema).toContain(`export type reels = 'a\\\\1' | 'b\\\\8';`);
      expect.soft(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA octal CASCADE');
    }
  });
});

describe('awkward names', () => {
  // a schema of its own, committed to this file's database: no other test configures it
  beforeAll(() => t.pool.query(String.raw`
    CREATE SCHEMA "box-office";
    CREATE TYPE "box-office".string AS ENUM ('b', 'a');
    CREATE TABLE "box-office"."2nd take" (id int);
    CREATE TABLE "box-office".keyof (s "box-office".string, ss "box-office".string[]);
    CREATE TABLE "box-office"."it's\here" (id int);
  `));
  afterAll(() => t.pool.query('DROP SCHEMA "box-office" CASCADE'));

  it('edge: names a relation or an enum that TypeScript refuses with a legal identifier, its real name in strings', async () => {
    const { ts: schema } = await codegen({ schemas: { edge: all } });
    expect.soft(schema).toContain('export namespace odd_table {');
    expect.soft(schema).toContain('export namespace class_ {');
    expect.soft(schema).toContain(`export type traffic_light = 'red' | 'amber\\'s' | 'green light';`);
    expect.soft(schema).toContain(`export type traffic_light = ['red', 'amber\\'s', 'green light'];`);
    expect.soft(schema).toContain('light: traffic_light | null;');
    expect.soft(schema).toContain('export type Table = class_.Table | odd_table.Table;');
    expect.soft(schema).toContain(`export type Table = 'edge.odd table';`);
    expect.soft(schema).toContain('"edge.odd table": edge.odd_table.Selectable;');
    expect.soft(schema).toContain('"edge.class": edge.class_.Selectable;');
    expect.soft(syntaxErrors(schema)).toEqual([]);
  });

  it("legalises a schema name, a leading digit and a type operator, but keeps an enum named after a TypeScript type", async () => {
    const { ts: schema } = await codegen({ schemas: { 'box-office': all } });
    expect.soft(schema).toContain('export namespace box_office {');
    expect.soft(schema).toContain('export namespace _2nd_take {');
    expect.soft(schema).toContain('export namespace keyof_ {');
    expect.soft(schema).toContain('export namespace it_s_here {');
    expect.soft(schema).toContain(`export type string = 'b' | 'a';`);
    expect.soft(schema).toContain('s: string | null;');
    expect.soft(schema).toContain('ss: string[] | null;');
    expect.soft(schema).toContain(`export type Schema = 'box-office';`);
    expect.soft(schema).toContain('"box-office.keyof": box_office.keyof_.Selectable;');
    expect.soft(schema).toContain('export type AllBaseTables = [...box_office.AllBaseTables];');
    expect.soft(schema).toContain(`export type Table = 'box-office.it\\'s\\\\here';`);
    expect.soft(schema).toContain(`"box-office.it's\\\\here": box_office.it_s_here.Selectable;`);
    expect.soft(syntaxErrors(schema)).toEqual([]);
  });

  it('escapes */ in the header of a schema, whose namespace is legalised', async () => {
    await t.pool.query('CREATE SCHEMA "cut*/here"; CREATE TABLE "cut*/here".takes (id int);');
    try {
      const { ts: schema } = await codegen({ schemas: { 'cut*/here': all } });
      expect.soft(schema).toContain('/* === schema: cut*\\/here === */');
      expect.soft(schema).toContain('export namespace cut_here {');
      expect.soft(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA "cut*/here" CASCADE');
    }
  });

  it('prefixes every line of a name holding a line break, in an unprefixed and a prefixed schema', async () => {
    /** Each JSDoc of the namespace `name` in `schema` and of its `Selectable`'s members, by member name: its lines, indentation trimmed. */
    const docsOf = (schema: string, name: string) => {
      const
        lines = (node: ts.Node) => (node as { jsDoc?: ts.JSDoc[] }).jsDoc![0].getText().split(/\r\n?|\n/).map(line => line.trimStart()),
        find = (node: ts.Node): ts.ModuleDeclaration | undefined =>
          ts.isModuleDeclaration(node) && node.name.text === name ? node : ts.forEachChild(node, find),
        namespace = find(ts.createSourceFile('schema.ts', schema, ts.ScriptTarget.Latest, true))!,
        selectable = (namespace.body as ts.ModuleBlock).statements.find(s => ts.isInterfaceDeclaration(s) && s.name.text === 'Selectable') as ts.InterfaceDeclaration;
      return { relation: lines(namespace), ...Object.fromEntries(selectable.members.map(m => [(m.name as ts.StringLiteral | ts.Identifier).text, lines(m)])) } as Record<string, string[]>;
    };
    const ddl = (schema: string) => `
      CREATE SCHEMA ${schema};
      CREATE DOMAIN ${schema}."dom${'\n'}name" AS text;
      CREATE TYPE ${schema}."enum${'\r\n'}name" AS ENUM ('x');
      CREATE TYPE ${schema}."comp${'\r'}name" AS (a int);
      CREATE TABLE ${schema}."two${'\n'}lines" ("col${'\r\n'}name" int, "col${'\r'}name" int, d ${schema}."dom${'\n'}name",
        e ${schema}."enum${'\r\n'}name", ea ${schema}."enum${'\r\n'}name"[], t ${schema}."comp${'\r'}name", "one line" int);
      CREATE MATERIALIZED VIEW ${schema}."view${'\n'}name" AS SELECT "col${'\r\n'}name" FROM ${schema}."two${'\n'}lines";`;
    // tsForConfig() reads through its own connection: the schemas are committed, then dropped
    await t.pool.query(ddl('line_names') + ddl(`"name${'\r\n'}lines"`));
    try {
      const { ts: schema } = await codegen({ schemas: { line_names: all, [`name${'\r\n'}lines`]: all }, unprefixedSchema: 'line_names' });
      const expected = (prefixed: boolean) => {
        // the title, its last line ending with `last`: an unprefixed schema names no schema in a JSDoc
        const
          title = (relation: string[], ...last: string[]) => {
            const lines = [...prefixed ? ['* **name', `* lines.${relation[0]}`] : [`* **${relation[0]}`], ...relation.slice(1).map(l => `* ${l}`)];
            return last.length ? [...lines.slice(0, -1), lines.at(-1) + '.' + last[0], ...last.slice(1).map(l => `* ${l}`)] : lines;
          },
          column = (last: string[], type: string[], rest = ['* - Nullable, no default']) =>
            ['/**', ...title(['two', 'lines'], ...last), ...type, ...rest, '*/'],
          int4 = ['* - `int4` in database'];
        return {
          relation: ['/**', ...title(['two', 'lines**']), '* - Table in database', '*/'],
          [`col${'\r\n'}name`]: column(['col', 'name**'], int4),
          [`col${'\r'}name`]: column(['col', 'name**'], int4),
          d: column(['d**'], ['* - `dom', '* name` (base type: `text`) in database']),
          e: column(['e**'], ['* - `enum', '* name` in database']),
          ea: column(['ea**'], ['* - `_enum', '* name` in database']),
          t: column(['t**'], ['* - `comp', '* name` in database']),
          // a name on one line: as under Zapatos 6.6.1, byte for byte
          'one line': column(['one line**'], int4),
        };
      };
      expect.soft(docsOf(schema, 'two_lines')).toEqual(expected(false));
      expect.soft(docsOf(schema.slice(schema.indexOf('export namespace name_lines {')), 'two_lines'))
        .toEqual(expected(true));
      // and a materialised view's column, whose JSDoc reads the name through another query
      expect.soft(docsOf(schema, 'view_name')[`col${'\r\n'}name`])
        .toEqual(['/**', '* **view', '* name.col', '* name**', '* - `int4` in database', '* - Materialized view column', '*/']);
      expect.soft(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query(`DROP SCHEMA line_names, "name${'\r\n'}lines" CASCADE`);
    }
  });

  it('keeps the namespace indentation out of a name holding U+2028 or U+2029, in an unprefixed and a prefixed schema', async () => {
    // JavaScript's multiline ^ also matches after U+2028 and U+2029, which TypeScript reads inside a string or a JSDoc
    const [ls, ps] = ['\u2028', '\u2029'];
    /** Every string literal of `schema` holding a separator, as TypeScript reads it: a name, a key, a label. */
    const separated = (schema: string) => {
      const found = new Set<string>();
      const visit = (node: ts.Node): void => {
        if (ts.isStringLiteral(node) && /[\u2028\u2029]/.test(node.text)) found.add(node.text);
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile('schema.ts', schema, ts.ScriptTarget.Latest, true));
      return [...found].sort();
    };
    const ddl = (schema: string) => `
      CREATE SCHEMA ${schema};
      CREATE TYPE ${schema}.reels AS ENUM ('l${ls}m', '${ps}lead');
      CREATE DOMAIN ${schema}."d${ps}x" AS text;
      CREATE TABLE ${schema}."a${ls}rel" (id int, "c${ls}x" int, "c${ps} x" int, "c${ls}" int, r ${schema}.reels,
        d ${schema}."d${ps}x", noted int, dflt text DEFAULT 'a${ls}b', CONSTRAINT "i${ls}x" UNIQUE (id));
      COMMENT ON COLUMN ${schema}."a${ls}rel".noted IS 'one${ls}two';
      CREATE MATERIALIZED VIEW ${schema}."m${ps}x" AS SELECT "c${ls}x" FROM ${schema}."a${ls}rel";`;
    // tsForConfig() reads through its own connection: the schemas are committed, then dropped
    await t.pool.query(ddl('separator_names') + ddl(`"sep${ls}names"`));
    try {
      const { ts: schema } = await codegen({ schemas: { separator_names: all, [`sep${ls}names`]: all }, unprefixedSchema: 'separator_names' });
      // each is the database's name, byte for byte: Zapatos 6.6.1 and master wrote 2 spaces after the separator, 4 in a namespace
      expect.soft(separated(schema)).toEqual([
        'a\u2028rel', 'm\u2029x', 'sep\u2028names.a\u2028rel', 'sep\u2028names.m\u2029x',  // Table, and the lookups' keys
        'sep\u2028names',  // Schema and AllSchemas
        'c\u2028x', 'c\u2029 x', 'c\u2028', 'l\u2028m', '\u2029lead', 'i\u2028x',  // property names, enum labels, UniqueIndex
      ].sort());
      expect.soft(schema).toContain('"sep\u2028names.a\u2028rel": sep_names.a_rel.Selectable;');
      expect.soft(schema).toContain(`export type Table = 'sep\u2028names.a\u2028rel';`);
      // and in the JSDoc and the schema's header
      expect.soft(schema).toContain('/* === schema: sep\u2028names === */');
      expect.soft(schema).toContain('* **sep\u2028names.a\u2028rel.noted**');
      expect.soft(schema).toContain('* one\u2028two');
      expect.soft(schema).toContain("* - Nullable, default: `'a\u2028b'::text`");
      expect.soft(schema).toContain('* - `d\u2029x` (base type: `text`) in database');
      expect.soft(schema).not.toMatch(/[\u2028\u2029] {2}/);
      expect.soft(syntaxErrors(schema)).toEqual([]);
    } finally {
      await t.pool.query(`DROP SCHEMA separator_names, "sep${ls}names" CASCADE`);
    }
  });

  it('notes two names that become one identifier', async () => {
    await t.pool.query(`
      CREATE SCHEMA "two-names";
      CREATE SCHEMA two_names;
      CREATE TYPE two_names."traffic-light" AS ENUM ('red');
      CREATE TYPE two_names.traffic_light AS ENUM ('red');
      CREATE TABLE two_names."odd table" (id int);
      CREATE TABLE two_names.odd_table (id int);
      CREATE TABLE two_names."odd-table" (id int);`);
    try {
      expect(await warningsFor({ 'two-names': all, two_names: all })).toEqual([
        'Note: enums "two_names"."traffic-light" and "two_names"."traffic_light" are both named traffic_light ' +
        'in TypeScript, so their declarations clash. To type them apart, rename one of them in the database.',
        'Note: relations "two_names"."odd table", "two_names"."odd-table" and "two_names"."odd_table" are all named ' +
        'odd_table in TypeScript, so their declarations clash. To type them apart, rename one of them in the database.',
        'Note: schemas "two-names" and "two_names" are both named two_names in TypeScript, ' +
        'so their declarations clash. To type them apart, rename one of them in the database.',
      ]);
      // legalised names clash with none; the enum named string is TypeScript's own type, noted alone (#1040)
      expect(await warningsFor({ edge: all, 'box-office': all })).toEqual([
        'Note: enum "box-office"."string" is named string in TypeScript, the name of one of its own types, which a type ' +
        'alias cannot take: the declarations fail to compile (TS2457), and under skipLibCheck its columns are ' +
        'TypeScript\'s string. To type them by its labels, rename the enum in the database ' +
        '(ALTER TYPE "box-office"."string" RENAME TO ...).',
      ]);
    } finally {
      await t.pool.query('DROP SCHEMA "two-names", two_names CASCADE');
    }
  });

  it("notes a relation of unprefixedSchema named like another schema's namespace, as both stand at the top", async () => {
    await t.pool.query(`
      CREATE SCHEMA top_level;
      CREATE TABLE top_level."box-office" (id int);
      CREATE TABLE top_level.takes (id int);
      CREATE SCHEMA box_office;
      CREATE TABLE box_office.takes (id int);`);
    try {
      expect.soft(await warningsFor({ top_level: all, box_office: all }, { unprefixedSchema: 'top_level' })).toEqual([
        'Note: relation "top_level"."box-office" and schema "box_office" are both named box_office in TypeScript, ' +
        'so their declarations clash. To type them apart, rename one of them in the database.',
      ]);
      // prefixed, the relation is in its schema's namespace
      expect.soft(await warningsFor({ top_level: all, box_office: all }, { unprefixedSchema: null })).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA top_level, box_office CASCADE');
    }
  });

  it('names a relation after a property of Object.prototype, with no note', async () => {
    await t.pool.query(`
      CREATE SCHEMA proto_names;
      CREATE TABLE proto_names."constructor" (id int);
      CREATE TABLE proto_names."toString" (id int);`);
    try {
      expect.soft(await warningsFor({ proto_names: all })).toEqual([]);
      expect.soft(await warningsFor({ proto_names: all }, { unprefixedSchema: 'proto_names' })).toEqual([]);
    } finally {
      await t.pool.query('DROP SCHEMA proto_names CASCADE');
    }
  });
});

describe('custom types that share a placeholder name', () => {
  // two schemas of their own, committed to this file's database: no other test configures them
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA collide_a;
    CREATE SCHEMA collide_b;
    CREATE DOMAIN collide_a.code AS text;
    CREATE DOMAIN collide_b.code AS integer;
    CREATE TYPE collide_a.pair AS (x int, y int);
    CREATE TYPE collide_b.pair AS (x text, y text);
    CREATE DOMAIN collide_a."code-x" AS text;
    CREATE DOMAIN collide_a.code_x AS text;
    CREATE TABLE collide_a.things (code collide_a.code, pair collide_a.pair, amount public.positive_int);
    CREATE TABLE collide_b.things (pair collide_b.pair, amount public.positive_int);
    CREATE MATERIALIZED VIEW collide_b.codes AS SELECT 1::collide_b.code AS code;
    CREATE MATERIALIZED VIEW collide_b.pairs AS SELECT NULL::collide_a.pair AS a, NULL::collide_b.pair AS b;
    CREATE MATERIALIZED VIEW collide_b.amounts AS SELECT 1::public.positive_int AS amount;
    CREATE TABLE collide_a.labels (dashed collide_a."code-x", underscored collide_a.code_x);
    CREATE DOMAIN collide_a."code x" AS text;
    CREATE TABLE collide_a.spaced (spaced collide_a."code x");
    CREATE DOMAIN collide_a."Code" AS text;
    CREATE DOMAIN collide_a."CODE" AS boolean;
    CREATE TABLE collide_a.cased (a collide_a."Code", b collide_a.code, d collide_a."CODE");
    CREATE TABLE collide_a.shouted (d collide_a."CODE");
    CREATE DOMAIN collide_a.index AS integer;
    CREATE DOMAIN collide_a."Index" AS integer;
    CREATE DOMAIN collide_b."INDEX" AS integer;
    CREATE TABLE collide_a.indexed (i collide_a.index);
    CREATE TABLE collide_a.indexed_title (i collide_a."Index");
    CREATE TABLE collide_b.indexed_upper (i collide_b."INDEX");
  `));
  afterAll(() => t.pool.query('DROP SCHEMA collide_a, collide_b CASCADE'));

  it('warns once per name that types of two schemas share, a table and a materialized view alike', async () => {
    expect(await warningsFor({ collide_a: only('things'), collide_b: only('things', 'codes') })).toEqual([
      'Note: custom types "collide_a"."code" and "collide_b"."code" are both named PgCode in TypeScript, ' +
      'so they share one type and one placeholder file, src/zapatos/custom/PgCode.d.ts. ' +
      'To type them apart, rename one of them in the database.',
      'Note: custom types "collide_a"."pair" and "collide_b"."pair" are both named PgPair in TypeScript, ' +
      'so they share one type and one placeholder file, src/zapatos/custom/PgPair.d.ts. ' +
      'To type them apart, rename one of them in the database.',
    ]);
  });

  it('names the schema of each type, not of the materialized view that selects it', async () => {
    expect(await warningsFor({ collide_b: only('pairs') })).toEqual([
      'Note: custom types "collide_a"."pair" and "collide_b"."pair" are both named PgPair in TypeScript, ' +
      'so they share one type and one placeholder file, src/zapatos/custom/PgPair.d.ts. ' +
      'To type them apart, rename one of them in the database.',
    ]);
  });

  it("names the placeholder in pgcast/custom with moduleNames: 'pgcast'", async () => {
    expect(await warningsFor({ collide_b: only('pairs') }, { moduleNames: 'pgcast' })).toEqual([
      'Note: custom types "collide_a"."pair" and "collide_b"."pair" are both named PgPair in TypeScript, ' +
      'so they share one type and one placeholder file, src/pgcast/custom/PgPair.d.ts. ' +
      'To type them apart, rename one of them in the database.',
    ]);
  });

  it('warns when two names become one, and points at customTypesTransform', async () => {
    expect(await warningsFor({ collide_a: only('labels') })).toEqual([
      'Note: custom types "collide_a"."code-x" and "collide_a"."code_x" are both named PgCode_x in TypeScript, ' +
      'so they share one type and one placeholder file, src/zapatos/custom/PgCode_x.d.ts. ' +
      'To type them apart, rename one of them in the database, ' +
      'or give customTypesTransform a function that keeps their names apart.',
    ]);
  });

  it('lists three types that share a name', async () => {
    expect(await warningsFor({ collide_a: only('labels', 'spaced') })).toEqual([
      'Note: custom types "collide_a"."code x", "collide_a"."code-x" and "collide_a"."code_x" are all named PgCode_x ' +
      'in TypeScript, so they share one type and one placeholder file, src/zapatos/custom/PgCode_x.d.ts. ' +
      'To type them apart, rename one of them in the database, ' +
      'or give customTypesTransform a function that keeps their names apart.',
    ]);
  });

  it('warns for names that differ only in case, whose placeholders are one file on macOS and Windows', async () => {
    // PgCode and PgCODE: the file written first declares only its own name; #42's note for PgCode follows
    expect(await warningsFor({ collide_a: only('cased') })).toEqual([
      'Note: custom types "collide_a"."CODE" (PgCODE), "collide_a"."Code" (PgCode) and "collide_a"."code" (PgCode) ' +
      'have TypeScript names that differ only in case: on a case-insensitive file system, the default on macOS and ' +
      'Windows, PgCODE.d.ts and PgCode.d.ts are one placeholder file in src/zapatos/custom, which declares only one of ' +
      'those names. To type them apart, rename one of them in the database, ' +
      'or give customTypesTransform a function that keeps their names apart.',
      'Note: custom types "collide_a"."Code" and "collide_a"."code" are both named PgCode in TypeScript, ' +
      'so they share one type and one placeholder file, src/zapatos/custom/PgCode.d.ts. ' +
      'To type them apart, rename one of them in the database, ' +
      'or give customTypesTransform a function that keeps their names apart.',
    ]);
  });

  it('keeps the note on a name that two schemas share when another name differs from it only in case', async () => {
    // a function gets "code" for both PgCode types, so it cannot type them apart: #42's note says so
    expect(await warningsFor({ collide_a: only('things', 'shouted'), collide_b: only('codes') })).toEqual([
      'Note: custom types "collide_a"."CODE" (PgCODE), "collide_a"."code" (PgCode) and "collide_b"."code" (PgCode) ' +
      'have TypeScript names that differ only in case: on a case-insensitive file system, the default on macOS and ' +
      'Windows, PgCODE.d.ts and PgCode.d.ts are one placeholder file in src/zapatos/custom, which declares only one of ' +
      'those names. To type them apart, rename one of them in the database, ' +
      'or give customTypesTransform a function that keeps their names apart.',
      'Note: custom types "collide_a"."code" and "collide_b"."code" are both named PgCode in TypeScript, ' +
      'so they share one type and one placeholder file, src/zapatos/custom/PgCode.d.ts. ' +
      'To type them apart, rename one of them in the database.',
    ]);
  });

  it('warns for names that differ only in case under a customTypesTransform function', async () => {
    expect(await warningsFor({ collide_a: only('cased') }, { customTypesTransform: name => name, outExt: '.ts' })).toEqual([
      'Note: custom types "collide_a"."CODE" (CODE), "collide_a"."Code" (Code) and "collide_a"."code" (code) ' +
      'have TypeScript names that differ only in case: on a case-insensitive file system, the default on macOS and ' +
      'Windows, CODE.ts, Code.ts and code.ts are one placeholder file in src/zapatos/custom, which declares only one of ' +
      'those names. To type them apart, rename one of them in the database, ' +
      'or give customTypesTransform a function that keeps their names apart.',
    ]);
  });

  it("warns for a placeholder named index, which the custom types' index file writes over", async () => {
    const note = (outDir: string, name: string) =>
      `Note: custom type "collide_a"."index" (${name}) has the placeholder file index.d.ts in ${outDir}/custom, ` +
      `the file of the custom types' index: the generator writes the index over it on every run, ` +
      `so ${name} is never declared. To declare it, rename it in the database, ` +
      `or give customTypesTransform a function that names it otherwise.`;
    expect.soft(await warningsFor({ collide_a: only('indexed') }, { customTypesTransform: 'my_type' }))
      .toEqual([note('src/zapatos', 'index')]);
    expect.soft(await warningsFor({ collide_a: only('indexed') }, { customTypesTransform: name => name }))
      .toEqual([note('src/zapatos', 'index')]);
    expect.soft(await warningsFor({ collide_a: only('indexed') }, { customTypesTransform: 'my_type', moduleNames: 'pgcast' }))
      .toEqual([note('src/pgcast', 'index')]);
    // the default transform gives PgIndex
    expect.soft(await warningsFor({ collide_a: only('indexed') })).toEqual([]);
  });

  it('warns for a placeholder named index but for its case, on a case-insensitive file system', async () => {
    expect(await warningsFor({ collide_a: only('indexed_title'), collide_b: only('indexed_upper') },
      { customTypesTransform: name => name, outExt: '.ts' })).toEqual([
      'Note: custom types "collide_a"."Index" (Index) and "collide_b"."INDEX" (INDEX) ' +
      'have TypeScript names that differ only in case: on a case-insensitive file system, the default on macOS and ' +
      'Windows, INDEX.ts and Index.ts are one placeholder file in src/zapatos/custom, which declares only one of ' +
      'those names. To type them apart, rename one of them in the database, ' +
      'or give customTypesTransform a function that keeps their names apart.',
      'Note: custom types "collide_a"."Index" (Index) and "collide_b"."INDEX" (INDEX) have the placeholder files ' +
      'INDEX.ts and Index.ts in src/zapatos/custom, the file of the custom types\' index on a case-insensitive file ' +
      'system, the default on macOS and Windows: the generator writes the index over it on every run, ' +
      'so INDEX and Index are never declared there. To declare them, rename them in the database, ' +
      'or give customTypesTransform a function that names them otherwise.',
    ]);
  });

  it('names the case-insensitive file system for the placeholders of index that only it makes one', async () => {
    expect(await warningsFor({ collide_a: only('indexed', 'indexed_title') }, { customTypesTransform: 'my_type' })).toEqual([
      'Note: custom types "collide_a"."Index" (Index) and "collide_a"."index" (index) ' +
      'have TypeScript names that differ only in case: on a case-insensitive file system, the default on macOS and ' +
      'Windows, Index.d.ts and index.d.ts are one placeholder file in src/zapatos/custom, which declares only one of ' +
      'those names. To type them apart, rename one of them in the database, ' +
      'or give customTypesTransform a function that keeps their names apart.',
      'Note: custom types "collide_a"."Index" (Index) and "collide_a"."index" (index) have the placeholder files ' +
      'Index.d.ts and index.d.ts in src/zapatos/custom, the file of the custom types\' index (Index.d.ts on a ' +
      'case-insensitive file system, the default on macOS and Windows): the generator writes the index over it ' +
      'on every run, so index is never declared, nor Index on such a file system. To declare them, ' +
      'rename them in the database, ' +
      'or give customTypesTransform a function that names them otherwise.',
    ]);
  });

  it('does not warn when no name is shared', async () => {
    // public.positive_int, in a table of each schema and a materialized view of collide_b, is one type
    expect(await warningsFor({ public: all, collide_b: only('things', 'amounts') })).toEqual([]);
    expect(await warningsFor(main.schemas!)).toEqual([]);
  });
});

describe('enums of another schema', () => {
  // schemas of their own, committed to this file's database: no other test configures them;
  // enum_y is never generated, and enum_x has an enum of the same name as one of enum_y
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA enum_x;
    CREATE SCHEMA enum_y;
    CREATE TYPE enum_x.st AS ENUM ('mine');
    CREATE TYPE enum_y.st AS ENUM ('yours', 'theirs');
    CREATE TYPE enum_y.solo AS ENUM ('only');
    CREATE DOMAIN enum_y.st_d AS enum_y.st;
    CREATE TABLE enum_x.t (a enum_y.st, b enum_y.st[], d enum_y.st_d, o enum_y.solo, own enum_x.st, n int);
    CREATE MATERIALIZED VIEW enum_x.mv AS SELECT NULL::enum_y.st AS a, NULL::extra.status AS s;
  `));
  afterAll(() => t.pool.query('DROP SCHEMA enum_x, enum_y CASCADE'));

  const enumX = { schemas: { enum_x: all }, schemaJSDoc: false };
  it('types an enum of another schema by its values, inlined', async () => {
    const { ts: schema, customTypeSourceFiles } = await codegen(main);
    expect(tableBlock(schema, 'products')).toContain(`status: ('draft' | 'published' | 'archived');`);
    expect(tableBlock(schema, 'type_zoo')).toContain(`c_enum_array: ('sad' | 'ok' | 'happy')[] | null;`);
    expect(Object.keys(customTypeSourceFiles)).not.toContain('PgStatus');
    expect(Object.keys(customTypeSourceFiles)).not.toContain('Pg_mood');
  });

  it('looks an enum up in the schema of its type, not by name in the relation\'s', async () => {
    const { ts: schema, customTypeSourceFiles } = await codegen(enumX);
    const block = tableBlock(schema, 't');
    expect(block).toContain(`a: ('yours' | 'theirs') | null;`);
    expect(block).toContain(`b: ('yours' | 'theirs')[] | null;`);
    expect(block).toContain(`d: c.PgSt_d | null;`);  // a domain stays a custom type...
    expect(customTypeSourceFiles.PgSt_d).toContain(`export type PgSt_d = ('yours' | 'theirs');`);  // ...typed by its enum
    expect(block).toContain(`o: 'only' | null;`);
    expect(block).toContain('own: st | null;');
    expect(block).toContain('n: number | null;');
    expect(Object.keys(customTypeSourceFiles)).toEqual(['PgSt_d']);
    expect(tableBlock(schema, 'mv')).toContain(`a: ('yours' | 'theirs') | null;`);
    expect(tableBlock(schema, 'mv')).toContain(`s: ('draft' | 'published' | 'archived') | null;`);
  });

  it('reads the enums of each schema once per run, however many columns use them', async () => {
    const enumQueriesFor = async (config: Config) => {
      const schemas: string[] = [];
      await tsForConfig(finaliseConfig({ ...config, ...quiet, db: db() }), s => {
        const values = s.startsWith('>>> query') && s.includes('pg_catalog.pg_enum') && s.match(/\n\+ (.*)\n$/);
        if (values) schemas.push(...JSON.parse(values[1]));
      });
      return schemas.sort();
    };
    // enum_y.st in t and mv, int4 in t (pg_catalog), extra.status in mv
    expect(await enumQueriesFor(enumX)).toEqual(['enum_x', 'enum_y', 'extra', 'pg_catalog']);
    // ext.citext, as in extra.type_zoo; pg_catalog in nearly every table
    expect(await enumQueriesFor(main)).toEqual(['ext', 'extra', 'pg_catalog', 'public']);
  });
});

describe('the order of an enum\'s labels', () => {
  // schemas of their own, committed to this file's database: no other test configures them;
  // order_y is never generated; order_w.take has 42 labels added BEFORE 'cut', so float4 sortorders close in on 2
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA order_x;
    CREATE SCHEMA order_y;
    CREATE SCHEMA order_w;
    CREATE TYPE order_x.reel AS ENUM ('trailer', 'feature');
    ALTER TYPE order_x.reel ADD VALUE 'credits' BEFORE 'feature';
    CREATE TYPE order_y.st AS ENUM ('yours', 'theirs');
    CREATE DOMAIN order_y.st_d AS order_y.st;
    CREATE TABLE order_x.t (r order_x.reel, a order_y.st, b order_y.st[], d order_y.st_d);
    CREATE MATERIALIZED VIEW order_x.mv AS SELECT NULL::order_y.st AS a;
    CREATE TYPE order_w.take AS ENUM ('slate', 'cut');
    DO $$ BEGIN
      FOR i IN 1..42 LOOP EXECUTE format('ALTER TYPE order_w.take ADD VALUE %L BEFORE %L', 'take_' || i, 'cut'); END LOOP;
    END $$;
  `));
  afterAll(() => t.pool.query('DROP SCHEMA order_x, order_y, order_w CASCADE'));

  const orderX = { schemas: { order_x: all }, schemaJSDoc: false };

  it('keeps the declared order, every.<enum> included, not the alphabetical one', async () => {
    const { ts: schema } = await codegen(main);
    expect(schema).toContain(`export type mood = 'sad' | 'ok' | 'happy';`);
    expect(schema).toContain(`export type mood = ['sad', 'ok', 'happy'];`);
    expect(schema).toContain(`export type status = 'draft' | 'published' | 'archived';`);
    expect(schema).toContain(`export type status = ['draft', 'published', 'archived'];`);
  });

  it('puts a value added BEFORE another where Postgres sorts it', async () => {
    // enumsortorder 1, 1.5 and 2
    const { rows: [{ labels }] } = await t.pool.query(`SELECT enum_range(NULL::order_x.reel)::text[] AS labels`);
    expect(labels).toEqual(['trailer', 'credits', 'feature']);
    const { ts: schema } = await codegen(orderX);
    expect(schema).toContain(`export type reel = 'trailer' | 'credits' | 'feature';`);
    expect(schema).toContain(`export type reel = ['trailer', 'credits', 'feature'];`);
  });

  it('keeps the order of enum_range() when the session prints sortorders rounded (extra_float_digits=0)', async () => {
    const options = '-c extra_float_digits=0';  // 6 significant digits, the default before Postgres 12
    const client = new pg.Client({ ...db(), options });
    await client.connect();
    const { rows: [{ labels, printed, distinct }] } = await client.query(`
      SELECT enum_range(NULL::order_w.take)::text[] AS labels, count(*)::int AS printed,
        count(DISTINCT enumsortorder::text)::int AS distinct
      FROM pg_catalog.pg_enum WHERE enumtypid = 'order_w.take'::regtype`);
    await client.end();
    expect(distinct).toBeLessThan(printed);  // control: two sortorders print alike
    expect(labels).toEqual(['slate', ...Array.from({ length: 42 }, (_, i) => `take_${i + 1}`), 'cut']);
    const { ts: schema } = await tsForConfig(finaliseConfig({
      schemas: { order_w: all }, ...quiet, db: { ...db(), options },
    }), noDebug);
    expect(schema).toContain(`export type take = [${labels.map((l: string) => `'${l}'`).join(', ')}];`);
  });

  it('leaves enumDataForSchema() alphabetical; definitionForRelationInSchema() writes the declared order by default', async () => {
    const q = (query: pg.QueryConfig) => t.pool.query(query);
    const enums = await enumDataForSchema('public', q);
    expect(enums).toEqual({ mood: ['happy', 'ok', 'sad'] });  // as in Zapatos 6.6.1, whatever the config
    const products = (await relationsInSchema('public', q)).find(rel => rel.name === 'products')!;
    const config = finaliseConfig(quiet);
    const def = await definitionForRelationInSchema(products, 'public', enums, {}, config, q);  // no enumsForSchema
    expect(def).toContain(`status: ('draft' | 'published' | 'archived');`);
    const provider = async (schema: string): Promise<Record<string, string[]>> =>
      schema === 'extra' ? { status: ['published', 'draft', 'archived'] } : {};
    const columns: string[] = [];
    expect(await definitionForRelationInSchema(products, 'public', enums, {}, config, q, undefined, provider, columns))
      .toContain("status: ('published' | 'draft' | 'archived');");
    expect(columns).toEqual([]);  // never filled from 8.0.0, which always writes a foreign enum's labels
  });

  it('writes an enum of another schema in the same order', async () => {
    const { ts: schema, customTypeSourceFiles } = await codegen(orderX), union = `('yours' | 'theirs')`;
    const block = tableBlock(schema, 't');
    expect(block).toContain(`r: reel | null;`);
    expect(block).toContain(`a: ${union} | null;`);
    expect(block).toContain(`b: ${union}[] | null;`);
    expect(block).toContain(`d: c.PgSt_d | null;`);
    expect(customTypeSourceFiles.PgSt_d).toContain(`export type PgSt_d = ${union};`);
    expect(tableBlock(schema, 'mv')).toContain(`a: ${union} | null;`);
  });

});

// decision 019 § 4: a key 8.0 removed, set to anything but the value it keeps, fails before the generator touches the
// database, whichever way it comes in; the kept value and null ask for what 8.0 does
describe('removed options', () => {
  const removed = [
    ['typeEnumsAcrossSchemas', false, true, 'true'], ['enumOrder', 'alphabetical', 'declared', '"declared"'],
    ['uniqueIndexConstraintsOnly', false, true, 'true'], ['domainsTypedByContext', false, true, 'true'],
    ['rejectOnQueryError', false, true, 'true'], ['valuesTypedAsAliases', false, true, 'true'],
    ['domainsTypedAsUnions', false, true, 'true'],
  ] as const;
  const messageOf = (key: string, kept: string) => `${key} was removed in 8.0, which always does what ${key}: ${kept} did; ` +
    `delete it from the generator's config: https://pgcast.dev/switching#from-8-0-${key}`;

  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(projects, 'pgcast-removed-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  describe.each(removed)('%s', (key, old, kept, written) => {
    const message = messageOf(key, written);
    // as a zapatosconfig.json or a variable gives it, past the types
    const given = (value: unknown): Config => JSON.parse(JSON.stringify({ [key]: value }));

    it.each([old, 'yes', 0])('rejects generate(), check() and tsForConfig() on %j before any query, writing nothing', async value => {
      const queries: string[] = [];
      const debugListener = (s: string) => { if (s.startsWith('>>> query')) queries.push(s); };
      const config: Config = { ...main, ...quiet, debugListener, db: unreachable, outDir: dir, ...given(value) };
      await expect(generate(config)).rejects.toThrow(message);
      await expect(checkFiles(config)).rejects.toThrow(message);
      // a CompleteConfig made by hand, which finaliseConfig() never saw
      const complete = { ...finaliseConfig({ ...main, ...quiet, debugListener, db: unreachable }), ...given(value) };
      await expect(tsForConfig(complete, debugListener)).rejects.toThrow(message);
      expect(queries).toEqual([]);
      expect(readdirSync(dir)).toEqual([]);
    });

    it.each([old, 'yes', 0])('rejects definitionForRelationInSchema() on %j in a CompleteConfig, before any query', async value => {
      const products = (await relationsInSchema('public', query => t.pool.query(query))).find(rel => rel.name === 'products')!;
      const queries: pg.QueryConfig[] = [];
      const q = (query: pg.QueryConfig) => { queries.push(query); return t.pool.query(query); };
      const complete = { ...finaliseConfig(quiet), ...given(value) };  // in a variable, which finaliseConfig() never saw
      await expect(definitionForRelationInSchema(products, 'public', {}, {}, complete, q)).rejects.toThrow(message);
      expect(queries).toEqual([]);
    });

    // the message alone on stdout, as a failed query is printed, and exit code 1: no stack
    const refusedCli = async (args: string[]) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        expect(await runCli(args, dir)).toBe(1);
        expect(log.mock.calls).toEqual([[message]]);
        expect(error).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
        error.mockRestore();
      }
    };

    it.each([[['pgcastconfig.json']], [['zapatosconfig.json']], [['pgcastconfig.json', 'zapatosconfig.json']]])(
      'refuses the CLI, with or without --check, on the key in %j: its message alone, exit code 1', async files => {
        for (const file of files) writeFileSync(join(dir, file), JSON.stringify({ db: unreachable, outDir: join(dir, 'src'), [key]: old }));
        await refusedCli([]);
        await refusedCli(['--check']);
        expect(readdirSync(dir).sort()).toEqual([...files].sort());
      });

    it('refuses the CLI on the key in its JSON argument, over a file that lacks it: its message alone, exit code 1', async () => {
      writeFileSync(join(dir, 'pgcastconfig.json'), JSON.stringify({ db: unreachable, outDir: join(dir, 'src') }));
      await refusedCli([JSON.stringify({ [key]: old })]);
      await refusedCli(['--check', JSON.stringify({ [key]: old })]);
      await refusedCli([JSON.stringify({ [key]: old }), '--ignored']);
      expect(readdirSync(dir)).toEqual(['pgcastconfig.json']);
    });

    it.each([kept, null])('generates what it generates without the key, given %j', async value => {
      const without = await codegen(main), withKey = await codegen({ ...main, ...given(value) });
      expect(withKey.ts).toBe(without.ts);
      expect(customFiles(withKey.customTypeSourceFiles)).toBe(customFiles(without.customTypeSourceFiles));
    });
  });
});

describe('include entries that match no relation', () => {
  const unmatched = (name: string, schema: string) =>
    `Note: the include entry "${name}" of schema "${schema}" matches no relation there, so it generates nothing. ` +
    `Check its spelling and case, that the relation is in schema "${schema}", and that the database role ` +
    `has a privilege on it: include names tables, views, materialised views and foreign tables.`;

  it('warns once per entry of a list that names no relation, in list order', async () => {
    expect(await warningsFor({ public: only('users', 'no_such_table', 'Users', 'orderlines') })).toEqual([
      unmatched('no_such_table', 'public'),
      unmatched('Users', 'public'),
      unmatched('orderlines', 'public'),
    ]);
  });

  it('names the schema of the rule, for a relation listed under another schema', async () => {
    expect(await warningsFor({ public: only('users', 'articles'), extra: only('users', 'articles') })).toEqual([
      unmatched('articles', 'public'),
      unmatched('users', 'extra'),
    ]);
  });

  it('warns about an entry exclude also names, but not about an existing relation it excludes', async () => {
    expect(await warningsFor({
      public: { include: ['users', 'products', 'no_such_table'], exclude: ['products', 'no_such_table'] },
    })).toEqual([unmatched('no_such_table', 'public')]);
  });

  it('does not warn when exclude is "*": the relations are not read', async () => {
    expect(await warningsFor({ public: { include: ['no_such_table'], exclude: '*' } })).toEqual([]);
  });

  it('warns about each entry of a schema that does not exist, and not about "*"', async () => {
    expect(await warningsFor({ no_such_schema: only('users', 'accounts') })).toEqual([
      unmatched('users', 'no_such_schema'),
      unmatched('accounts', 'no_such_schema'),
    ]);
    expect(await warningsFor({ no_such_schema: all })).toEqual([]);
  });

  it('does not warn when every entry matches, whatever the kind of relation', async () => {
    expect(await warningsFor({
      public: only('users', 'OrderLines', 'active_users', 'account_totals', 'events', 'events_2025'),
      extra: { include: ['articles', 'imported_lines', 'article_authors'], exclude: ['articles'] },
    })).toEqual([]);
    expect(await warningsFor({ public: all, extra: { include: '*', exclude: ['no_such_table'] } })).toEqual([]);
  });

  it('reports only the unmatched include across main and the snapshot variants', async () => {
    for (const [name, config] of [['main', main] as const, ...variants]) {
      expect(await warningsOf(config), name).toEqual(name === 'include-exclude-lists' ? [unmatched('no_such_table', 'public')] : []);
    }
  });
});

describe('schemas rules missing include or exclude', () => {
  // #301: the CLI's JSON and untyped JavaScript can leave a key out, or set it to null;
  // Zapatos 6.6.1 threw a TypeError when it came to read it
  const rule = (given: unknown) => given as Schemas[string];
  const note = (schema: string, missing: string, taken: string, them = false) =>
    `Note: the schemas rule of "${schema}" has no ${missing}, so it takes ${taken}, as the default rule does. ` +
    `Write ${them ? 'the keys' : 'the key'} in the rule to silence this note.`;

  it.each([
    ['{ include: "*" }', { include: '*' }, all],
    ['{ include: [...] }', { include: ['users', 'accounts'] }, only('users', 'accounts')],
    ['{ exclude: [...] }', { exclude: ['products'] }, { include: '*' as const, exclude: ['products'] }],
    ['{}', {}, all],
    ['null keys', { include: null, exclude: null }, all],
  ])('generates for %s what the rule with its keys written out generates', async (_, given, written) => {
    const expected = await codegen({ schemas: { public: written } });
    expect((await codegen({ schemas: { public: rule(given) } })).ts).toBe(expected.ts);
  });

  it('notes each rule missing a key through generate(), in rule order, naming its schema and the default it takes', async () => {
    const outDir = mkdtempSync(join(projects, 'pgcast-schema-rules-'));
    try {
      const warnings: string[] = [];
      await generate({
        schemas: {
          public: rule({ include: ['users'] }),
          extra: rule({ exclude: '*' }),  // generated the enums in 6.6.1 too
          no_such_schema: rule({}),
          edge: { include: [], exclude: [] },
        },
        ...quiet, warningListener: s => warnings.push(s), db: db(), outDir,
      });
      expect(warnings.filter(w => w.startsWith('Note: the schemas rule'))).toEqual([
        note('public', 'exclude', '"exclude": []'),
        note('extra', 'include', '"include": "*"'),
        note('no_such_schema', 'include nor exclude', '"include": "*" and "exclude": []', true),
      ]);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('keeps a complete rule as the same object, and a rule that is not an object as it is', () => {
    const complete = { include: ['users'], exclude: [] };
    const schemas = { public: complete, extra: rule(['articles']), edge: rule(null) };
    const finalSchemas = finaliseConfig({ schemas }).schemas;
    expect(finalSchemas).toEqual(schemas);
    expect(finalSchemas.public).toBe(complete);
    expect(finaliseConfig({}).schemas).toEqual({ public: all });
  });

  it('still requires both keys in Config', () => {
    // @ts-expect-error a rule without exclude fails to compile (TS2741)
    const wrong: Config = { schemas: { public: { include: '*' } } };
    void wrong;
  });
});

describe('schemas rules with a string other than "*"', () => {
  // #442: the CLI's JSON and untyped JavaScript can give include or exclude as one name; Zapatos 6.6.1 read it
  // with String.prototype.indexOf, so it matched each relation whose name is part of it too
  const rule = (given: unknown) => given as Schemas[string];
  const note = (schema: string, key: string, name: string) =>
    `Note: the schemas rule of "${schema}" gives ${key} as a string, "${name}", so it is read as the list ["${name}"]. ` +
    'Zapatos 6.6.1 also matched each relation whose name is part of the string. Write the list to silence this note.';

  it.each([
    ['include "active_users", not users too', { include: 'active_users', exclude: [] }, only('active_users')],
    ['exclude "events_2025", keeping events', { include: '*', exclude: 'events_2025' },
      { include: '*' as const, exclude: ['events_2025'] }],
    // kept: as in 6.6.1
    ['include "users", which no other relation is part of', { include: 'users', exclude: [] }, only('users')],
    ['include "users" with exclude "*"', { include: 'users', exclude: '*' }, { include: '*' as const, exclude: '*' as const }],
    ['include "users" with no exclude', { include: 'users' }, only('users')],
  ])('generates for %s what the one-name list generates', async (_, given, written) => {
    const expected = await codegen({ schemas: { public: written } });
    expect((await codegen({ schemas: { public: rule(given) } })).ts).toBe(expected.ts);
  });

  it('warns about a string that names no relation, as about a list entry', async () => {
    expect(await warningsFor({ public: rule({ include: 'no_such_table', exclude: [] }) })).toEqual([
      'Note: the include entry "no_such_table" of schema "public" matches no relation there, so it generates nothing. ' +
      'Check its spelling and case, that the relation is in schema "public", and that the database role ' +
      'has a privilege on it: include names tables, views, materialised views and foreign tables.',
    ]);
  });

  it('notes each string key through generate(), in rule order, after the note on a missing key', async () => {
    const outDir = mkdtempSync(join(projects, 'pgcast-schema-rules-'));
    try {
      const warnings: string[] = [];
      await generate({
        schemas: {
          public: rule({ include: 'active_users', exclude: 'events_2025' }),
          extra: rule({ include: 'articles' }),
          edge: { include: '*', exclude: '*' },
        },
        ...quiet, warningListener: s => warnings.push(s), db: db(), outDir,
      });
      expect(warnings.filter(w => w.startsWith('Note: the schemas rule'))).toEqual([
        note('public', 'include', 'active_users'),
        note('public', 'exclude', 'events_2025'),
        'Note: the schemas rule of "extra" has no exclude, so it takes "exclude": [], as the default rule does. ' +
        'Write the key in the rule to silence this note.',
        note('extra', 'include', 'articles'),
      ]);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('gives finaliseConfig() the one-name lists, leaving the supplied rule as it is', () => {
    const given = { include: 'users', exclude: 'products' };
    expect(finaliseConfig({ schemas: { public: rule(given) } }).schemas.public).toEqual({
      include: ['users'], exclude: ['products'],
    });
    expect(given).toEqual({ include: 'users', exclude: 'products' });
  });

  it('still refuses the string in Config', () => {
    // @ts-expect-error a string other than '*' fails to compile (TS2322)
    const wrong: Config = { schemas: { public: { include: 'users', exclude: [] } } };
    void wrong;
  });
});

describe('names that Object.prototype also has', () => {
  // schemas of their own, committed to this file's database: no other test configures them.
  // Each name is an enum of a schema enum_<name>, a schema with a table, and a domain of proto_a and
  // proto_b, in a table films_<name> of each; proto_c has a domain __proto__ alone. proto_d has a table of
  // each name, its columns named like what the inherited value has, and films a column of each name;
  // proto_e has a table of each name but __proto__ with the columns caller and arguments, which a function
  // throws on (Object.prototype has no caller: a table __proto__ never threw).
  const names = ['toString', 'constructor', 'hasOwnProperty', '__proto__'];
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA proto_a;
    CREATE SCHEMA proto_b;
    CREATE SCHEMA proto_c;
    CREATE DOMAIN proto_c."__proto__" AS text;
    CREATE TABLE proto_c.films (title proto_c."__proto__");
    CREATE SCHEMA proto_d;
    CREATE TABLE proto_d."toString" (id int, name text, length int);
    CREATE TABLE proto_d."constructor" (id int, name text, length int, keys text, "values" text);
    CREATE TABLE proto_d."hasOwnProperty" (id int, name text, length int);
    CREATE TABLE proto_d."__proto__" (id int, name text, "toString" text, "hasOwnProperty" text);
    CREATE TABLE proto_d.films (id int, title text, "toString" text, "constructor" text, "hasOwnProperty" text, "__proto__" text);
    CREATE SCHEMA proto_e;
  ` + names.filter(name => name !== '__proto__').map(name => `
    CREATE TABLE proto_e."${name}" (id int, caller text, arguments text);
  `).join('') + names.map(name => `
    CREATE SCHEMA "enum_${name}";
    CREATE TYPE "enum_${name}"."${name}" AS ENUM ('b', 'a');
    CREATE SCHEMA "${name}";
    CREATE TABLE "${name}".films (id int);
    CREATE DOMAIN proto_a."${name}" AS text;
    CREATE DOMAIN proto_b."${name}" AS integer;
    CREATE TABLE proto_a."films_${name}" (d proto_a."${name}");
    CREATE TABLE proto_b."films_${name}" (d proto_b."${name}");
  `).join('')));
  afterAll(() => t.pool.query(`DROP SCHEMA proto_a, proto_b, proto_c, proto_d, proto_e, ` +
    `${names.map(name => `"enum_${name}", "${name}"`).join(', ')} CASCADE`));

  /** The properties a run adds to `Object`, `Object.prototype` or a method of it, removed once read. */
  const globalsAddedBy = async (run: () => Promise<unknown>) => {
    const
      targets: Record<string, any>[] = [...new Set([Object, Object.prototype, ...Object.getOwnPropertyNames(Object.prototype)
        .map(key => Object.getOwnPropertyDescriptor(Object.prototype, key)!.value)
        .filter(value => typeof value === 'function')])],
      before = targets.map(target => Object.getOwnPropertyNames(target));
    let added: string[] = [];
    try {
      await run();
    } finally {
      added = targets.flatMap((target, i) => Object.getOwnPropertyNames(target)
        .filter(key => !before[i].includes(key))
        .map(key => { delete target[key]; return key; }));
    }
    return added;
  };

  it.each(names)('generates an enum named %s, in its declared order', async name => {
    const schemas = { [`enum_${name}`]: all };
    expect((await codegen({ schemas })).ts).toContain(`export type ${name} = ['b', 'a'];`);
  });

  it.each(names)('gives enumDataForSchema() an enum named %s, in an object of Object.prototype as in Zapatos 6.6.1', async name => {
    const enums = await enumDataForSchema(`enum_${name}`, query => t.pool.query(query));
    expect(Object.getPrototypeOf(enums)).toBe(Object.prototype);
    expect(Object.entries(enums)).toEqual([[name, ['a', 'b']]]);
  });

  it.each(names)('generates a schema named %s', async name => {
    const { ts: schema } = await codegen({ schemas: { [name]: all } });
    expect(schema).toContain(`export namespace ${name} {`);
    expect(schema).toContain(`"${name}.films": ${name}.films.Selectable;`);
  });

  it('writes the placeholder of a custom type named __proto__, and imports it', async () => {
    let schema = '', customTypeSourceFiles: Record<string, string> = {};
    const added = await globalsAddedBy(async () => {
      ({ ts: schema, customTypeSourceFiles } = await codegen({ schemas: { proto_c: all }, customTypesTransform: 'my_type' }));
    });
    expect(Object.keys(customTypeSourceFiles)).toEqual(['__proto__']);
    expect(schema).toContain(`import type * as c from 'zapatos/custom';`);
    expect(schema).toContain('title: c.__proto__ | null;');
    // its origins went onto Object.prototype, where generate() took them for one more placeholder
    expect(added).toEqual([]);
  });

  describe('columnOptions (#405)', () => {
    const
      excluded = { insert: 'excluded', update: 'excluded' } as const,
      // Object.fromEntries: '__proto__' as a key, as JSON.parse() gives it
      excludedEverywhere = (...columns: string[]) => ({ '*': Object.fromEntries(columns.map(column => [column, excluded])) }),
      codegenOf = (schema: string, columnOptions: Config['columnOptions'] = {}, rule: Schemas[string] = all) =>
        codegen({ schemas: { [schema]: rule }, unprefixedSchema: schema, schemaJSDoc: false, columnOptions });

    /** The Insertable and Updatable interfaces of `table` in a schema generated with schemaJSDoc: false. */
    const writablesOf = (schema: string, table: string) => {
      const block = tableBlock(schema, table);
      return ['Insertable', 'Updatable'].map(name => {
        const start = block.indexOf(`export interface ${name} {`);
        return block.slice(start, block.indexOf('\n    }', start) + '\n    }'.length);
      });
    };

    /** The same, written out for nullable columns with no default, `[column, TS type]`, sorted by name. */
    const writables = (columns: [string, string][], updatable = columns) => [
      ['export interface Insertable {', ...columns.map(([column, type]) => `      ${column}?: db.InsertableValue<${type}, null | db.DefaultType>;`), '    }'],
      ['export interface Updatable {', ...updatable.map(([column, type]) => `      ${column}?: db.UpdatableValue<${type}, null | db.DefaultType>;`), '    }'],
    ].map(lines => lines.join('\n'));

    it.each(names)('applies the "*" entry to the columns of a table named %s', async name => {
      // name, length, keys and values: what the inherited Object.prototype.toString, Object… answered
      const { ts: schema } = await codegenOf('proto_d', excludedEverywhere('name', 'length', 'keys', 'values', ...names));
      expect(writablesOf(schema, name)).toEqual(writables([['id', 'number']]));
    });

    it.each(names)('applies the "*" entry to a column named %s of a table with an entry of its own', async name => {
      const
        { ts: schema } = await codegenOf('proto_d', {
          ...excludedEverywhere(name), films: { title: { update: 'excluded' } },
        }),
        columns: [string, string][] = [['__proto__', 'string'], ['constructor', 'string'], ['hasOwnProperty', 'string'],
          ['id', 'number'], ['title', 'string'], ['toString', 'string']].filter(([column]) => column !== name) as [string, string][];
      expect(writablesOf(schema, 'films')).toEqual(writables(columns, columns.filter(([column]) => column !== 'title')));
    });

    it('still lets a table entry win over the "*" entry, for a table named toString', async () => {
      const { ts: schema } = await codegenOf('proto_d', {
        ...excludedEverywhere('name', 'length'), toString: { name: { insert: 'auto', update: 'auto' } as const },
      });
      expect(writablesOf(schema, 'toString')).toEqual(writables([['id', 'number'], ['name', 'string']]));
    });

    it('still reads a __proto__ key of a JS literal, which sets the prototype, as the entry of a table __proto__', async () => {
      // as in Zapatos 6.6.1: columnOptions.__proto__ is that object
      const { ts: schema } = await codegenOf('proto_d', { __proto__: { name: excluded } });
      expect(writablesOf(schema, '__proto__')).toEqual(writables([['hasOwnProperty', 'string'], ['id', 'number'], ['toString', 'string']]));
    });

    it.each([false, 0, ''])('still lets a table entry %j hide the "*" entry, as in Zapatos 6.6.1', async entry => {
      // 6.6.1 read columnOptions.films && columnOptions.films.title, which gave back the entry itself, and ?? stopped there
      const
        { ts: schema } = await codegenOf('proto_d', { ...excludedEverywhere('title'), films: entry } as unknown as Config['columnOptions']),
        columns: [string, string][] = [['__proto__', 'string'], ['constructor', 'string'], ['hasOwnProperty', 'string'],
          ['id', 'number'], ['title', 'string'], ['toString', 'string']];
      expect(writablesOf(schema, 'films')).toEqual(writables(columns));
    });

    it.each([null, undefined])('still throws on columnOptions %s, as Zapatos 6.6.1 did', async columnOptions => {
      // as JSON's null and generate()'s undefined give it: either one replaces the default {}
      const config = { schemas: { proto_d: only('films') }, unprefixedSchema: 'proto_d', columnOptions } as unknown as Config;
      await expect(codegen(config)).rejects.toThrow(new TypeError(`Cannot read properties of ${columnOptions} (reading 'films')`));
    });

    const functionNames = names.filter(name => name !== '__proto__');

    it.each(functionNames)('generates a table named %s with columns caller and arguments', async name => {
      const { ts: schema } = await codegenOf('proto_e', {}, only(name));
      expect(writablesOf(schema, name)).toEqual(writables([['arguments', 'string'], ['caller', 'string'], ['id', 'number']]));
    });

    it.each(functionNames)('applies the "*" entry to the column caller of a table named %s', async name => {
      const { ts: schema } = await codegenOf('proto_e', excludedEverywhere('caller'), only(name));
      expect(writablesOf(schema, name)).toEqual(writables([['arguments', 'string'], ['id', 'number']]));
    });

    it('applies the columnOptions of the CLI to a table named toString', async () => {
      const
        dir = mkdtempSync(join(projects, 'pgcast-cli-')),
        json = JSON.stringify({
          schemas: { proto_d: all }, unprefixedSchema: 'proto_d', schemaJSDoc: false,
          columnOptions: { '*': { name: { insert: 'excluded' }, length: { insert: 'excluded' } } },
        });
      try {
        const { ts: schema } = await tsForConfig(finaliseConfig({ ...cliConfig(json, dir), ...quiet, db: db() }), noDebug);
        // Zapatos 6.6.1 kept name and length: the inherited toString.name and toString.length answered first
        expect(writablesOf(schema, 'toString')[0]).toBe(writables([['id', 'number']])[0]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it.each(names)('notes the custom types named %s of two schemas, and leaves Object as it was', async name => {
    let warnings: string[] = [];
    const schemas = { proto_a: only(`films_${name}`), proto_b: only(`films_${name}`) };
    expect(await globalsAddedBy(async () => {
      warnings = await warningsFor(schemas, { customTypesTransform: 'my_type' });
    })).toEqual([]);
    expect(warnings).toEqual([
      `Note: custom types "proto_a"."${name}" and "proto_b"."${name}" are both named ${name} in TypeScript, ` +
      `so they share one type and one placeholder file, src/zapatos/custom/${name}.d.ts. ` +
      'To type them apart, rename one of them in the database.',
    ]);
  });
});

describe('debugListener', () => {
  /** Each query a run prints, as `{ text, values, rows }`, its result paired by its number. */
  const printedQueries = async (config: Config) => {
    const printed: string[] = [];
    await tsForConfig(finaliseConfig({ ...config, ...quiet, db: db() }), s => printed.push(s));
    const
      results = new Map(printed.filter(s => s.startsWith('<<< result ')).map(s => {
        const [header, ...json] = s.split('\n');
        return [header.split(' ')[2], JSON.parse(json.join('\n')).rows];
      })),
      queries = printed.filter(s => s.startsWith('>>> query ')).map(s => {
        const
          lines = s.replace(/\n$/, '').split('\n'),
          header = lines[0],
          values = lines[lines.length - 1];
        expect(values.startsWith('+ ')).toBe(true);
        return {
          seq: header.split(' ')[2],
          text: lines.slice(1, -1).join('\n'),
          values: JSON.parse(values.slice(2)),
        };
      });
    return queries.map(q => ({ ...q, rows: results.get(q.seq) }));
  };

  it('reads constraint names once per relation only on explicit opt-in', async () => {
    const schemas = { cinema: only('films') };
    const queries = async (setting: Config) => (await printedQueries({ schemas, ...setting })).map(({ text, values }) => ({ text, values }));
    const enabled = await queries({ constraintNames: true });
    const extra = enabled.filter(q => /SELECT (?:\w+\.)?conname\b/i.test(q.text));
    expect(extra.map(q => q.values)).toEqual([['films', 'cinema']]);
    for (const setting of constraintNamesOff) {
      expect(await queries(setting)).toEqual(enabled.filter(q => !extra.includes(q)));
    }
  });

  it('prints a query with its blank lines and line breaks, less the margin of its source', async () => {
    const [unions, relations] = await printedQueries({ schemas: { public: only('users') } });
    expect(unions.text).toContain('pg_constraint c ON c.contypid');  // the domains, read first
    expect(relations.seq).toBe('1');
    expect(relations.text).toBe(`SELECT $1 as schema
, table_name AS name
, lower(table_name) AS lname  -- using a case-insensitive sort, but you can't order by a function in a UNION query
, CASE table_type WHEN 'VIEW' THEN 'view' WHEN 'FOREIGN' THEN 'fdw' ELSE 'table' END AS type
, CASE WHEN is_insertable_into = 'YES' THEN true ELSE false END AS insertable
FROM information_schema.tables
WHERE table_schema = $1 AND table_type != 'LOCAL TEMPORARY'

UNION ALL

SELECT $1 as schema
, matviewname AS name
, lower(matviewname) AS lname
, 'mview'::text AS type
, false AS insertable
FROM pg_catalog.pg_matviews
WHERE schemaname = $1

ORDER BY lname, name`);
    expect(relations.values).toEqual(['public']);
  });

  it('prints each query so that it runs as is, with its values, and gives the rows printed as its result', async () => {
    const queries = await printedQueries(main);
    // the relations and the enums of each schema, then the columns and the unique indexes of each relation
    expect(queries.some(q => q.text.includes('pg_catalog.pg_enum'))).toBe(true);
    expect(queries.some(q => q.text.includes('pg_catalog.pg_indexes'))).toBe(true);
    expect(queries.some(q => q.values.includes('account_totals') && q.text.includes('a.attname'))).toBe(true);
    for (const { text, values, rows } of queries) {
      const result = await t.client.query(text, values);
      expect(JSON.parse(JSON.stringify(result.rows))).toEqual(rows);
    }
  });
});

describe('generate()', () => {
  let outDir: string;
  beforeEach(() => { outDir = mkdtempSync(join(projects, 'pgcast-generate-')); });
  afterEach(() => rmSync(outDir, { recursive: true, force: true }));

  const run = () => generate({ ...main, ...quiet, db: db(), outDir });
  const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');
  const contents = (root: string) => Object.fromEntries(files(root).map(f => [f, read(root, f)]));

  it.each(constraintNamesOff)('writes the files in test/generated with constraintNames off (%j)', async setting => {
    await generate({ ...main, ...setting, ...quiet, db: db(), outDir });
    const written = files(outDir);
    expect(written.filter(f => !f.startsWith('zapatos/custom/Pg'))).toEqual([
      'zapatos/custom/index.d.ts',
      'zapatos/schema.d.ts',
    ]);
    for (const file of written) await expect(read(outDir, file)).toMatchFileSnapshot(join('../generated', file));
    expect(files(generatedDir).filter(f => f.startsWith('zapatos/'))).toEqual(written);  // no stale file
  });

  it('keeps an existing placeholder, but overwrites the schema and custom/index.d.ts', async () => {
    const edited = '// edited by the user\n';
    for (const file of ['zapatos/schema.d.ts', 'zapatos/custom/index.d.ts', 'zapatos/custom/PgEmail.d.ts']) {
      mkdirSync(dirname(join(outDir, file)), { recursive: true });
      writeFileSync(join(outDir, file), edited);
    }
    await run();
    expect(read(outDir, 'zapatos/custom/PgEmail.d.ts')).toBe(edited);
    expect(read(outDir, 'zapatos/schema.d.ts')).toBe(read(generatedDir, 'zapatos/schema.d.ts'));
    expect(read(outDir, 'zapatos/custom/index.d.ts')).toBe(read(generatedDir, 'zapatos/custom/index.d.ts'));
    expect(read(outDir, 'zapatos/custom/PgAddress.d.ts')).toBe(read(generatedDir, 'zapatos/custom/PgAddress.d.ts'));
  });

  it('writes identical files on a second run', async () => {
    expect(await run()).toBeUndefined();
    const first = contents(outDir);
    await run();
    expect(contents(outDir)).toEqual(first);
  });

  describe('that throws', () => {
    // a database of its own, dropped without FORCE: the drop fails while a connection of the run is open
    const server = () => inject('pgcastDb')!;
    let name: string;
    beforeEach(async () => {
      name = `${server().prefix}throws_${randomBytes(4).toString('hex')}`;
      await withAdminClient(server().url, c => createDatabase(c, name, server().template));
    });
    afterEach(() => withAdminClient(server().url, c => dropDatabase(c, name)));

    const failed = new Error('failed on purpose');
    const throwsThenDrops = async (config: Config, pool: pg.PoolConfig = {}, waitAfter = 0) => {
      const
        exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as () => never),
        unhandled: unknown[] = [],
        onUnhandled = (e: unknown) => void unhandled.push(e);
      process.on('unhandledRejection', onUnhandled);
      try {
        await expect(generate({
          ...quiet, ...config, db: { ...pool, connectionString: urlForDatabase(server().url, name) }, outDir,
        })).rejects.toBe(failed);
        await withAdminClient(server().url, c => c.query(`DROP DATABASE "${name}"`));
        await new Promise(resolve => setTimeout(resolve, waitAfter));
        expect(exit).not.toHaveBeenCalled();
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
        exit.mockRestore();
      }
    };

    // DROP DATABASE waits 5 s for the other sessions to end before it fails: give it time to say so
    const dropWait = 10_000;

    it('ends its pool when warningListener throws, after every query', () => throwsThenDrops({
      schemas: { public: only('users', 'no_such_table') },
      warningListener: () => { throw failed; },
    }), dropWait);

    it('ends its pool when a customTypesTransform function throws, while other queries run', () => throwsThenDrops({
      ...main, customTypesTransform: () => { throw failed; },
    }), dropWait);

    // a table's composite column calls customTypesTransform as soon as its columns are read, while the other
    // tables' queries still wait for one of the pool's 2 connections; the ended pool never serves them, and
    // each rejects once its connectionTimeoutMillis is past, long after generate() has rejected
    it('never exits the process when a query still queued in its pool fails after it has thrown', async () => {
      const tables = Array.from({ length: 8 }, (_, i) => `CREATE TABLE queued.t${i} (x queued.pair);`).join('\n');
      await withAdminClient(urlForDatabase(server().url, name), c =>
        c.query(`CREATE SCHEMA queued; CREATE TYPE queued.pair AS (a int, b int);\n${tables}`));
      const timeout = 1000;
      await throwsThenDrops({
        schemas: { queued: all }, customTypesTransform: () => { throw failed; },
      }, { max: 2, connectionTimeoutMillis: timeout }, timeout * 2);
    }, dropWait);

    it('ends its pool after a catalogue query fails', async () => {
      const connectionString = urlForDatabase(server().url, name);
      await withAdminClient(connectionString, c => c.query(queryTrap));
      await expect(generate({
        ...main, ...quiet, db: { connectionString, options: trapPath }, outDir,
      })).rejects.toBeInstanceOf(pg.DatabaseError);
      await withAdminClient(server().url, c => c.query(`DROP DATABASE "${name}"`));
    });

  });
});

describe('moduleNames', () => {
  // a schema of its own, committed to this file's database: no other test configures it;
  // a jsonb domain, whose placeholder imports db
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA module_names;
    CREATE DOMAIN module_names.scene_notes AS jsonb;
    CREATE TABLE module_names.scenes (id int PRIMARY KEY, notes module_names.scene_notes);
  `));
  afterAll(() => t.pool.query('DROP SCHEMA module_names CASCADE'));

  let outDir: string;
  beforeEach(() => { outDir = mkdtempSync(join(projects, 'pgcast-module-names-')); });
  afterEach(() => rmSync(outDir, { recursive: true, force: true }));

  const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');
  const shim = `
// pgcast/db's declarations import 'zapatos/schema'
declare module 'zapatos/schema' {
  export * from 'pgcast/schema';
}
`;

  /** Every warning of a generate() run, the bigint note aside: it comes once per process. */
  const generateWarnings = async (config: Config) => {
    const warnings: string[] = [];
    await generate({ ...config, ...quiet, warningListener: s => warnings.push(s), db: db(), outDir });
    return warnings.filter(w => !w.startsWith('Note: this database has bigint')).map(w => w.split(outDir).join('<out>'));
  };
  const scenes = { schemas: { module_names: all } };
  const placeholder = (folder: string) => `Writing new custom type or domain placeholder file: <out>/${folder}/custom/PgScene_notes.d.ts`;
  const staleZapatos =  // in 'pgcast' mode
    `Note: <out>/zapatos/schema.d.ts is here too, generated with moduleNames: 'zapatos'. ` +
    `It declares 'zapatos/schema', as <out>/pgcast/schema.d.ts does, and TypeScript merges the two: ` +
    `types can loosen, silently under skipLibCheck. ` +
    `Delete the folder <out>/zapatos, once any placeholder you edited there is moved to <out>/pgcast/custom, ` +
    `its declare module renamed 'pgcast/custom'.`;
  const stalePgcast =  // in 'zapatos' mode
    `Note: <out>/pgcast/schema.d.ts is here too, generated with moduleNames: 'pgcast'. ` +
    `Its import of 'pgcast/db' fails to compile without skipLibCheck. ` +
    `Delete the folder <out>/pgcast, once any placeholder you edited there is moved to <out>/zapatos/custom, ` +
    `its declare module renamed 'zapatos/custom'.`;

  it("writes pgcast/: the files of 'zapatos', but for the module names, the CLI and the zapatos/schema shim", async () => {
    await generate({ ...main, ...quiet, db: db(), outDir, moduleNames: 'pgcast' });
    const zapatosFiles = files(generatedDir).filter(f => f.startsWith('zapatos/'));
    expect(files(outDir)).toEqual(zapatosFiles.map(f => f.replace(/^zapatos\//, 'pgcast/')));
    for (const file of zapatosFiles) {
      const expected = read(generatedDir, file).split(`'zapatos/`).join(`'pgcast/`).replace('`npx zapatos`', '`npx pgcast`');
      expect(read(outDir, file.replace(/^zapatos\//, 'pgcast/'))).toBe(file === 'zapatos/schema.d.ts' ? expected + shim : expected);
    }
  });

  it("imports pgcast/db in the placeholder of a json or jsonb domain", async () => {
    await generate({ ...scenes, ...quiet, db: db(), outDir, moduleNames: 'pgcast' });
    expect(read(outDir, 'pgcast/custom/PgScene_notes.d.ts')).toBe(`/*
** Please edit this file as needed **
It's been generated by Zapatos as a custom type definition placeholder, and won't be overwritten
*/

declare module 'pgcast/custom' {
  import type * as db from 'pgcast/db';
  export type PgScene_notes = db.JSONValue;  // replace with your custom type or interface as desired
}
`);
    expect(read(outDir, 'pgcast/custom/index.d.ts')).toContain(`declare module 'pgcast/custom' { }`);
  });

  it('warns when the other mode wrote its schema in outDir, both ways, and only then', async () => {
    expect(await generateWarnings(scenes)).toEqual([placeholder('zapatos')]);
    expect(await generateWarnings(scenes)).toEqual([]);
    expect(await generateWarnings({ ...scenes, moduleNames: 'pgcast' })).toEqual([
      placeholder('pgcast'), staleZapatos,
    ]);
    expect(await generateWarnings({ ...scenes, moduleNames: 'pgcast' })).toEqual([staleZapatos]);
    expect(await generateWarnings(scenes)).toEqual([stalePgcast]);
    rmSync(join(outDir, 'zapatos'), { recursive: true });
    expect(await generateWarnings({ ...scenes, moduleNames: 'pgcast' })).toEqual([]);
    mkdirSync(join(outDir, 'zapatos/custom'), { recursive: true });  // a folder with no schema: no warning
    expect(await generateWarnings({ ...scenes, moduleNames: 'pgcast' })).toEqual([]);
  });

  // a placeholder moved from the other folder as it was: the generator never rewrites one on disk
  const misnamed = (names: string, other: string) => `Note: <out>/${names}/custom/PgScene_notes.d.ts declares ` +
    `'${other}/custom' on line 2, but the schema reads '${names}/custom': the columns it types fail to compile (TS2694), ` +
    `and, in a .d.ts under skipLibCheck, are any. Rename it on that line: declare module '${names}/custom'.`;
  const movedPlaceholder = (declared: string) => `// moved from another custom folder\ndeclare module '${declared}/custom' {\n` +
    '  export type PgScene_notes = { act: number };\n}\n';

  it.each([['pgcast', 'zapatos', staleZapatos], ['zapatos', 'pgcast', stalePgcast]] as const)(
    "notes on each run a placeholder in %s/custom/ that declares the other name's custom module", async (names, other, stale) => {
      const config: Config = { ...scenes, moduleNames: names }, file = join(outDir, names, 'custom/PgScene_notes.d.ts');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, movedPlaceholder(other));
      expect(await generateWarnings(config)).toEqual([misnamed(names, other)]);
      expect(await generateWarnings(config)).toEqual([misnamed(names, other)]);
      const warnings: string[] = [];
      expect(await checkDefault({ ...config, ...quiet, warningListener: s => warnings.push(s.split(outDir).join('<out>')), db: db(), outDir }))
        .toBe(true);
      expect(warnings.filter(w => !w.startsWith('Note: this database has bigint'))).toEqual([misnamed(names, other)]);
      mkdirSync(join(outDir, other));
      writeFileSync(join(outDir, other, 'schema.d.ts'), '');  // a stale schema of the other name too: its note first
      expect(await generateWarnings(config)).toEqual([stale, misnamed(names, other)]);
      rmSync(join(outDir, other), { recursive: true });
      writeFileSync(file, movedPlaceholder(names));  // renamed: silent
      expect(await generateWarnings(config)).toEqual([]);
      expect(readFileSync(file, 'utf8')).toBe(movedPlaceholder(names));
      writeFileSync(file, movedPlaceholder(names).replace(/'/g, '"') + movedPlaceholder(other));  // both names: silent
      expect(await generateWarnings(config)).toEqual([]);
      writeFileSync(file, `/* before the move it read:\ndeclare module "${other}/custom" {\n*/\n` + movedPlaceholder(names));
      expect(await generateWarnings(config)).toEqual([]);  // the old line in a comment above the renamed one: silent
    });

  it("is optional in Config, 'pgcast' when absent from 8.0.0; another value rejects before any query", async () => {
    expect(finaliseConfig({}).moduleNames).toBe('pgcast');
    const right: Config = { moduleNames: 'pgcast' };
    void right;
    // @ts-expect-error 'zapatos' or 'pgcast'
    const wrong: Config = { moduleNames: 'pgcats' };
    void wrong;
    await expect(codegenWithoutQueries({ ...scenes, moduleNames: 'pgcats' as 'pgcast' })).rejects
      .toThrow(`moduleNames must be 'pgcast' (the default) or 'zapatos', not 'pgcats'`);
  });

  it("writes by default what moduleNames: 'pgcast' writes, its snapshot unchanged", async () => {
    const { ts: schema, customTypeSourceFiles } = await tsForConfig(finaliseConfig({ schemas: customTypesSchemas, ...quiet, db: db() }), noDebug);
    const snapshot = (file: string) => readFileSync(fileURLToPath(new URL(`${snapshotDir}/${file}`, import.meta.url)), 'utf8');
    expect(schema).toBe(snapshot('moduleNames-pgcast.d.ts'));
    expect(customFiles(customTypeSourceFiles)).toBe(snapshot('moduleNames-pgcast.custom.d.ts'));
  });
});

// 8.0.0's default, pgcast/*, fails to compile on 7.x's zapatos alias: generate(), check() and the CLI look the name up first
describe('the check that <moduleNames>/db resolves (#1020)', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  let project: string, outDir: string, log: MockInstance<typeof console.log>;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pgcast-resolve-'));  // outside `projects`: no name resolves unless installed
    outDir = join(project, 'src');
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** The project installs this package under `name` alone, as an npm alias does. */
  const installedAs = (name: 'zapatos' | 'pgcast') => {
    mkdirSync(join(project, 'node_modules'));
    symlinkSync(root, join(project, 'node_modules', name), 'dir');
  };
  const out = (line: string) => line.split(outDir).join('<out>');
  const users = { schemas: { public: only('users') } };

  const stop = 'pgcast/db does not resolve from <out>/pgcast, but zapatos/db does: 8.0 writes pgcast/* when moduleNames ' +
    'is not set. Add "moduleNames": "zapatos" to the generator\'s config (pgcastconfig.json, zapatosconfig.json, the CLI\'s ' +
    'argument, or the object given to generate() or check()), or install the package as pgcast@npm:@pgcast/pgcast: ' +
    'https://pgcast.dev/switching#from-8-0-moduleNames';
  const otherNote = (names: string, other: string) => `Note: ${names}/db does not resolve from <out>/${names}, but ` +
    `${other}/db does, so the schema's import of ${names}/db can fail to compile (TS2307). Set "moduleNames": "${other}" ` +
    `in the generator's config (pgcastconfig.json, zapatosconfig.json, the CLI's argument, or the object given to generate() or ` +
    `check()), or install the package ` +
    `as ${names}@npm:@pgcast/pgcast: ` +
    'https://pgcast.dev/generator#generate.moduleNames';
  const neitherNote = (names: string, other: string) => `Note: ${names}/db does not resolve from <out>/${names}, nor ` +
    `does ${other}/db, so the schema's import of ${names}/db can fail to compile (TS2307). Install the package as ` +
    `${names}@npm:@pgcast/pgcast, not as plain @pgcast/pgcast; a tsconfig "paths" entry for ${names}/db also works, ` +
    'which this note cannot see.';

  /** The notes of a run of `run`, but the bigint note, which comes once per process. */
  const notesOf = async (run: (config: Config) => Promise<unknown>, config: Config) => {
    rmSync(outDir, { recursive: true, force: true });  // no note of the other mode's schema
    const warnings: string[] = [];
    await run({ ...users, ...quiet, warningListener: s => warnings.push(out(s)), db: db(), outDir, ...config });
    return warnings.filter(w => w.startsWith('Note:') && !w.startsWith('Note: this database has bigint'));
  };

  it.each([
    ['generate()', (config: Config) => generateDefault(config)],
    ['check()', (config: Config) => checkDefault(config)],
  ])('stops %s before any query, writing nothing, without moduleNames on the zapatos alias', async (_, run) => {
    installedAs('zapatos');
    const queries: string[] = [];
    const debugListener = (s: string) => { if (s.startsWith('>>> query')) queries.push(s); };
    const error = await run({ ...users, ...quiet, debugListener, db: unreachable, outDir }).catch((e: Error) => e);
    expect(out((error as Error).message)).toBe(stop);
    expect(queries).toEqual([]);
    expect(existsSync(outDir)).toBe(false);
    // null is absent too, as JSON gives it
    expect(out((await run({ ...users, ...quiet, db: unreachable, outDir, ...JSON.parse('{"moduleNames":null}') })
      .catch((e: Error) => e) as Error).message)).toBe(stop);
  });

  // finaliseConfig() takes the config's own keys: an inherited moduleNames names no folder, and counts as absent
  it.each([
    ['generate()', generateDefault], ['check()', checkDefault],
  ] as const)('stops %s when moduleNames is only inherited, as finaliseConfig() reads it', async (_, run) => {
    installedAs('zapatos');
    const inherited = Object.assign(Object.create({ moduleNames: 'zapatos' }) as Config, { ...users, ...quiet, db: unreachable, outDir });
    expect(out((await run(inherited).catch((e: Error) => e) as Error).message)).toBe(stop);
    expect(existsSync(outDir)).toBe(false);
  });

  it.each([[[]], [['--check']]])('stops the CLI with flags %j, its message alone on stdout, with code 1', async flags => {
    installedAs('zapatos');
    const json = JSON.stringify({ ...users, db: unreachable, outDir, warningListener: true });
    expect(await runCli([...flags, json], project)).toBe(1);
    expect(log.mock.calls.map(args => out(args.join(' ')))).toEqual([stop]);
    expect(existsSync(outDir)).toBe(false);
  });

  it.each([
    ['generate()', generateDefault], ['check()', checkDefault],
  ] as const)('only notes %s with moduleNames set, the other name installed, first among its notes', async (_, run) => {
    installedAs('zapatos');
    const missingExclude = { schemas: { public: { include: ['users'] } } as unknown as Schemas };  // noted after the queries
    const pgcast = await notesOf(run, { ...missingExclude, moduleNames: 'pgcast' });
    expect(pgcast[0]).toBe(otherNote('pgcast', 'zapatos'));
    expect(pgcast.slice(1)).toEqual([expect.stringMatching(/^Note: the schemas rule of "public" has no exclude/)]);
    if (run === generateDefault) expect(existsSync(join(outDir, 'pgcast/schema.d.ts'))).toBe(true);
    rmSync(join(project, 'node_modules'), { recursive: true });
    installedAs('pgcast');
    expect(await notesOf(run, { moduleNames: 'zapatos' })).toEqual([otherNote('zapatos', 'pgcast')]);
    if (run === generateDefault) expect(existsSync(join(outDir, 'zapatos/schema.d.ts'))).toBe(true);
  });

  it.each([
    ['generate()', generateDefault], ['check()', checkDefault],
  ] as const)('notes %s when neither name resolves, with moduleNames set or not', async (_, run) => {
    expect(await notesOf(run, {})).toEqual([neitherNote('pgcast', 'zapatos')]);
    if (run === generateDefault) expect(existsSync(join(outDir, 'pgcast/schema.d.ts'))).toBe(true);
    expect(await notesOf(run, { moduleNames: 'pgcast' })).toEqual([neitherNote('pgcast', 'zapatos')]);
    expect(await notesOf(run, { moduleNames: 'zapatos' })).toEqual([neitherNote('zapatos', 'pgcast')]);
  });

  it('prints the note on the CLI\'s --check before the files it compares', async () => {
    const json = JSON.stringify({ ...users, db: db(), outDir, warningListener: true, moduleNames: 'zapatos' });
    expect(await runCli(['--check', json], project)).toBe(1);
    const lines = log.mock.calls.map(args => out(args.join(' '))).filter(line => !line.startsWith('Note: this database has bigint'));
    expect(lines[0]).toBe(neitherNote('zapatos', 'pgcast'));
    expect(lines[1]).toBe('Missing: <out>/zapatos/schema.d.ts');
  });

  // from the schema's folder, as TypeScript resolves its import, not from the current folder, which installs neither
  it.each(['zapatos', 'pgcast'] as const)('says nothing when the name resolves from outDir, installed as %s', async name => {
    installedAs(name);
    const config: Config = name === 'zapatos' ? { moduleNames: 'zapatos' } : {};
    expect(await notesOf(generateDefault, config)).toEqual([]);
    expect(existsSync(join(outDir, name, 'schema.d.ts'))).toBe(true);
    expect(await notesOf(checkDefault, config)).toEqual([]);
  });
});

// a test runs the CLI up to four times, on the main schema or in a child process: a loaded machine slows it past
// vitest's 5 s (#1040)
describe('the CLI with --check (#556)', { timeout: 30_000 }, () => {
  // schemas of their own, committed to this file's database: a domain gives a placeholder and custom/index.d.ts;
  // generate_check_plain has no custom type, so neither
  beforeAll(() => t.pool.query(`
    CREATE SCHEMA generate_check;
    CREATE DOMAIN generate_check.scene_title AS text;
    CREATE TABLE generate_check.scenes (id int PRIMARY KEY, title generate_check.scene_title);
    CREATE SCHEMA generate_check_plain;
    CREATE TABLE generate_check_plain.takes (id int PRIMARY KEY, number int);
  `));
  afterAll(() => t.pool.query('DROP SCHEMA generate_check, generate_check_plain CASCADE'));

  let dir: string, outDir: string, log: MockInstance<typeof console.log>;
  beforeEach(() => {
    dir = mkdtempSync(join(projects, 'pgcast-check-'));  // the folder the CLI runs in: no config file
    outDir = join(dir, 'src');
    vi.stubEnv('PGCAST_CHECK_URL', db().connectionString);  // never in an argument
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const
    json = (config: Config = {}) => JSON.stringify({
      db: { connectionString: '{{PGCAST_CHECK_URL}}' }, outDir, schemas: { generate_check: all }, warningListener: false,
      moduleNames: 'zapatos', ...config,
    }),
    schemaFile = 'zapatos/schema.d.ts',
    indexFile = 'zapatos/custom/index.d.ts',
    placeholderFile = 'zapatos/custom/PgScene_title.d.ts',
    upToDate = 'The generated files in <out>/zapatos are up to date.',
    printed = () => log.mock.calls.map(args => args.join(' ').split(outDir).join('<out>')),
    // every file and folder under outDir, with its content and mtime
    tree = () => existsSync(outDir) ? readdirSync(outDir, { recursive: true }).map(String).sort().map(f => {
      const path = join(outDir, f), stat = statSync(path);
      return [f, stat.mtimeMs, stat.isFile() ? readFileSync(path, 'utf8') : 'folder'];
    }) : 'no outDir';

  /** The files written, each given an old mtime, so that a rewrite in the same millisecond still shows. */
  const generated = async (config: Config = {}) => {
    expect(await runCli([json(config)], dir)).toBe(0);
    for (const f of readdirSync(outDir, { recursive: true })) utimesSync(join(outDir, String(f)), 1e6, 1e6);
    log.mockClear();
  };

  /** A check's exit code and what it printed, after asserting it wrote nothing. */
  const check = async (args = ['--check', json()]) => {
    const before = tree();
    const code = await runCli(args, dir);
    expect(tree()).toEqual(before);
    return { code, printed: printed() };
  };

  // decision 019 § 4: what 8.0 does, asked for by the removed enum options' kept values and by JSON null
  it('checks files generated with the removed enum options at their kept values against those generated without', async () => {
    writeFileSync(join(dir, 'pgcastconfig.json'), json({ ...main, ...JSON.parse('{"typeEnumsAcrossSchemas":true,"enumOrder":"declared"}') }));
    expect(await runCli([], dir)).toBe(0);
    expect((await check(['--check'])).code).toBe(0);
    expect((await check(['--check', '{"typeEnumsAcrossSchemas":null,"enumOrder":null}'])).code).toBe(0);
    expect(await checkFiles({ ...main, ...quiet, db: db(), outDir })).toBe(true);
    expect(readFileSync(join(outDir, schemaFile), 'utf8')).toContain("status: ('draft' | 'published' | 'archived');");
  });

  it.each(['enumArraysTypedAsText', 'intervalsTypedAsObjects'])(
    'checks the %s default against declarations on disk', async key => {
      const legacy = { ...main, [key]: false };
      writeFileSync(join(dir, 'pgcastconfig.json'), json(legacy));
      expect(await runCli([], dir)).toBe(0);
      expect((await check(['--check'])).code).toBe(0);
      const defaults = JSON.stringify({ [key]: null });
      expect((await check(['--check', defaults])).code).toBe(1);
      expect(await runCli([defaults], dir)).toBe(0);
      const config = { ...main, ...quiet, db: db(), outDir };
      expect(await checkFiles(config)).toBe(true);
      await generate({ ...config, [key]: false });
      expect(await checkFiles(config)).toBe(false);
    });

  it('without --check, writes the files and exits with 0, as generate() does', async () => {
    expect(await runCli([json()], dir)).toBe(0);
    expect(files(outDir)).toEqual([placeholderFile, indexFile, schemaFile]);
    expect(printed()).toEqual([]);
  });

  it('ignores a flag after the JSON argument, as Zapatos 6.6.1 does, with a note through warningListener', async () => {
    const
      note = (flag: string) => `Note: flag ${flag} ignored after the JSON argument: only --check may follow it.`,
      notes = () => printed().filter(line => line.startsWith('Note: flag'));
    // -h, a single dash, is ignored there without a note, as any later argument
    expect(await runCli([json({ warningListener: true }), '--chek', '-h'], dir)).toBe(0);
    expect(files(outDir)).toEqual([placeholderFile, indexFile, schemaFile]);
    expect(notes()).toEqual([note('--chek')]);
    log.mockClear();
    for (const f of readdirSync(outDir, { recursive: true })) utimesSync(join(outDir, String(f)), 1e6, 1e6);
    // with --check too, before or after it: a check, each flag noted before its result; warningListener: false silences them
    const { code, printed: lines } = await check(['--check', json({ warningListener: true }), '--help', '--chek']);
    expect([code, lines.filter(line => !line.startsWith('Note: this database has bigint'))])
      .toEqual([0, [note('--help'), note('--chek'), upToDate]]);
    log.mockClear();
    expect(await check([json(), '--check', '--chek'])).toEqual({ code: 0, printed: [upToDate] });
  });

  it('exits with 0 when the files are up to date, with --check before or after the JSON argument', async () => {
    await generated();
    expect(await check()).toEqual({ code: 0, printed: [upToDate] });
    expect(await check([json(), '--check'])).toEqual({ code: 0, printed: [upToDate, upToDate] });
  });

  it('exits with 1 and names schema.d.ts when it was edited or deleted', async () => {
    await generated();
    writeFileSync(join(outDir, schemaFile), readFileSync(join(outDir, schemaFile), 'utf8') + '\n');
    expect(await check()).toEqual({
      code: 1, printed: [`Out of date: <out>/${schemaFile}`, 'Run the generator without --check to write it.'],
    });
    log.mockClear();
    rmSync(join(outDir, schemaFile));
    expect(await check()).toEqual({
      code: 1, printed: [`Missing: <out>/${schemaFile}`, 'Run the generator without --check to write it.'],
    });
  });

  it('exits with 1 and names schema.d.ts once the database has a column it lacks', async () => {
    await generated();
    await t.pool.query('ALTER TABLE generate_check.scenes ADD COLUMN runtime_minutes int');
    try {
      expect(await check()).toEqual({
        code: 1, printed: [`Out of date: <out>/${schemaFile}`, 'Run the generator without --check to write it.'],
      });
    } finally {
      await t.pool.query('ALTER TABLE generate_check.scenes DROP COLUMN runtime_minutes');
    }
  });

  it('exits with 1 and names custom/index.d.ts when it was edited: each run writes it again', async () => {
    await generated();
    writeFileSync(join(outDir, indexFile), '// edited\n');
    expect(await check()).toEqual({
      code: 1, printed: [`Out of date: <out>/${indexFile}`, 'Run the generator without --check to write it.'],
    });
  });

  it('exits with 1 and names a placeholder only when it is missing: an edited one is yours', async () => {
    await generated();
    writeFileSync(join(outDir, placeholderFile), 'declare module \'zapatos/custom\' { export type PgScene_title = `scene-${number}`; }\n');
    expect(await check()).toEqual({ code: 0, printed: [upToDate] });
    log.mockClear();
    rmSync(join(outDir, placeholderFile));
    expect(await check()).toEqual({
      code: 1, printed: [`Missing: <out>/${placeholderFile}`, 'Run the generator without --check to write it.'],
    });
  });

  it('exits with 0 on a schema with no custom type, comparing no custom/index.d.ts, which no run writes', async () => {
    const plain = { schemas: { generate_check_plain: all } };
    await generated(plain);
    expect(files(outDir)).toEqual([schemaFile]);
    expect(await check(['--check', json(plain)])).toEqual({ code: 0, printed: [upToDate] });
    expect(existsSync(join(outDir, 'zapatos/custom'))).toBe(false);
  });

  it('exits with 1 and names every file before the first run, creating no folder', async () => {
    expect(await check()).toEqual({
      code: 1,
      printed: [
        `Missing: <out>/${schemaFile}`, `Missing: <out>/${indexFile}`, `Missing: <out>/${placeholderFile}`,
        'Run the generator without --check to write them.',
      ],
    });
    expect(existsSync(outDir)).toBe(false);
  });

  it('compares the files of outExt, and of moduleNames', async () => {
    await generated({ outExt: '.ts', moduleNames: 'pgcast' });
    expect(await check(['--check', json({ outExt: '.ts', moduleNames: 'pgcast' })]))
      .toEqual({ code: 0, printed: ['The generated files in <out>/pgcast are up to date.'] });
    log.mockClear();
    expect((await check()).printed[0]).toBe(`Missing: <out>/${schemaFile}`);
  });

  it('prints the notes a run prints through warningListener, before its result, but no placeholder it would write', async () => {
    // a rule with no exclude, noted after a run's writes; an include entry that matches nothing, noted while reading
    const schemas = { generate_check: { include: ['scenes', 'no_such_table'] } } as unknown as Schemas;
    const { code, printed: lines } = await check(['--check', json({ warningListener: true, schemas })]);
    expect(code).toBe(1);
    expect(lines.filter(line => !line.startsWith('Note: this database has bigint'))).toEqual([
      expect.stringMatching(/^Note: the include entry "no_such_table" of schema "generate_check" matches no relation there/),
      expect.stringMatching(/^Note: the schemas rule of "generate_check" has no exclude/),
      `Missing: <out>/${schemaFile}`, `Missing: <out>/${indexFile}`, `Missing: <out>/${placeholderFile}`,
      'Run the generator without --check to write them.',
    ]);
  });

  it.each([[[]], [['--check']]])('prints a failed query and ends with process.exit(1) with flags %j, with no note', async flags => {
    const exited = new Error('process.exit() called');
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw exited; }) as () => never);
    const query = pg.Pool.prototype.query, failures: unknown[] = [];
    vi.spyOn(pg.Pool.prototype, 'query').mockImplementation(function (this: pg.Pool, ...args: any[]) {
      return (query as any).apply(this, args).catch((e: unknown) => { failures.push(e); throw e; });
    } as any);
    const args = [...flags, JSON.stringify({ db: unreachable, outDir, warningListener: true })];
    await expect(runCli(args, dir)).rejects.toBe(exited);
    expect(exit.mock.calls).toEqual([[1]]);
    expect(log.mock.calls).toEqual([['*** error 0 ***', failures[0]]]);
    expect(failures[0]).toMatchObject({ code: 'ECONNREFUSED' });
    expect(existsSync(outDir)).toBe(false);
  });

  // the export, for a script that calls generate() with a config built in code (#559)
  describe('check(), from zapatos/generate', () => {
    /** Its result, and each line it gave each listener, unless `listeners` is false, after asserting it wrote nothing. */
    const checked = async (config: Config = {}, listeners = true) => {
      const before = tree(), progress: string[] = [], warnings: string[] = [], out = (line: string) => line.split(outDir).join('<out>');
      const result = await checkFiles({
        db: db(), outDir, schemas: { generate_check: all }, moduleNames: 'zapatos',
        ...listeners ? { progressListener: line => progress.push(out(line)), warningListener: line => warnings.push(out(line)) } : {},
        ...config,
      });
      expect(tree()).toEqual(before);
      const bigintNote = (line: string) => line.startsWith('Note: this database has bigint');  // once per process
      return { result, progress, warnings: warnings.filter(line => !bigintNote(line)), printed: printed().filter(line => !bigintNote(line)) };
    };

    it('checks missing, current and stale files with rejectOnQueryError: true, the value 8.0 keeps', async () => {
      const config: Config = JSON.parse('{"rejectOnQueryError": true}');
      expect((await checked(config)).result).toBe(false);
      await generated();
      expect((await checked(config)).result).toBe(true);
      writeFileSync(join(outDir, schemaFile), 'stale schema');
      expect((await checked(config)).result).toBe(false);
    });

    // as 7.x, which read a key of it before any query, where generate() takes either for the defaults
    it.each([undefined, null])('rejects given %s with a TypeError, before any query', async config => {
      vi.stubEnv('PGHOST', '127.0.0.1');  // where the defaults' pool would connect
      vi.stubEnv('PGPORT', '1');
      const query = vi.spyOn(pg.Pool.prototype, 'query');
      await expect(checkFiles(config as unknown as Config)).rejects.toBeInstanceOf(TypeError);
      expect(query).not.toHaveBeenCalled();
    });

    it('resolves to true when the files are up to date, with one line through progressListener', async () => {
      await generated();
      expect(await checked()).toEqual({ result: true, progress: [upToDate], warnings: [], printed: [] });
    });

    it('resolves to false once the database has a column schema.d.ts lacks, naming it through warningListener', async () => {
      await generated();
      await t.pool.query('ALTER TABLE generate_check.scenes ADD COLUMN runtime_minutes int');
      try {
        expect(await checked()).toEqual({ result: false, progress: [], warnings: [`Out of date: <out>/${schemaFile}`], printed: [] });
      } finally {
        await t.pool.query('ALTER TABLE generate_check.scenes DROP COLUMN runtime_minutes');
      }
    });

    it('resolves to false when a placeholder is missing, and true when it was edited: it is yours', async () => {
      await generated();
      writeFileSync(join(outDir, placeholderFile), 'declare module \'zapatos/custom\' { export type PgScene_title = `scene-${number}`; }\n');
      expect((await checked()).result).toBe(true);
      rmSync(join(outDir, placeholderFile));
      expect(await checked()).toEqual({ result: false, progress: [], warnings: [`Missing: <out>/${placeholderFile}`], printed: [] });
    });

    it('names every file before the first run, after the notes of a run, and gives no hint of the CLI', async () => {
      const schemas = { generate_check: { include: ['scenes', 'no_such_table'] } } as unknown as Schemas;
      const { result, warnings } = await checked({ schemas });
      expect(result).toBe(false);
      expect(warnings).toEqual([
        expect.stringMatching(/^Note: the include entry "no_such_table" of schema "generate_check" matches no relation there/),
        expect.stringMatching(/^Note: the schemas rule of "generate_check" has no exclude/),
        `Missing: <out>/${schemaFile}`, `Missing: <out>/${indexFile}`, `Missing: <out>/${placeholderFile}`,
      ]);
      expect(existsSync(outDir)).toBe(false);
    });

    it('prints with the default listeners what is stale, through console.log, and nothing when up to date', async () => {
      expect(await checked({}, false)).toEqual({
        result: false, progress: [], warnings: [],
        printed: [`Missing: <out>/${schemaFile}`, `Missing: <out>/${indexFile}`, `Missing: <out>/${placeholderFile}`],
      });
      await generated();
      expect(await checked({}, false)).toEqual({ result: true, progress: [], warnings: [], printed: [] });
      expect(await checked({ progressListener: true, warningListener: false }, false)).toEqual({
        result: true, progress: [], warnings: [], printed: [upToDate],
      });
    });

    it('compares the files of outExt, and of moduleNames', async () => {
      await generated({ outExt: '.ts', moduleNames: 'pgcast' });
      expect(await checked({ outExt: '.ts', moduleNames: 'pgcast' })).toEqual({
        result: true, progress: ['The generated files in <out>/pgcast are up to date.'], warnings: [], printed: [],
      });
      expect((await checked()).warnings[0]).toBe(`Missing: <out>/${schemaFile}`);
    });
  });

  // cli.ts as npm runs it, in a child process, built by tsc with the build's tsconfig: its exit code is the check's
  describe('the built generator and its CLI', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    let build: string;
    beforeAll(async () => {
      build = mkdtempSync(join(projects, 'pgcast-cli-build-'));
      execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', root, '--outDir', join(build, 'dist'), '--declaration', 'false']);
      const { bin } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { bin: Record<string, string> };
      for (const name of ['pgcast', 'zapatos']) symlinkSync(join(build, bin[name]), join(build, name));
      await t.pool.query(queryTrap);
    });
    afterAll(async () => {
      rmSync(build, { recursive: true, force: true });
      await t.pool.query('DROP SCHEMA query_trap CASCADE');
    });

    /** The URL reaches the child through the environment, never an argument (#67). */
    const child = (args: string[]) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, args, {
        cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_PATH: join(root, 'node_modules') },
      });
      return { status, stdout: stdout.split(outDir).join('<out>'), stderr };
    };
    const run = (...args: string[]) => child([join(build, 'pgcast'), ...args]);

    const failures = [
      { code: 'ECONNREFUSED', db: unreachable },
      { code: 'P0001', db: { connectionString: '{{PGCAST_CHECK_URL}}', options: trapPath } },
    ];
    const expectExit = (result: ReturnType<typeof child>, code: string) => {
      expect(result).toMatchObject({ status: 1, stderr: '' });
      expect(result.stdout).toMatch(/^\*\*\* error \d+ \*\*\*/);
      expect(result.stdout).toContain(code);
      if (code === 'P0001') expect(result.stdout).toContain('introspection fails on purpose');
      expect(result.stdout).not.toMatch(/PGCAST_DEP006|handler ran/);
    };

    // what the CLI prints on a failed query, pinned as 7.x printed it, but the error's stack frames
    const frameless = (stdout: string) => stdout.replace(/(\n {4}at [^\n]*)+ \{\n/, '\n    at … {\n');
    const refused = [
      '*** error 0 *** Error: connect ECONNREFUSED 127.0.0.1:1', '    at … {', `  errno: -${constants.errno.ECONNREFUSED},`,
      "  code: 'ECONNREFUSED',", "  syscall: 'connect',", "  address: '127.0.0.1',", '  port: 1', '}', '',
    ].join('\n');

    it.each(['pgcast', 'zapatos'])('%s prints a failed query on stdout, *** error <seq> *** and the error, and exits with code 1', name => {
      for (const flags of [[], ['--check']]) {
        const result = child([join(build, name), ...flags, json({ db: unreachable })]);
        expect({ ...result, stdout: frameless(result.stdout) }).toEqual({ status: 1, stdout: refused, stderr: '' });
        const trapped = child([join(build, name), ...flags, json({ db: { connectionString: '{{PGCAST_CHECK_URL}}', options: trapPath } })]);
        expect(trapped).toMatchObject({ status: 1, stderr: '' });
        // query 0 reads the domains; the relations query, the first to call lower(), is query 1
        expect(trapped.stdout.split('\n')[0]).toBe('*** error 1 *** error: introspection fails on purpose');
        expect(trapped.stdout).toMatch(/\n {2}code: 'P0001',\n/);
        expect(existsSync(outDir)).toBe(false);
      }
    }, 30_000);

    // a query still waiting for one of the pool's connections never holds the process once the run has failed
    it.each([{}, { max: 1, connectionTimeoutMillis: 20_000 }])('exits on a refused connection within 10 s, with the pool options %j', pool => {
      const started = Date.now();
      const { status, signal, stdout } = spawnSync(process.execPath, [join(build, 'pgcast'), json({ db: { ...unreachable, ...pool } })], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_PATH: join(root, 'node_modules') }, timeout: 10_000,
      });
      expect({ status, signal, stdout: frameless(stdout) }).toEqual({ status: 1, signal: null, stdout: refused });
      expect(Date.now() - started).toBeLessThan(10_000);
    }, 15_000);

    // nor a query still running on the server: here the columns query of cli_locked waits on the lock a migration left
    // open would hold, while the relations query of cli_failing fails at 0.2 s
    it('prints a failed query and exits at once while another query waits on a lock, including with --check', async () => {
      await t.pool.query(`
        CREATE SCHEMA cli_failing; CREATE TABLE cli_failing.bad (id int);
        CREATE SCHEMA cli_locked; CREATE TABLE cli_locked.films (id int PRIMARY KEY, n int DEFAULT 1);
        CREATE SCHEMA query_trap_slow;
        CREATE FUNCTION query_trap_slow.lower(n name) RETURNS text LANGUAGE plpgsql AS $$ BEGIN
          IF n = 'bad' THEN PERFORM pg_sleep(0.2); RAISE EXCEPTION 'introspection fails on purpose'; END IF;
          RETURN pg_catalog.lower(n::text);
        END $$;
      `);
      const holder = await t.pool.connect();
      try {
        await holder.query('BEGIN; LOCK TABLE cli_locked.films IN ACCESS EXCLUSIVE MODE');
        const config = json({
          db: { connectionString: '{{PGCAST_CHECK_URL}}', options: '-c search_path=query_trap_slow,pg_catalog' },
          schemas: { cli_failing: all, cli_locked: all },
        });
        for (const flags of [[], ['--check']]) {
          const started = Date.now();
          const { status, signal, stdout } = spawnSync(process.execPath, [join(build, 'pgcast'), ...flags, config], {
            cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_PATH: join(root, 'node_modules') }, timeout: 5_000,
          });
          expect({ flags, status, signal, first: stdout.split('\n')[0] }).toEqual({
            flags, status: 1, signal: null, first: expect.stringMatching(/^\*\*\* error \d+ \*\*\* error: introspection fails on purpose$/),
          });
          expect(Date.now() - started).toBeLessThan(5_000);
          expect(existsSync(outDir)).toBe(false);
        }
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
        await t.pool.query('DROP SCHEMA cli_failing, cli_locked, query_trap_slow CASCADE');
      }
    }, 20_000);

    describe.each(['generate', 'tsForConfig', 'check'])('%s on a failed query', method => {
      it.each([undefined, null, true])('rejects with the driver error with rejectOnQueryError = %s', option => {
        mkdirSync(dirname(join(outDir, schemaFile)), { recursive: true });
        writeFileSync(join(outDir, schemaFile), 'previous schema');
        const before = tree();
        for (const { code, db } of failures) {
          const script = `
            const assert = require('node:assert/strict'), pg = require('pg');
            const lib = require(process.argv[1]), method = process.argv[2], code = process.argv[3];
            const config = JSON.parse(process.argv[4]);
            if (config.db.options) config.db.connectionString = process.env.PGCAST_CHECK_URL;
            const query = pg.Pool.prototype.query;
            let original;
            pg.Pool.prototype.query = function (...args) {
              return query.apply(this, args).catch(error => { original = error; throw error; });
            };
            const complete = lib.finaliseConfig(config);
            process.exitCode = 2;  // an unsettled promise cannot pass the rejection test
            const result = method === 'tsForConfig' ? lib.tsForConfig({ ...complete, ...config }, () => {}) : lib[method](config);
            result.then(() => assert.fail('resolve handler ran'), error => {
              assert.equal(error, original);
              assert.equal(error.code, code);
              if (code === 'P0001') {
                assert.ok(error instanceof pg.DatabaseError);
                assert.equal(error.message, 'introspection fails on purpose');
              }
              process.exitCode = 0;
            });
          `;
          const result = child(['-e', script, join(build, 'dist/generate'), method, code,
            JSON.stringify({ db, outDir, schemas: { generate_check: all }, warningListener: true, rejectOnQueryError: option })]);
          expect(result).toEqual({ status: 0, stdout: '', stderr: '' });
          expect(tree()).toEqual(before);
        }
      });
    });

    // 7.x's check() read the key through a getter too, and exited
    it('rejects check() before any query when a config getter returns rejectOnQueryError: false', () => {
      const script = `
        class Config { get rejectOnQueryError() { return false; } }
        const config = new Config();
        config.db = JSON.parse(process.argv[2]);
        require(process.argv[1]).check(config).then(() => console.log('resolved'), e => console.log(e.message));
      `;
      expect(child(['-e', script, join(build, 'dist/generate'), JSON.stringify(unreachable)])).toEqual({
        status: 0, stderr: '', stdout: 'rejectOnQueryError was removed in 8.0, which always does what rejectOnQueryError: true did; ' +
          'delete it from the generator\'s config: https://pgcast.dev/switching#from-8-0-rejectOnQueryError\n',
      });
    });

    // pnpm's bin shims set NODE_PATH to a folder where the workspace's other packages install their aliases, and
    // TypeScript reads no NODE_PATH: the lookup walks node_modules up from the schema's folder alone
    it('looks <moduleNames>/db up in node_modules from the schema\'s folder, never in NODE_PATH', () => {
      const hoisted = mkdtempSync(join(tmpdir(), 'pgcast-hoisted-')), project = mkdtempSync(join(tmpdir(), 'pgcast-legacy-'));
      try {
        mkdirSync(join(hoisted, 'node_modules'));
        symlinkSync(root, join(hoisted, 'node_modules/pgcast'), 'dir');
        const env = { ...process.env, NODE_PATH: [join(root, 'node_modules'), join(hoisted, 'node_modules')].join(delimiter) };
        const projectOut = join(project, 'src');
        const first = (bin: string) => {
          const { status, stdout } = spawnSync(process.execPath, [join(build, bin), JSON.stringify({ db: unreachable, outDir: projectOut, warningListener: true })], {
            cwd: project, encoding: 'utf8', env,
          });
          return { status, first: stdout.split(projectOut).join('<out>').split('\n')[0] };
        };
        expect(first('pgcast')).toEqual({
          status: 1, first: 'Note: pgcast/db does not resolve from <out>/pgcast, nor does zapatos/db, so the schema\'s import of ' +
            'pgcast/db can fail to compile (TS2307). Install the package as pgcast@npm:@pgcast/pgcast, not as plain @pgcast/pgcast; ' +
            'a tsconfig "paths" entry for pgcast/db also works, which this note cannot see.',
        });
        mkdirSync(join(project, 'node_modules'));
        symlinkSync(root, join(project, 'node_modules/zapatos'), 'dir');
        expect(first('zapatos')).toEqual({
          status: 1, first: 'pgcast/db does not resolve from <out>/pgcast, but zapatos/db does: 8.0 writes pgcast/* when moduleNames ' +
            'is not set. Add "moduleNames": "zapatos" to the generator\'s config (pgcastconfig.json, zapatosconfig.json, the CLI\'s ' +
            'argument, or the object given to generate() or check()), or install the package as pgcast@npm:@pgcast/pgcast: ' +
            'https://pgcast.dev/switching#from-8-0-moduleNames',
        });
        expect(existsSync(projectOut)).toBe(false);
      } finally {
        rmSync(hoisted, { recursive: true, force: true });
        rmSync(project, { recursive: true, force: true });
      }
    });

    it.each(['pgcast', 'zapatos'])('%s exits on either database error, including with --check', name => {
      for (const { code, db } of failures) {
        writeFileSync(join(dir, 'pgcastconfig.json'), json({ db, warningListener: true }));
        for (const flags of [[], ['--check']]) {
          for (const args of [[], ['{"rejectOnQueryError":true}'], ['{"rejectOnQueryError":null}']]) {
            expectExit(child([join(build, name), ...flags, ...args]), code);
            expect(existsSync(outDir)).toBe(false);
          }
          // which 7.x ignored, and 8.0 refuses before any query: its message alone on stdout, as a failed query's, no stack
          const refused = child([join(build, name), ...flags, '{"rejectOnQueryError":false}']);
          expect(refused).toMatchObject({ status: 1, stderr: '' });
          expect(refused.stdout).toBe('rejectOnQueryError was removed in 8.0, which always does what rejectOnQueryError: true did; ' +
            'delete it from the generator\'s config: https://pgcast.dev/switching#from-8-0-rejectOnQueryError\n');
        }
      }
    }, 30_000);

    it.each(['{}', '{"rejectOnQueryError":true}'])('checks missing, current and stale files with %s', config => {
      const args = json(JSON.parse(config));
      expect(run('--check', args)).toEqual({ status: 1, stderr: '', stdout: [
        ...[schemaFile, indexFile, placeholderFile].map(f => `Missing: <out>/${f}`),
        'Run the generator without --check to write them.', '',
      ].join('\n') });
      expect(existsSync(outDir)).toBe(false);
      expect(run(args)).toEqual({ status: 0, stdout: '', stderr: '' });
      const before = tree();
      expect(run('--check', args)).toEqual({ status: 0, stdout: `${upToDate}\n`, stderr: '' });
      expect(tree()).toEqual(before);
      writeFileSync(join(outDir, schemaFile), 'out of date');
      const stale = tree();
      expect(run(args, '--check')).toEqual({
        status: 1, stdout: `Out of date: <out>/${schemaFile}\nRun the generator without --check to write it.\n`, stderr: '',
      });
      expect(tree()).toEqual(stale);
    }, 30_000);

    it('keeps schema rule and filesystem errors catchable, with a stack on stderr from the CLI', async () => {
      const invalid = { schemas: { generate_check: null } } as unknown as Config;
      const config = { db: db(), outDir, ...quiet };
      await expect(generate({ ...config, ...invalid })).rejects.toBeInstanceOf(TypeError);
      const rule = run(json(invalid));
      expect(rule).toMatchObject({ status: 1, stdout: '' });
      expect(rule.stderr).toMatch(/TypeError: [^\n]+\n    at /);
      writeFileSync(outDir, 'a file');
      await expect(generate({ ...config, schemas: { generate_check: all } })).rejects.toMatchObject({ code: 'ENOTDIR' });
      const file = run(json());
      expect(file).toMatchObject({ status: 1, stdout: '' });
      expect(file.stderr).toMatch(/Error: ENOTDIR[^\n]*\n    at /);
    });

    // without a flag, as Zapatos 6.6.1 runs it (#688): the output and exit code a --help must not change
    it('reads the config file alone, with no argument, printing nothing', () => {
      writeFileSync(join(dir, 'pgcastconfig.json'), json());
      expect(run()).toEqual({ status: 0, stdout: '', stderr: '' });
      expect(files(outDir)).toEqual([placeholderFile, indexFile, schemaFile]);
      expect(run('--check')).toEqual({ status: 0, stdout: `${upToDate}\n`, stderr: '' });
    }, 30_000);

    it('stops on a config it cannot read with Node printing the error and its stack, exit 1', () => {
      const stack = (message: string) => new RegExp(`\\nError: ${message}[^\\n]*\\n    at `);
      const argument = run('{,}');
      expect(argument).toMatchObject({ status: 1, stdout: '' });
      expect(argument.stderr).toMatch(stack('If present, the argument to Zapatos must be valid JSON, and all referenced environment variables must exist: '));
      // a single dash other than -h is still read as the JSON argument
      expect(run('-x').stderr).toMatch(stack('If present, the argument to Zapatos must be valid JSON, '));
      writeFileSync(join(dir, 'pgcastconfig.json'), '{,}');
      const file = run();
      expect(file).toMatchObject({ status: 1, stdout: '' });
      expect(file.stderr).toMatch(stack('If present, pgcastconfig\\.json must be a valid JSON file, '));
      expect(existsSync(outDir)).toBe(false);
    }, 30_000);

    // the usage's text is runCli()'s test (test/unit/cliConfig.test.ts); here, where it goes and the exit code (#688)
    it('prints the usage on stdout for --help or -h, exit 0, and an unknown flag on stderr, exit 1, with no stack', () => {
      writeFileSync(join(dir, 'pgcastconfig.json'), '{,}');  // never read
      const help = run('--help');
      expect(help).toMatchObject({ status: 0, stderr: '' });
      expect(help.stdout).toMatch(/^Usage: pgcast \[--check\] \[config\]\n[^]*\nDocs: https:\/\/pgcast\.dev\/generator#cli\n$/);
      expect(run('-h')).toEqual(help);
      expect(run('--check', '--help', json())).toEqual(help);
      expect(run('--chek', json())).toEqual({
        status: 1, stdout: '', stderr: `Unknown flag --chek: the flags are --check, --help and -h\n${help.stdout}`,
      });
      expect(existsSync(outDir)).toBe(false);
    }, 30_000);
  });
});

/** Files under `root`, relative, with / separators, sorted. */
function files(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => join(e.parentPath, e.name).slice(root.length + 1).split('\\').join('/'))
    .sort();
}

/** Syntax errors only: the text is parsed, not type-checked. */
function syntaxErrors(text: string): string[] {
  const { diagnostics = [] } = ts.transpileModule(text, { fileName: 'schema.ts', reportDiagnostics: true });
  return diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '));
}
