// Copyright (C) 2026 Alexandre Demartin
// Regenerates zapatos/schema.d.ts from schema.sql with pgcast's own generator, as a user would: loads schema.sql into
// a temporary database on the server of TEST_DATABASE_URL (the environment, else ../src/.env), runs generate(), then
// drops the database. Run by `npm run docs:schema`, after the root `npm run build`.
// With --queries, also regenerate the example rows with the built typegen CLI.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { generate } from 'zapatos/generate';
import { dropOrphanDocsDatabases } from './orphan-databases.mjs';

const envFile = new URL('../src/.env', import.meta.url);
if (!process.env.TEST_DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);
if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set (AGENTS.md § Local environment)');

const
  server = new URL(process.env.TEST_DATABASE_URL),
  name = `pgcast_test_${process.pid}_docs`,  // a concurrent test run leaves pgcast_test_<pid>_* alone while <pid> lives
  url = Object.assign(new URL(server), { pathname: `/${name}` }).toString(),
  admin = new pg.Client({ connectionString: server.toString() });

await admin.connect();
await dropOrphanDocsDatabases(admin);
await admin.query(`CREATE DATABASE "${name}"`);
try {
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
    await client.query(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
  } finally {
    await client.end();
  }
  await generate({
    db: { connectionString: url },
    outDir: fileURLToPath(new URL('.', import.meta.url)),
    constraintNames: true,
    moduleNames: 'zapatos',  // the site installs the zapatos alias
  });
  if (process.argv.includes('--queries')) {
    execFileSync(process.execPath, ['../../tools/typegen/dist/cli.js', '--project', '../tsconfig.json'], {
      cwd: new URL('./typegen/', import.meta.url),
      env: {
        ...process.env,
        PGCAST_DOCS_DATABASE: url,
        // The site installs only the zapatos alias. Resolve its scoped core from typegen's peers.
        NODE_PATH: fileURLToPath(new URL('../tools/typegen/node_modules', import.meta.url)),
      },
      stdio: 'inherit',
    });
  }
} finally {
  // No FORCE: it would terminate a connection of generate()'s pool still closing (pool.end() does not wait for the
  // sockets), and the pool has no 'error' handler. A plain DROP waits up to 5 s for those sessions to go.
  await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
  await admin.end();
}
