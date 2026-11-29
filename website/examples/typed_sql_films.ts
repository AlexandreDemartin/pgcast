// @filename: examples/typed_sql_films.ts
import * as db from 'pgcast/db';
import type * as s from 'pgcast/schema';
import type pg from 'pg';
declare const pool: pg.Pool;
// ---cut---
import type { Row } from '../pgcast/queries.js';

function filmsByStudio(studioId: number) {
  return db.sql<s.films.SQL, Row<'films-by-studio'>[]>`SELECT title, tagline
    FROM films WHERE studio_id = ${db.param(studioId, false)}`;
}

const films = await filmsByStudio(1000).run(pool);
