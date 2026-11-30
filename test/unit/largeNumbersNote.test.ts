// Copyright (C) 2026 Alexandre Demartin
//
// The note a bigint or numeric column gives (src/generate/pgTypes.ts): its whole text, pointing at pgcast's docs
// (#1051), once per process, and none under customJSONParsingForLargeNumbers. Each test imports the module afresh,
// as a new process would. No database: integration/codegen generates from the fixture.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { finaliseConfig } from '../../src/generate/config';

const note = 'Note: this database has bigint/int8 and/or numeric/decimal columns, for which JSON.parse may lose ' +
  'precision. Please read the docs: https://pgcast.dev/generator#generate.customJSONParsingForLargeNumbers';

const freshTsTypeForPgType = async () => (await import('../../src/generate/pgTypes')).tsTypeForPgType;

beforeEach(() => { vi.resetModules(); });

describe('the bigint and numeric note', () => {
  it.each(['int8', 'numeric', '_int8', '_numeric'])('is given once for %s, naming pgcast\'s docs', async pgType => {
    const
      warnings: string[] = [],
      config = finaliseConfig({ warningListener: s => warnings.push(s) }),
      tsTypeForPgType = await freshTsTypeForPgType();
    tsTypeForPgType(pgType, {}, 'Selectable', config);
    tsTypeForPgType(pgType, {}, 'JSONSelectable', config);
    tsTypeForPgType('int8', {}, 'Insertable', config);
    expect(warnings).toEqual([note]);
  });

  it('is not given under customJSONParsingForLargeNumbers', async () => {
    const
      warnings: string[] = [],
      config = finaliseConfig({ warningListener: s => warnings.push(s), customJSONParsingForLargeNumbers: true }),
      tsTypeForPgType = await freshTsTypeForPgType();
    tsTypeForPgType('int8', {}, 'JSONSelectable', config);
    tsTypeForPgType('numeric', {}, 'JSONSelectable', config);
    expect(warnings).toEqual([]);
  });
});
