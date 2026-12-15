import type { EnvelopeCipher } from './envelope-crypto';
import { FieldDecryptError } from './envelope-crypto';

const REFUSED_DATABASES = new Set(['sgr_registry', 'postgres', 'template0', 'template1']);

export function assertSensitiveMigrationTarget(databaseName: string): void {
  if (REFUSED_DATABASES.has(databaseName) || !/(?:_test|_e2e|restore_drill)/.test(databaseName)) {
    throw new Error('Sensitive field migration refuses this database name');
  }
}

export type SensitiveSource = {
  userId: string;
  version: number;
  phone: string | null;
  birthDate: string | null;
};

export type StoredSensitive = {
  sourceVersion: number;
  phoneCipher: string | null;
  birthDateCipher: string | null;
};

export type SensitivePlanAction =
  'skip' | 'insert' | 'repair' | 'drift' | 'decrypt_error' | 'stale';

export type SensitivePlan = {
  userId: string;
  action: SensitivePlanAction;
  reason: string;
};

export interface SensitiveFieldStore {
  readSources(): Promise<SensitiveSource[]>;
  readStored(userId: string): Promise<StoredSensitive | null>;
  writeIfCurrent(input: {
    userId: string;
    expectedVersion: number;
    sourceVersion: number;
    kekId: string;
    phoneCipher: string | null;
    birthDateCipher: string | null;
  }): Promise<'written' | 'stale'>;
}

export type SensitiveMigrationReport = {
  mode: 'dry-run' | 'apply';
  examined: number;
  skip: number;
  insert: number;
  repair: number;
  drift: number;
  decryptError: number;
  stale: number;
  written: number;
};

export function planSensitiveRow(
  cipher: EnvelopeCipher,
  source: SensitiveSource,
  stored: StoredSensitive | null,
  repair: boolean,
): SensitivePlan {
  if (!source.phone && !source.birthDate) {
    if (stored?.phoneCipher || stored?.birthDateCipher) {
      return {
        userId: source.userId,
        action: 'drift',
        reason: 'plaintext missing while ciphertext exists',
      };
    }
    return { userId: source.userId, action: 'skip', reason: 'no sensitive value' };
  }
  if (!stored) {
    return { userId: source.userId, action: 'insert', reason: 'ciphertext missing' };
  }
  try {
    const phone = stored.phoneCipher ? cipher.decryptText(stored.phoneCipher) : null;
    const birthDate = stored.birthDateCipher ? cipher.decryptText(stored.birthDateCipher) : null;
    if (phone === source.phone && birthDate === source.birthDate) {
      return { userId: source.userId, action: 'skip', reason: 'ciphertext matches' };
    }
    if (repair) {
      return {
        userId: source.userId,
        action: 'repair',
        reason: 'plaintext changed after a readable ciphertext',
      };
    }
    return {
      userId: source.userId,
      action: 'drift',
      reason: 'plaintext differs and repair is off',
    };
  } catch (error) {
    if (error instanceof FieldDecryptError) {
      return {
        userId: source.userId,
        action: 'decrypt_error',
        reason: 'ciphertext is not readable',
      };
    }
    return { userId: source.userId, action: 'decrypt_error', reason: 'ciphertext is not readable' };
  }
}

export async function migrateSensitiveFields(
  store: SensitiveFieldStore,
  cipher: EnvelopeCipher,
  options: { apply: boolean; repair: boolean },
): Promise<SensitiveMigrationReport> {
  const sources = await store.readSources();
  const report: SensitiveMigrationReport = {
    mode: options.apply ? 'apply' : 'dry-run',
    examined: sources.length,
    skip: 0,
    insert: 0,
    repair: 0,
    drift: 0,
    decryptError: 0,
    stale: 0,
    written: 0,
  };
  for (const source of sources) {
    const stored = await store.readStored(source.userId);
    const plan = planSensitiveRow(cipher, source, stored, options.repair);
    if (plan.action === 'skip') {
      report.skip += 1;
      continue;
    }
    if (plan.action === 'drift') {
      report.drift += 1;
      continue;
    }
    if (plan.action === 'decrypt_error') {
      report.decryptError += 1;
      continue;
    }
    if (plan.action === 'insert') {
      report.insert += 1;
    } else {
      report.repair += 1;
    }
    if (!options.apply) {
      continue;
    }
    const phoneCipher = source.phone ? cipher.encryptText('pii', source.phone) : null;
    const birthDateCipher = source.birthDate ? cipher.encryptText('pii', source.birthDate) : null;
    if (source.phone && !phoneCipher) {
      report.decryptError += 1;
      continue;
    }
    const result = await store.writeIfCurrent({
      userId: source.userId,
      expectedVersion: source.version,
      sourceVersion: source.version,
      kekId: cipher.currentId('pii'),
      phoneCipher,
      birthDateCipher,
    });
    if (result === 'stale') {
      report.stale += 1;
      continue;
    }
    report.written += 1;
  }
  return report;
}
