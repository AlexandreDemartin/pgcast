import * as db from 'pgcast/db';
import type pg from 'pg';
declare const pool: pg.Pool;  // at build, cast.data.ts passes a pool that records the query
// ---cut---
const films = await db.select('films', {
  release_year: db.conditions.betweenSymmetric(2010, 1990),
}).run(pool);
