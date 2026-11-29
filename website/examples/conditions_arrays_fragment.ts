import * as db from 'pgcast/db';
import type pg from 'pg';
declare const pool: pg.Pool;  // at build, cast.data.ts passes a pool that records the query
// ---cut---
const dramas = await db.select('films', {
  genres: db.sql`${db.self} @> ${db.param(['drama'], 'text[]')}`,
}).run(pool);
