import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it } from 'vitest';
import { KNOWN_LEGACY_REGISTRY_SHA256 } from '@sgr-registry/domain';
import { readLegacyActsWorkbook } from '../../src/acts-xlsx';
import {
  SYNTHETIC_AMBIGUOUS_ENGINEER,
  SYNTHETIC_IMPORT_EXPECTED,
  SYNTHETIC_ISSUED_ON,
  SYNTHETIC_MULTI_URL,
  SYNTHETIC_UNMATCHED_ENGINEER,
  SYNTHETIC_VOLUME_ACTS,
  syntheticAmbiguousRows,
  syntheticMainRows,
  writeSyntheticLegacyActsWorkbooks,
} from '../../src/synthetic-legacy-acts';
import { isAcceptedDatabaseServerAddress } from '../../src/database-url';
import { assertIsolatedDatabaseUrl } from '../../src/test-database';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('synthetic legacy workbook', () => {
  it('keeps the historical source digest and does not pretend to be that registry', () => {
    expect(KNOWN_LEGACY_REGISTRY_SHA256).toBe(
      '4e85fa1607c275caa1211c7b6062c75e78eaaafd7858f1586ee6842b9f935b47',
    );
    expect(SYNTHETIC_VOLUME_ACTS).not.toBe(169);
    expect(SYNTHETIC_IMPORT_EXPECTED.acts).toBe(123);
    expect(SYNTHETIC_IMPORT_EXPECTED.defects).toBe(124);
    expect(SYNTHETIC_IMPORT_EXPECTED.engineerLinks).toBe(123);
    expect(SYNTHETIC_IMPORT_EXPECTED.unresolvedEngineerReferences).toBe(1);
    expect(syntheticMainRows()).toHaveLength(124);
    expect(syntheticAmbiguousRows()).toHaveLength(1);
  });

  it('writes a real workbook whose parsed shape matches the handwritten totals', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sgr-synthetic-acts-'));
    directories.push(directory);
    const files = await writeSyntheticLegacyActsWorkbooks(directory);
    const workbook = await readLegacyActsWorkbook(files.main);
    const defectCount = workbook.parse.groupedActs.reduce(
      (sum, act) => sum + act.defects.length,
      0,
    );
    expect(workbook.parse.invalidRows).toEqual([]);
    expect(workbook.parse.groupingConflicts).toEqual([]);
    expect(workbook.parse.groupedActs).toHaveLength(123);
    expect(defectCount).toBe(124);
    const multi = workbook.parse.groupedActs.find((act) => act.documentUrl === SYNTHETIC_MULTI_URL);
    expect(multi?.defects).toHaveLength(2);
    expect(multi?.issuedOn).toBe(SYNTHETIC_ISSUED_ON);
    expect(
      multi?.defects.some((defect) => defect.engineerNames.includes(SYNTHETIC_UNMATCHED_ENGINEER)),
    ).toBe(false);
    const unmatched = workbook.parse.groupedActs.find((act) =>
      act.defects.some((defect) => defect.engineerNames.includes(SYNTHETIC_UNMATCHED_ENGINEER)),
    );
    expect(unmatched?.defects).toHaveLength(1);

    const excel = new ExcelJS.Workbook();
    await excel.xlsx.readFile(files.main);
    const sheet = excel.getWorksheet('Реестр актов');
    const first = sheet?.getRow(4);
    expect(first?.getCell(13).value ?? null).toBeNull();
    expect(first?.getCell(16).value ?? null).toBeNull();
    expect(first?.getCell(18).value ?? null).toBeNull();
    expect(first?.getCell(20).value ?? null).toBeNull();

    const ambiguous = await readLegacyActsWorkbook(files.ambiguous);
    expect(ambiguous.parse.groupedActs).toHaveLength(1);
    expect(ambiguous.parse.groupedActs[0]?.defects[0]?.engineerNames).toEqual([
      SYNTHETIC_AMBIGUOUS_ENGINEER,
    ]);
  });
});

describe('isolated database target', () => {
  it('rejects a remote host even when the database name looks like a test', () => {
    expect(() =>
      assertIsolatedDatabaseUrl(
        'postgresql://user:password@db.internal:5432/sgr_registry_test',
        'integration',
      ),
    ).toThrow(/remote database server/);
  });

  it('rejects development and production names on localhost', () => {
    expect(() =>
      assertIsolatedDatabaseUrl(
        'postgresql://user:password@127.0.0.1:5432/sgr_registry',
        'integration',
      ),
    ).toThrow(/Development and production/);
    expect(() =>
      assertIsolatedDatabaseUrl(
        'postgresql://user:password@127.0.0.1:5432/sgr_production_test',
        'integration',
      ),
    ).toThrow(/Development and production/);
  });

  it('accepts the local Docker bridge address and rejects a public server', () => {
    expect(isAcceptedDatabaseServerAddress('172.18.0.6')).toBe(true);
    expect(isAcceptedDatabaseServerAddress('local')).toBe(true);
    expect(isAcceptedDatabaseServerAddress('8.8.8.8')).toBe(false);
  });

  it('accepts only the dedicated integration and e2e names', () => {
    expect(
      assertIsolatedDatabaseUrl(
        'postgresql://user:password@127.0.0.1:5432/sgr_registry_test',
        'integration',
      ).pathname,
    ).toBe('/sgr_registry_test');
    expect(() =>
      assertIsolatedDatabaseUrl(
        'postgresql://user:password@127.0.0.1:5432/sgr_registry_test',
        'e2e',
      ),
    ).toThrow(/sgr_registry_e2e/);
    expect(
      assertIsolatedDatabaseUrl('postgresql://user:password@127.0.0.1:5432/sgr_registry_e2e', 'e2e')
        .pathname,
    ).toBe('/sgr_registry_e2e');
  });
});
