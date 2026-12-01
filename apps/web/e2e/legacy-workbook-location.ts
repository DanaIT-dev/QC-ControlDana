import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { KNOWN_LEGACY_REGISTRY_SHA256 } from '@sgr-registry/domain';

export const LEGACY_ACTS_WORKBOOK_ENV = 'LEGACY_ACTS_XLSX';

const PROJECT_RELATIVE_CANDIDATES = [
  'testdata/legacy-acts-registry.xlsx',
  'fixtures/legacy-acts-registry.xlsx',
] as const;

export function resolveLegacyActsWorkbook(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = env[LEGACY_ACTS_WORKBOOK_ENV]?.trim() ?? '';
  if (configured) {
    if (
      !isAbsolute(configured) ||
      configured.includes('\0') ||
      configured.split(/[\\/]/).includes('..') ||
      !existsSync(configured)
    ) {
      throw new Error(
        `${LEGACY_ACTS_WORKBOOK_ENV} must be an existing absolute path to the legacy registry workbook. ` +
          `Expected SHA-256 ${KNOWN_LEGACY_REGISTRY_SHA256}.`,
      );
    }
    return resolve(configured);
  }

  for (const relative of PROJECT_RELATIVE_CANDIDATES) {
    const candidate = resolve(repoRoot, relative);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  const checked = PROJECT_RELATIVE_CANDIDATES.map((relative) => resolve(repoRoot, relative)).join(
    ', ',
  );
  throw new Error(
    `Legacy registry workbook was not found. Set ${LEGACY_ACTS_WORKBOOK_ENV} to the absolute path of the workbook ` +
      `whose SHA-256 is ${KNOWN_LEGACY_REGISTRY_SHA256}, or place that exact file at ${checked}. ` +
      'A different spreadsheet is not accepted. This test is not skipped.',
  );
}

export function assertLegacyActsWorkbookSha256(filePath: string): string {
  const digest = createHash('sha256').update(readFileSync(filePath)).digest('hex');
  if (digest !== KNOWN_LEGACY_REGISTRY_SHA256) {
    throw new Error(
      `Legacy workbook SHA-256 ${digest} does not match the required ${KNOWN_LEGACY_REGISTRY_SHA256}. ` +
        'Refusing to import a different file.',
    );
  }
  return digest;
}
