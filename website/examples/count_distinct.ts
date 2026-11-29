import * as db from 'pgcast/db';
import type * as s from 'pgcast/schema';
import type pg from 'pg';
declare const pool: pg.Pool;  // at build, cast.data.ts passes a pool that records the query
// ---cut---
const distinctCinemas = await db.sql<s.screenings.SQL, { cinemas: number }[]>`SELECT count(DISTINCT ${'cinema_id'})::int AS cinemas
  FROM ${'screenings'}`.run(pool);
