// Copyright (C) 2026 Alexandre Demartin
//
// The banner on a tree of Zapatos's source mode (src/generate/legacy.ts). Zapatos 2.0.1, the last release with that
// mode, wrote schema.ts, src/ and, into custom/, index.ts and one Pg<Name>.ts placeholder per custom type: a file of
// the user's own in custom/, such as a test, is none of those.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { finaliseConfig } from '../../src/generate/config';
import { srcWarning } from '../../src/generate/legacy';

describe('srcWarning()', () => {
  let outDir: string;
  beforeEach(() => { outDir = mkdtempSync(join(tmpdir(), 'pgcast-legacy-')); });
  afterEach(() => rmSync(outDir, { recursive: true, force: true }));

  /** The banner's custom/ step, or none, over `files` written into zapatos/custom. */
  const bannerOver = (files: string[]) => {
    const warnings: string[] = [];
    for (const file of files) {
      mkdirSync(join(outDir, 'zapatos/custom', file, '..'), { recursive: true });
      writeFileSync(join(outDir, 'zapatos/custom', file), 'export {};\n');
    }
    srcWarning(finaliseConfig({ outDir, warningListener: s => warnings.push(s) }));
    return warnings.map(w => w.includes('NO LONGER COPIES ITS SOURCE') && w.includes(`'zapatos/custom'`));
  };

  it('names custom/ for the files the source mode wrote there', () => {
    expect(bannerOver(['index.ts'])).toEqual([true]);
    rmSync(outDir, { recursive: true });
    expect(bannerOver(['PgRating.ts', 'PgRating.d.ts'])).toEqual([true]);
  });

  it('is not given for a file of the user\'s own in custom/', () => {
    expect(bannerOver(['PgRating.d.ts', 'index.d.ts', 'films.test.ts', 'PgRating.spec.ts', 'helpers.ts',
      'Pg-rating.ts', 'nested/PgRating.ts', 'nested/index.ts', 'notes.md'])).toEqual([]);
  });
});
