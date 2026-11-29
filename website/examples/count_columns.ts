import * as db from 'pgcast/db';
import type pg from 'pg';
declare const pool: pg.Pool;  // at build, cast.data.ts passes a pool that records the query
// ---cut---
const subtitledKnown = await db.count('screenings', db.all, {
  columns: ['subtitled'],
}).run(pool);
