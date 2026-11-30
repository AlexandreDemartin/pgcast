/*
pgcast (fork of Zapatos): https://github.com/AlexandreDemartin/pgcast
Copyright (C) 2026 Alexandre Demartin
Released under the MIT licence: see LICENCE file
*/

import * as fs from 'fs';
import * as path from 'path';
import type * as pg from 'pg';
import type { CompleteConfig } from './config';
import { enumTypesForEnumData } from './enums';
import { moduleNamesOf } from './moduleNames';
import { jsdocText } from './quote';

// kept out of zapatos/generate's exports, like domainRoots.ts

/**
 * A domain typed by the values of its `CHECK`, in its order, with its `COMMENT ON DOMAIN`, unless its `=` is not
 * `pg_catalog`'s (`otherEquality`).
 */
export interface DomainUnion { schema: string; name: string; values: string[]; comment: string | null; otherEquality: boolean }

const
  literal = `'(?:[^']|'')*'::text`,
  // VALUE IN ('a', 'b') and VALUE = ANY (ARRAY['a', 'b']) as pg_get_constraintdef() writes them, and VALUE IN ('a'), matched
  // whole: NULL, another cast, NOT VALID or an OR is another text
  valuesCheck = new RegExp(`^CHECK \\(\\(VALUE = (?:ANY \\(ARRAY\\[${literal}(?:, ${literal})*\\]\\)|${literal})\\)\\)$`);

/**
 * Read in one query the domains of `schemas` over text with one `CHECK` of that form, valid, as 7.x with
 * `domainsTypedAsUnions` did, each marked when its `=` is not `pg_catalog`'s: another, of a schema first in the
 * `search_path`, may let other values through (`'pg'` for `'PG'`), and Postgres records its `pg_depend` row, never that
 * of a built-in operator. Another `CHECK` only narrows its values. From Postgres 17, a domain's `NOT NULL` is a
 * `pg_constraint` row too, `contype = 'n'`.
 */
export const domainUnionsInDatabase = async (schemas: string[], queryFn: (q: pg.QueryConfig) => Promise<pg.QueryResult<any>>) => {
  const
    { rows } = await queryFn({
      text: `
        SELECT n.nspname AS schema, t.typname AS name, c.convalidated AS valid, pg_catalog.pg_get_constraintdef(c.oid) AS def
        , d.description AS comment, current_setting('standard_conforming_strings') AS "standardStrings"
        , EXISTS (
          SELECT 1 FROM pg_catalog.pg_depend dep
          WHERE dep.classid = 'pg_catalog.pg_constraint'::regclass AND dep.objid = c.oid
            AND dep.refclassid = 'pg_catalog.pg_operator'::regclass
            AND dep.refobjid <> 'pg_catalog.=(pg_catalog.text, pg_catalog.text)'::regoperator
        ) AS "otherEquality"
        FROM pg_catalog.pg_type t
        JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        JOIN pg_catalog.pg_constraint c ON c.contypid = t.oid AND c.contype = 'c'
        LEFT JOIN pg_catalog.pg_description d
          ON d.objoid = t.oid AND d.classoid = 'pg_catalog.pg_type'::regclass AND d.objsubid = 0
        WHERE t.typtype = 'd' AND t.typbasetype = 'pg_catalog.text'::regtype AND n.nspname = ANY($1)
        ORDER BY n.nspname, t.typname, c.conname`,
      values: [schemas],
    }),
    checks = new Map<string, any[]>();

  for (const row of rows) {
    const key = JSON.stringify([row.schema, row.name]);
    checks.set(key, [...checks.get(key) ?? [], row]);
  }
  return [...checks.values()].flatMap((domainChecks): DomainUnion[] => {
    const forms = domainChecks.filter(check => valuesCheck.test(check.def));
    if (forms.length !== 1 || !forms[0].valid) return [];
    const
      { schema, name, def, comment, standardStrings, otherEquality } = forms[0],
      values: string[] = def.match(/'(?:[^']|'')*'::text/g).map((value: string) => value.slice(1, -7).replace(/''/g, `'`));
    // with standard_conforming_strings off, pg_get_constraintdef() doubles a backslash, and writes no E before the quote
    if (standardStrings === 'off' && values.some(value => value.includes('\\'))) return [];
    return [{ schema, name, values: [...new Set(values)], comment, otherEquality }];
  });
};

/** The unions of one schema, declared as its enums are, each under `schemaJSDoc` with its name and its comment. */
export const unionTypesForDomains = (unions: DomainUnion[], schemaPrefix: string, schemaJSDoc: boolean) =>
  unions.map(({ name, values, comment }) => {
    const lines = (text: string) => jsdocText(text).split(/\r\n?|\n/).join('\n * ');
    return (schemaJSDoc ? `\n/**\n * ${lines(`**${schemaPrefix}${name}**`)}\n * - Domain in database` +
      (comment ? `\n *\n * ${lines(comment)}` : '') + '\n */' : '') + enumTypesForEnumData({ [name]: values });
  }).join('');

/**
 * Note each placeholder on disk that holds what an earlier release wrote untouched, in the order of the unions: the
 * base type, `string` (`untouched`), which still types its columns, or the union named with an import that
 * `zapatos/schema` also declares as a type of the placeholder's own name, as 6.10.0 wrote it (`importing`), which fails
 * to compile (TS2440). Then each that names a db type or an enum with no import, as Zapatos 6.6.1 wrote it (`unimported`,
 * by name, with the enum it would import, or none for db), which fails to compile (TS2503; TS2304, or TS2552 where a
 * type of a close name is in scope). Whitespace aside, so that a CRLF checkout or a formatter's spacing leaves it
 * untouched; any other change, a formatter's quotes included, makes it the user's. Then each, fresh or as generated,
 * that names an enum with a capital letter with no import, as Zapatos 6.6.1 and pgcast still write it (`capitalised`),
 * which fails to compile (TS2304; TS2456 under the enum's own name), unless a global type takes the name: it then types
 * its columns, or fails (TS2314) if it is generic. The generator cannot see every global type (DOM types), so the note
 * says so rather than list them.
 */
export const warnAboutPlaceholdersOnDisk = (placeholders: (readonly [name: string, domain: string, union: string])[],
  files: Record<string, string>, config: CompleteConfig, importing: Record<string, string>,
  untouched: Record<string, string>,
  unimported: (readonly [name: string, type: string, text: string, enumName: string])[],
  capitalised: CapitalisedEnumPlaceholder[] = []) => {
  const
    warn = config.warningListener === true ? console.log : config.warningListener || (() => void 0),
    names = moduleNamesOf(config),
    bare = (text: string) => text.replace(/\s+/g, ' ').trim(),
    fileOf = (name: string) => path.join(config.outDir, names, 'custom', name + config.outExt),
    onDisk = (file: string) => fs.existsSync(file) ? bare(fs.readFileSync(file, 'utf8')) : undefined;

  for (const [name, domain, union] of placeholders) {
    const file = fileOf(name), text = onDisk(file);
    if (text === undefined || text === bare(files[name]) ||
      text !== bare(importing[name]) && text !== bare(untouched[name])) continue;
    warn(`Note: ${domain} is typed by the values of its CHECK as ${union} in ${names}/schema, ` +
      (text === bare(importing[name]) ?
        `and its placeholder ${file}, written before, names it too, but imports ${name} from ${names}/schema, which ` +
        `also declares a type of that name, the placeholder's own: it fails to compile (TS2440). Delete it: ` +
        `the next run writes it naming the union with no import.` :
        `but its placeholder ${file}, written before, still types its columns. To type them by the database, delete it: ` +
        `the next run writes it naming the union.`));
  }

  for (const [name, type, written, enumName] of unimported) {
    const file = fileOf(name), text = onDisk(file);
    if (text === undefined || text === bare(files[name]) || text !== bare(written)) continue;
    const [module, code, line] = enumName ?
      ['schema', 'TS2304, or TS2552 where a type of a close name is in scope',
        `import type { ${enumName} } from '${names}/schema';`] :
      ['db', 'TS2503', `import type * as db from '${names}/db';`];
    warn(`Note: the placeholder ${file}, written before, names ${type} with no import of ${names}/${module}: it fails ` +
      `to compile (${code}), and under skipLibCheck its columns are ${type.endsWith('[]') ? 'any[]' : 'any'}. Add ` +
      `${line} inside its declare module, or delete it: the next run writes it with that import.`);
  }

  for (const { name, type, enumType, label, qualified, imports } of capitalised) {
    const file = fileOf(name), text = onDisk(file), self = name === enumType;
    if (text !== undefined && text !== bare(files[name])) continue;
    warn(`Note: the placeholder ${file} names enum ${label} as ${type} with no import of ${names}/schema, as Zapatos ` +
      `6.6.1 did: it fails to compile (${self ? 'TS2456' : 'TS2304, or TS2552 where a type of a close name is in scope'}), ` +
      `and under skipLibCheck its columns are ${type.endsWith('[]') ? 'any[]' : 'any'}${self ? '' : '; where a global ' +
        'type takes that name, it compiles and types them by that type, or fails (TS2314) if that type is generic'}. ` +
      (imports ?
      `Add import type { ${enumType} } from '${names}/schema'; inside its declare module.` :
      `Change ${type} there to import('${names}/schema').${qualified}${type.endsWith('[]') ? '[]' : ''}.`));
  }
};

/** A domain's placeholder that names an enum with a capital letter, `enumType`, with no import (`imports` if it can). */
export interface CapitalisedEnumPlaceholder {
  name: string; type: string; enumType: string; label: string; qualified: string; imports: boolean;
}

/** A domain left out of the unions, its placeholder `name`, what its union's name is now, and what a run writes. */
export interface LeftOutDomain {
  name: string; label: string; domain: string; union: string; now: string; fresh: string; texts: string[];
}

/**
 * The placeholders on disk of `domains` that hold what a run typing the domain wrote, naming its union (`texts`, with
 * and without the import of its own name): the name it imports from `zapatos/schema` is now another type, or none. An
 * edited one is the user's.
 */
export const leftOutPlaceholdersOnDisk = (domains: LeftOutDomain[], config: CompleteConfig) =>
  domains.filter(({ name, texts }) => {
    const file = path.join(config.outDir, moduleNamesOf(config), 'custom', name + config.outExt);
    return fs.existsSync(file) && texts.includes(fs.readFileSync(file, 'utf8'));
  });

/** Note each of those placeholders: what it names now, and what the next run writes once it is deleted. */
export const warnAboutLeftOutPlaceholdersOnDisk = (domains: LeftOutDomain[], config: CompleteConfig) => {
  const
    warn = config.warningListener === true ? console.log : config.warningListener || (() => void 0),
    names = moduleNamesOf(config);

  for (const { name, domain, union, now, fresh } of domains) {
    const file = path.join(config.outDir, names, 'custom', name + config.outExt);
    warn(`Note: ${domain} is not typed by the values of its CHECK, but its placeholder ${file}, written before as its ` +
      `union, still names ${union} in ${names}/schema, now ${now}. Delete it: the next run writes it holding ${fresh}.`);
  }
};
