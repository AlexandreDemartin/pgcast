import * as db from 'pgcast/db';
import type * as s from 'pgcast/schema';
import type pg from 'pg';
declare const pool: pg.Pool;  // at build, cast.data.ts passes a pool that records the query
// ---cut---
const films = await db.sql<s.films.SQL, s.films.Selectable[]>`SELECT *
  FROM ${'films'}
  ORDER BY ${'tagline'} ${db.raw('DESC NULLS LAST')}`.run(pool);
