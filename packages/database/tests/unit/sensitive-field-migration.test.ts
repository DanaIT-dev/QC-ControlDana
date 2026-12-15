import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { keyringFromRecords } from '../../src/envelope-crypto';
import {
  assertSensitiveMigrationTarget,
  migrateSensitiveFields,
  type SensitiveFieldStore,
  type SensitiveSource,
  type StoredSensitive,
} from '../../src/sensitive-field-migration';

function cipher() {
  return keyringFromRecords([
    { id: 'pii-1', purpose: 'pii', status: 'current', key: randomBytes(32) },
  ]);
}

class MemoryStore implements SensitiveFieldStore {
  sources: SensitiveSource[];
  stored = new Map<string, StoredSensitive>();
  failOnUser: string | null = null;
  plaintextCleared = false;

  constructor(sources: SensitiveSource[]) {
    this.sources = sources;
  }

  async readSources(): Promise<SensitiveSource[]> {
    return this.sources.map((source) => ({ ...source }));
  }

  async readStored(userId: string): Promise<StoredSensitive | null> {
    const row = this.stored.get(userId);
    return row ? { ...row } : null;
  }

  async writeIfCurrent(input: {
    userId: string;
    expectedVersion: number;
    sourceVersion: number;
    kekId: string;
    phoneCipher: string | null;
    birthDateCipher: string | null;
  }): Promise<'written' | 'stale'> {
    const source = this.sources.find((item) => item.userId === input.userId);
    if (!source || source.version !== input.expectedVersion) {
      return 'stale';
    }
    if (this.failOnUser === input.userId) {
      throw new Error('interrupted');
    }
    this.stored.set(input.userId, {
      sourceVersion: input.sourceVersion,
      phoneCipher: input.phoneCipher,
      birthDateCipher: input.birthDateCipher,
    });
    return 'written';
  }
}

describe('sensitive field migration', () => {
  it('refuses the working database name', () => {
    expect(() => assertSensitiveMigrationTarget('sgr_registry')).toThrow(/refuses/);
    expect(() => assertSensitiveMigrationTarget('sgr_registry_test')).not.toThrow();
    expect(() => assertSensitiveMigrationTarget('sgr_restore_drill_src')).not.toThrow();
  });

  it('is idempotent, survives interruption, and does not blank plaintext', async () => {
    const keys = cipher();
    const store = new MemoryStore([
      { userId: 'user-1', version: 3, phone: '+375291112233', birthDate: '1990-01-15' },
      { userId: 'user-2', version: 1, phone: '+375441112233', birthDate: null },
      { userId: 'user-3', version: 1, phone: null, birthDate: null },
    ]);
    store.failOnUser = 'user-2';
    await expect(
      migrateSensitiveFields(store, keys, { apply: true, repair: false }),
    ).rejects.toThrow('interrupted');
    expect(store.stored.has('user-1')).toBe(true);
    expect(store.stored.has('user-2')).toBe(false);
    expect(store.plaintextCleared).toBe(false);
    expect(store.sources[0]?.phone).toBe('+375291112233');

    store.failOnUser = null;
    const rerun = await migrateSensitiveFields(store, keys, { apply: true, repair: false });
    expect(rerun.skip).toBe(2);
    expect(rerun.written).toBe(1);
    expect(keys.decryptText(store.stored.get('user-1')!.phoneCipher!)).toBe('+375291112233');
    expect(store.sources[1]?.phone).toBe('+375441112233');

    store.sources[0] = { ...store.sources[0]!, version: 4, phone: '+375291110000' };
    const drift = await migrateSensitiveFields(store, keys, { apply: true, repair: false });
    expect(drift.drift).toBe(1);
    expect(drift.written).toBe(0);
    expect(keys.decryptText(store.stored.get('user-1')!.phoneCipher!)).toBe('+375291112233');

    const repaired = await migrateSensitiveFields(store, keys, { apply: true, repair: true });
    expect(repaired.written).toBe(1);
    expect(keys.decryptText(store.stored.get('user-1')!.phoneCipher!)).toBe('+375291110000');
    expect(store.sources[0]?.phone).toBe('+375291110000');
  });

  it('does not replace an unreadable ciphertext with an empty value', async () => {
    const keys = cipher();
    const other = cipher();
    const store = new MemoryStore([
      { userId: 'user-1', version: 1, phone: '+375291112233', birthDate: null },
    ]);
    const original = other.encryptText('pii', '+375291112233');
    store.stored.set('user-1', {
      sourceVersion: 1,
      phoneCipher: original,
      birthDateCipher: null,
    });
    const report = await migrateSensitiveFields(store, keys, { apply: true, repair: true });
    expect(report.decryptError).toBe(1);
    expect(report.written).toBe(0);
    expect(store.stored.get('user-1')?.phoneCipher).toBe(original);
    expect(store.sources[0]?.phone).toBe('+375291112233');
  });
});
