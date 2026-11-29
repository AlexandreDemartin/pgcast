// Copyright (C) 2026 Alexandre Demartin
// The site installs pgcast as `pgcast`, 8.0's default. A page that shows the `zapatos` alias (Switch from Zapatos,
// a released changelog entry) imports `zapatos/*`: these give it the same checked library and film schema, whose
// generated schema.d.ts declares `zapatos/schema` itself.
declare module 'zapatos/db' { export * from 'pgcast/db'; }
declare module 'zapatos/custom' { export * from 'pgcast/custom'; }
declare module 'zapatos/generate' { export * from 'pgcast/generate'; }
