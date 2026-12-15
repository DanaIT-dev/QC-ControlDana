import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

export const CRYPTO_PURPOSES = ['pii', 'attachment', 'totp', 'backup'] as const;
export type CryptoPurpose = (typeof CRYPTO_PURPOSES)[number];

const PURPOSE_SET = new Set<string>(CRYPTO_PURPOSES);
const KEY_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;

export class FieldDecryptError extends Error {
  constructor() {
    super('Encrypted value cannot be read with the available keys');
    this.name = 'FieldDecryptError';
  }
}

export type KeyStatus = 'current' | 'decrypt-only';

export type KeyMaterial = {
  id: string;
  purpose: CryptoPurpose;
  status: KeyStatus;
  key: Buffer;
};

type AesParts = {
  nonce: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
};

export function encryptAesGcm(key: Buffer, plaintext: Buffer): AesParts {
  assertAesKey(key);
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LENGTH });
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce, tag: cipher.getAuthTag(), ciphertext };
}

export function decryptAesGcm(key: Buffer, parts: AesParts): Buffer {
  assertAesKey(key);
  if (parts.nonce.length !== NONCE_LENGTH || parts.tag.length !== TAG_LENGTH) {
    throw new FieldDecryptError();
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, parts.nonce, {
      authTagLength: TAG_LENGTH,
    });
    decipher.setAuthTag(parts.tag);
    return Buffer.concat([decipher.update(parts.ciphertext), decipher.final()]);
  } catch {
    throw new FieldDecryptError();
  }
}

export class EnvelopeCipher {
  constructor(private readonly keys: readonly KeyMaterial[]) {
    const ids = new Set<string>();
    const currentByPurpose = new Map<CryptoPurpose, number>();
    for (const material of keys) {
      if (!KEY_ID_PATTERN.test(material.id) || !PURPOSE_SET.has(material.purpose)) {
        throw new Error('Key id or purpose is not allowed');
      }
      if (ids.has(`${material.purpose}:${material.id}`)) {
        throw new Error('Duplicate key id for a purpose');
      }
      ids.add(`${material.purpose}:${material.id}`);
      assertAesKey(material.key);
      if (material.status === 'current') {
        currentByPurpose.set(material.purpose, (currentByPurpose.get(material.purpose) ?? 0) + 1);
      }
    }
    for (const count of currentByPurpose.values()) {
      if (count !== 1) {
        throw new Error('Each purpose must have exactly one current key');
      }
    }
  }

  currentId(purpose: CryptoPurpose): string {
    return this.current(purpose).id;
  }

  encrypt(purpose: CryptoPurpose, plaintext: Buffer): string {
    const kek = this.current(purpose);
    const dek = randomBytes(32);
    const wrapped = encryptAesGcm(kek.key, dek);
    const data = encryptAesGcm(dek, plaintext);
    return [
      'sgr1',
      purpose,
      kek.id,
      wrapped.nonce.toString('base64url'),
      pack(wrapped).toString('base64url'),
      data.nonce.toString('base64url'),
      pack(data).toString('base64url'),
    ].join('.');
  }

  encryptText(purpose: CryptoPurpose, value: string): string {
    return this.encrypt(purpose, Buffer.from(value, 'utf8'));
  }

  decrypt(payload: string): Buffer {
    const parts = payload.split('.');
    if (parts.length !== 7 || parts[0] !== 'sgr1') {
      throw new FieldDecryptError();
    }
    const purpose = parts[1];
    const keyId = parts[2];
    if (!purpose || !PURPOSE_SET.has(purpose) || !keyId || !KEY_ID_PATTERN.test(keyId)) {
      throw new FieldDecryptError();
    }
    const kek = this.keys.find((item) => item.purpose === purpose && item.id === keyId);
    if (!kek) {
      throw new FieldDecryptError();
    }
    let dek: Buffer;
    try {
      dek = decryptAesGcm(kek.key, unpack(parts[3], parts[4]));
    } catch {
      throw new FieldDecryptError();
    }
    if (dek.length !== 32) {
      throw new FieldDecryptError();
    }
    return decryptAesGcm(dek, unpack(parts[5], parts[6]));
  }

  decryptText(payload: string): string {
    return this.decrypt(payload).toString('utf8');
  }

  private current(purpose: CryptoPurpose): KeyMaterial {
    const current = this.keys.find((item) => item.purpose === purpose && item.status === 'current');
    if (!current) {
      throw new Error(`No current key for ${purpose}`);
    }
    return current;
  }
}

export function keyringFromRecords(records: readonly KeyMaterial[]): EnvelopeCipher {
  return new EnvelopeCipher(records.map((record) => ({ ...record, key: Buffer.from(record.key) })));
}

export function assertKeyFileMode(mode: number, production: boolean): void {
  if (production && (mode & 0o077) !== 0) {
    throw new Error('Key file must not be readable by group or others');
  }
}

export function assertKeyOutsideDirectory(keyFile: string, forbiddenDirectory: string): void {
  const key = resolve(keyFile);
  const forbidden = resolve(forbiddenDirectory);
  if (key === forbidden || key.startsWith(`${forbidden}${sep}`)) {
    throw new Error('Key file must not be stored with the data it protects');
  }
}

type KeyringFile = {
  keys: Array<{ id: string; purpose: CryptoPurpose; status: KeyStatus; key: string }>;
};

export function loadKeyringFile(
  file: string,
  options?: { production?: boolean; forbiddenDirectory?: string },
): EnvelopeCipher {
  if (options?.forbiddenDirectory) {
    assertKeyOutsideDirectory(file, options.forbiddenDirectory);
  }
  const info = statSync(file);
  assertKeyFileMode(info.mode, options?.production === true);
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as KeyringFile;
  if (!parsed || !Array.isArray(parsed.keys) || parsed.keys.length === 0) {
    throw new Error('Keyring file does not contain keys');
  }
  return keyringFromRecords(
    parsed.keys.map((record) => ({
      id: record.id,
      purpose: record.purpose,
      status: record.status,
      key: Buffer.from(record.key, 'base64'),
    })),
  );
}

let keyringOverride: EnvelopeCipher | null | undefined;

export function useKeyringForTests(cipher: EnvelopeCipher | null): void {
  keyringOverride = cipher;
}

export function resetKeyringForTests(): void {
  keyringOverride = undefined;
}

export function loadProcessKeyring(): EnvelopeCipher | null {
  if (keyringOverride !== undefined) {
    return keyringOverride;
  }
  const file = process.env.SGR_KEYRING_FILE;
  if (!file) {
    return null;
  }
  return loadKeyringFile(file, {
    production: process.env.NODE_ENV === 'production',
  });
}

function pack(parts: AesParts): Buffer {
  return Buffer.concat([parts.ciphertext, parts.tag]);
}

function unpack(noncePart: string | undefined, packedPart: string | undefined): AesParts {
  if (!noncePart || !packedPart) {
    throw new FieldDecryptError();
  }
  const nonce = Buffer.from(noncePart, 'base64url');
  const packed = Buffer.from(packedPart, 'base64url');
  if (packed.length < TAG_LENGTH) {
    throw new FieldDecryptError();
  }
  return {
    nonce,
    ciphertext: packed.subarray(0, packed.length - TAG_LENGTH),
    tag: packed.subarray(packed.length - TAG_LENGTH),
  };
}

function assertAesKey(key: Buffer): void {
  if (key.length !== 32) {
    throw new Error('AES-256-GCM key must be 32 bytes');
  }
}

export function tokensDiffer(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) {
    return true;
  }
  return !timingSafeEqual(leftBuffer, rightBuffer);
}
