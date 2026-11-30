# Changelog

All notable changes to `@pgcast/typegen` are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [SemVer](https://semver.org/). pgcast's own changes are in [its changelog](https://github.com/AlexandreDemartin/pgcast/blob/master/CHANGELOG.md).

## [Unreleased]

## [0.2.2] - 2026-11-30

### Changed

- The README says that a package manager that installs no peers (npm `--legacy-peer-deps`, Yarn 1) leaves out the `@pgcast/pgcast` peer beside the `pgcast` alias, and to install it at the alias's version. [#1027](https://github.com/AlexandreDemartin/pgcast/issues/1027)
- The README, the Typed SQL page and its examples import `Row` from `'./pgcast/queries.js'`, which resolves under `moduleResolution` `node`, `node16`, `nodenext` and `bundler`, as an ES module project refuses the extensionless import (TS2835). [#1041](https://github.com/AlexandreDemartin/pgcast/issues/1041)
- The README's Development section says that CI also runs the suite on the peer floor `@pgcast/pgcast` 7.1.0 beside the lockfile's 8.x, and that one `npm install --no-save @pgcast/pgcast@7.1.0 pg@8.6.0` installs both peer floors locally. [#1029](https://github.com/AlexandreDemartin/pgcast/issues/1029)

### Fixed

- An import of the generated `queries.ts` that does not resolve, such as `'./pgcast/queries'` in an ES module project with `node16` or `nodenext`, relative or through `paths` or `rootDirs`, stops the tool with exit 1 and one line naming the source file, the specifier and TypeScript's message when it gives one, and leaves the file as it was; in `--check` too, and in a `--watch` round, which keeps watching. A side-effect import, which binds no name, is left alone as before. The tool used to find none of that file's queries, rewrite `queries.ts` without them and exit 0, after which `--check` said it was up to date. [#1041](https://github.com/AlexandreDemartin/pgcast/issues/1041)

## [0.2.1] - 2026-11-29

### Changed

- The README says `--help` prints the usage, and that `--check` with `--watch` prints it and exits 1.
- The README's Development section says how to test a change to the root package, and how to replay CI's TypeScript 4.1.6 and 6.0.3 runs locally.
- The README says that on TypeScript 7, `--legacy-peer-deps`, which `ERESOLVE` suggests, stops the tool on the `@pgcast/pgcast` peer it skipped, and that the `npm install @pgcast/pgcast` it then suggests fails with `ERESOLVE` again.
- The `@pgcast/pgcast` peer range is `>=7.1.0 <9`, so that the tool installs beside pgcast 8.0.
- The README says that, with pgcast 8, the tool writes `<outDir>/pgcast/queries.ts` and imports `pgcast/db` by default, as it takes the installed generator's `moduleNames`; switching from Zapatos, `"moduleNames": "zapatos"` keeps `zapatos/queries.ts`. It says that the tool does not check that `<moduleNames>/db` resolves, as the generator does. A test runs the installed tool without the key. [#1020](https://github.com/AlexandreDemartin/pgcast/issues/1020)

### Fixed

- With `"moduleNames": null` in the config, the tool takes the installed generator's default, as the generator does: `pgcast/queries.ts` with pgcast 8, where it wrote `zapatos/queries.ts`.

## [0.2.0] - 2026-11-22

### Added

- `pgcast-typegen --watch` regenerates the row types each time a source file changes, describing only the queries whose text changed. Like a plain run, it exits 1 when the `--project` tsconfig cannot be read or parsed at start. [#829](https://github.com/AlexandreDemartin/pgcast/issues/829)

### Changed

- The `pg` peer range is `>=8.6.0 <9`: the tool's value decoding hard-codes the parser table of `pg-types` 2.x, which pg 9 may change.

### Fixed

- A project whose tsconfig resolves a `typescript` without the JavaScript API (TypeScript 7) gets `typescript <version> from <tsconfig> has no JavaScript API; point --project at a tsconfig that resolves typescript 4.1 to 6`, not a stack of `useCaseSensitiveFileNames`.
- A `queries.ts` that the project imports and that holds conflict markers or a syntax error is regenerated, as `--check` advises, instead of stopping the run.
- A missing peer (`@pgcast/pgcast` or `pg`, when the package manager skipped peers) is named in one line, with exit 1, instead of a stack.

## [0.1.0] - 2026-11-21

### Added

- The private statement describer reads field origins and parameter types from Postgres without executing the statement. [#801](https://github.com/AlexandreDemartin/pgcast/issues/801)
- The private writer generates nullable query result fields from pg's default text parsers, including recursive arrays with nullable elements. [#802](https://github.com/AlexandreDemartin/pgcast/issues/802)
- The private scanner finds static named SQL templates and reports ambiguous bindings and conflicting query texts. [#803](https://github.com/AlexandreDemartin/pgcast/issues/803)
- `pgcast-typegen [--project <tsconfig>]` writes row types for named static SQL queries beside the generated schema. [#804](https://github.com/AlexandreDemartin/pgcast/issues/804)
- Named result fields omit `| null` when the SQL and column origin prove it. Included enum columns use their verified labels. [#805](https://github.com/AlexandreDemartin/pgcast/issues/805)
- Named queries accept literal identifiers, literal parameter casts and `param(value, false)`. [#806](https://github.com/AlexandreDemartin/pgcast/issues/806)
- Named queries accept up to four `param(value)` or `param(value, true)` slots when their successful plain and JSON forms agree on the row. [#807](https://github.com/AlexandreDemartin/pgcast/issues/807)
- `pgcast-typegen --check` checks committed query names and SQL offline, and row types against a configured database. [#819](https://github.com/AlexandreDemartin/pgcast/issues/819)
- Generated row modules export `NotNull<R, K>` to remove `null` from selected columns. [#820](https://github.com/AlexandreDemartin/pgcast/issues/820)
