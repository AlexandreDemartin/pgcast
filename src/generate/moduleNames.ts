/*
pgcast (fork of Zapatos): https://github.com/AlexandreDemartin/pgcast
Copyright (C) 2026 Alexandre Demartin
Released under the MIT licence: see LICENCE file
*/

import * as fs from 'fs';
import { createRequire } from 'module';
import * as path from 'path';
import type { CompleteConfig, Config } from './config';
import { removedOptionRefused } from './removedOptions';

// kept out of zapatos/generate's exports, like enumOrder.ts

type ModuleNames = NonNullable<CompleteConfig['moduleNames']>;

/** The `moduleNames` of a config, `'pgcast'` when absent. Any other value throws. */
export const moduleNamesOf = (config: CompleteConfig): ModuleNames => {
  const names = config.moduleNames ?? 'pgcast';
  if (names !== 'zapatos' && names !== 'pgcast') {
    throw new Error(`moduleNames must be 'pgcast' (the default) or 'zapatos', not '${names}'`);
  }
  return names;
};

/**
 * Whether `<names>/db` resolves from the folder of `names` in `outDir`, where the schema imports it: a
 * `node_modules/<names>` in that folder or one above it. Node's own lookup also reads `NODE_PATH`, which pnpm's bin
 * shims set to the workspace's hoisted packages, and the global folders, none of which TypeScript reads. Under Yarn
 * PnP, which has no `node_modules`, Node's lookup asks PnP.
 */
const dbResolves = (outDir: string, names: ModuleNames) => {
  const from = path.resolve(outDir, names);
  if (process.versions.pnp) {
    try {
      createRequire(path.join(from, 'schema.d.ts')).resolve(names + '/db');
      return true;
    } catch {
      return false;
    }
  }
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'node_modules', names, 'package.json'))) return true;
    if (dir === path.dirname(dir)) return false;
  }
};

/**
 * Before any query, look up `<moduleNames>/db` from the folder the schema goes to, as TypeScript resolves its import.
 * Throw when `moduleNames` is not set and only `zapatos/db` resolves, as on 7.x's `zapatos` alias, naming the line to
 * add; otherwise, a failed lookup is a note through `warningListener`: a tsconfig `paths` entry is out of its sight.
 */
export const checkModuleNamesResolve = (suppliedConfig: Config | null | undefined, config: CompleteConfig) => {
  const
    names = moduleNamesOf(config),
    other = names === 'zapatos' ? 'pgcast' : 'zapatos',
    folderPath = path.join(config.outDir, names);

  if (dbResolves(config.outDir, names)) return;

  const otherResolves = dbResolves(config.outDir, other);
  if (({ ...suppliedConfig }).moduleNames == null && otherResolves) {  // own keys, as finaliseConfig() reads them
    const error = new Error(`${names}/db does not resolve from ${folderPath}, but ${other}/db does: 8.0 writes ${names}/* ` +
      `when moduleNames is not set. Add "moduleNames": "${other}" to the generator's config (pgcastconfig.json, zapatosconfig.json, ` +
      `the CLI's argument, or the object given to generate() or check()), or install the package as ${names}@npm:@pgcast/pgcast: ` +
      `https://pgcast.dev/switching#from-8-0-moduleNames`);
    throw Object.defineProperty(error, removedOptionRefused, { value: true });  // the CLI prints its message alone
  }

  const warn = config.warningListener === true ? console.log : config.warningListener || (() => void 0);
  warn(`Note: ${names}/db does not resolve from ${folderPath}, ` + (otherResolves ?
    `but ${other}/db does, so the schema's import of ${names}/db can fail to compile (TS2307). Set "moduleNames": ` +
    `"${other}" in the generator's config (pgcastconfig.json, zapatosconfig.json, the CLI's argument, or the object ` +
    `given to generate() or check()), or install the package as ` +
    `${names}@npm:@pgcast/pgcast: https://pgcast.dev/generator#generate.moduleNames` :
    `nor does ${other}/db, so the schema's import of ${names}/db can fail to compile (TS2307). Install the package as ` +
    `${names}@npm:@pgcast/pgcast, not as plain @pgcast/pgcast; a tsconfig "paths" entry for ${names}/db also works, ` +
    `which this note cannot see.`));
};

/**
 * Warn when `outDir` also holds the schema of the other `moduleNames`. In `'pgcast'` mode, a stale `zapatos/`
 * also declares `'zapatos/schema'`, which TypeScript merges with this one's (for src/db's declarations); in
 * `'zapatos'` mode, a stale `pgcast/` imports `'pgcast/db'`, which the `zapatos` alias does not resolve.
 */
export const warnAboutOtherModuleNames = (config: CompleteConfig) => {
  const
    names = moduleNamesOf(config),
    other = names === 'zapatos' ? 'pgcast' : 'zapatos',
    folderPath = path.join(config.outDir, names),
    otherFolderPath = path.join(config.outDir, other),
    otherSchemaPath = path.join(otherFolderPath, 'schema' + config.outExt);

  if (!fs.existsSync(otherSchemaPath)) return;

  const
    warn = config.warningListener === true ? console.log : config.warningListener || (() => void 0),
    effect = names === 'pgcast' ?
      `It declares 'zapatos/schema', as ${path.join(folderPath, 'schema' + config.outExt)} does, ` +
      `and TypeScript merges the two: types can loosen, silently under skipLibCheck.` :
      `Its import of 'pgcast/db' fails to compile without skipLibCheck.`;

  warn(`Note: ${otherSchemaPath} is here too, generated with moduleNames: '${other}'. ${effect} ` +
    `Delete the folder ${otherFolderPath}, once any placeholder you edited there is moved to ${path.join(folderPath, 'custom')}, ` +
    `its declare module renamed '${names}/custom'.`);
};

/**
 * Warn about each placeholder in `<moduleNames>/custom/` that declares the other name's `custom` module, as one moved
 * from the other folder unchanged does: the schema reads none of its types, which fail to compile (TS2694), or, in a
 * `.d.ts` under `skipLibCheck`, are `any`. A file that also declares its own name's is left alone: it may keep the
 * other on purpose, or in a comment. The generator never rewrites a placeholder on disk.
 */
export const warnAboutPlaceholdersOfOtherModuleNames = (config: CompleteConfig) => {
  const
    names = moduleNamesOf(config),
    other = names === 'zapatos' ? 'pgcast' : 'zapatos',
    customFolderPath = path.join(config.outDir, names, 'custom'),
    declaration = (of: ModuleNames) => new RegExp(`^[ \\t]*declare\\s+module\\s+(['"])${of}/custom\\1`, 'm'),
    ownDeclaration = declaration(names),
    otherDeclaration = declaration(other);

  if (!fs.existsSync(customFolderPath)) return;

  const warn = config.warningListener === true ? console.log : config.warningListener || (() => void 0);
  const fileNames = fs.readdirSync(customFolderPath, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts'))  // .ts and .d.ts
    .map(entry => entry.name).sort();

  for (const fileName of fileNames) {
    const
      filePath = path.join(customFolderPath, fileName),
      text = fs.readFileSync(filePath, 'utf8'),
      match = otherDeclaration.exec(text);
    if (!match || ownDeclaration.test(text)) continue;
    const line = text.slice(0, match.index).split('\n').length;
    warn(`Note: ${filePath} declares '${other}/custom' on line ${line}, but the schema reads '${names}/custom': ` +
      `the columns it types fail to compile (TS2694), and, in a .d.ts under skipLibCheck, are any. ` +
      `Rename it on that line: declare module '${names}/custom'.`);
  }
};
