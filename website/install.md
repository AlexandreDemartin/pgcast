# Install

From 6.7.0, you install pgcast under its own name and import `pgcast/db`. A project switching from Zapatos [installs 6.x under the `zapatos` alias](/switching#swap-the-package), and keeps its imports.
{.lede}

## Requirements

- Postgres. The test suite runs against 14, 16, 18 and 19.
- Node and `pg` (node-postgres) to run queries and the generator in JavaScript.
- From 7.0.0. The type peers `typescript` and `@types/pg` are optional. Add them to your `devDependencies` to check types. Use TypeScript 5.7 or later to check the declarations of `@types/node` and `pg-protocol`, which `@types/pg` brings in, and the return type of [`toBuffer()`](/value-types#toBuffer), `Buffer<ArrayBuffer>`.

::: code-group

```sh [npm]
npm install --save-dev typescript @types/pg
```

```sh [pnpm]
pnpm add -D typescript @types/pg
```

```sh [yarn]
yarn add -D typescript @types/pg
```

```sh [bun]
bun add -d typescript @types/pg
```

:::

### On an older TypeScript

pgcast's own types go back to TypeScript 4.1, the first with template literal types. Below 5.7, tell TypeScript not to check the types in `node_modules` (`toBuffer()` then returns `any`):

::: code-group

```json [tsconfig.json]
{
  "compilerOptions": {
    "skipLibCheck": true
  }
}
```

:::

- From 5.0, that's all.
- Below 5.0, TypeScript can't read today's `@types/node`. Install the one made for your version, by its tag, and pin it: here for 4.1, `ts4.9` for 4.9.

```sh
npm install --save-dev --save-exact @types/node@ts4.1
```

The error codes these pages quote are TypeScript 5.9's; an older one may give another.

::: warning Stale schema
`skipLibCheck` skips your generated `schema.d.ts` too. After an upgrade of pgcast, a schema you haven't regenerated no longer fails on `schemaVersionCanary` ([When the schema changes](/first-query#when-the-schema-changes)): run `npx pgcast` each time, and [`npx pgcast --check`](/generator#check) in CI, which fails while a generated file is stale.
:::

## Add the package

### Under its own name

::: code-group

```sh [npm]
npm install pgcast@npm:@pgcast/pgcast pg
```

```sh [pnpm]
pnpm add pgcast@npm:@pgcast/pgcast pg
```

```sh [yarn]
yarn add pgcast@npm:@pgcast/pgcast@^8 pg
```

```sh [bun]
bun add pgcast@npm:@pgcast/pgcast@^8 pg
```

:::

From 8.0.0, the generator writes `pgcast/*` by default ([`moduleNames`](/generator#generate.moduleNames)): import `pgcast/db` and `pgcast/schema`. Through 7.x, set `"moduleNames": "pgcast"` in `pgcastconfig.json`, the generator's config file ([The CLI](/generator#cli)).

The `^8` range selects pgcast 8.x. Yarn 2 and later require a range in an alias. Yarn 1 and Bun before 1.4 only save a range if you specify one.

Under Plug'n'Play, Yarn 4's default, there is no `node_modules`: `npx pgcast` fails, and `tsc` can't resolve `pgcast/db` or `pg` (TS2307). Set `nodeLinker: node-modules` in `.yarnrc.yml` before `yarn add`, and these pages' commands work as written. `yarn pgcast` runs the generator under either.

### Under the `zapatos` alias

Starting from Zapatos 6.6.1? Use the [commands pinned to 6.x](/switching#swap-the-package) to see its migration warnings. Already on pgcast 6.x? Follow the [7.0 migration guide](/switching#from-7-0); on 7.x, the [8.0 migration](/switching#from-8-0). From 8.0.0, keep your `zapatos/*` imports with `"moduleNames": "zapatos"` in the generator's config ([`moduleNames`](/switching#from-8-0-moduleNames)).

::: tip Why the alias
Your imports and the generated schema name the package by its folder in `node_modules`: `pgcast/db` or `zapatos/db`. Installed as plain `@pgcast/pgcast`, it lands in `node_modules/@pgcast/pgcast`, where neither resolves. The alias names the folder, and `moduleNames` must match it: `"pgcast"` or `"zapatos"` ([decision 002](https://github.com/AlexandreDemartin/pgcast/blob/master/docs/decisions/002-module-names.md)).
:::

That's pgcast in your project. Next, [First query](/first-query) generates the types of a database, then runs a select and an insert with them.

Working with an assistant? It can read these docs from [llms.txt](/llms.txt), an index of the pages, or [llms-full.txt](/llms-full.txt), all of them in one file.
