import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FieldDecryptError,
  assertKeyFileMode,
  assertKeyOutsideDirectory,
  keyringFromRecords,
  loadKeyringFile,
  type KeyMaterial,
} from '../../src/envelope-crypto';
import { decryptContent, encryptContent, isEncryptedContent } from '../../src/content-cipher';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function material(
  id: string,
  status: KeyMaterial['status'],
  purpose: KeyMaterial['purpose'] = 'pii',
): KeyMaterial {
  return { id, purpose, status, key: randomBytes(32) };
}

describe('envelope encryption', () => {
  it('round-trips, rotates keys, and rejects tampering or the wrong key', () => {
    const first = material('pii-1', 'current');
    const cipher = keyringFromRecords([first]);
    const encrypted = cipher.encryptText('pii', '+375291112233');
    expect(encrypted.startsWith('sgr1.pii.pii-1.')).toBe(true);
    expect(encrypted).not.toContain('+375291112233');
    expect(cipher.decryptText(encrypted)).toBe('+375291112233');

    const second = material('pii-2', 'current');
    const rotated = keyringFromRecords([{ ...first, status: 'decrypt-only' }, second]);
    expect(rotated.decryptText(encrypted)).toBe('+375291112233');
    const newer = rotated.encryptText('pii', '1990-01-15');
    expect(newer.startsWith('sgr1.pii.pii-2.')).toBe(true);
    expect(rotated.decryptText(newer)).toBe('1990-01-15');
    expect(() => cipher.decrypt(newer)).toThrow(FieldDecryptError);

    const tampered = `${encrypted.slice(0, -2)}aa`;
    expect(() => rotated.decrypt(tampered)).toThrow(FieldDecryptError);
    expect(() => rotated.decrypt('')).toThrow(FieldDecryptError);
  });

  it('keeps purpose keys independent and refuses a group-readable production key file', async () => {
    const pii = material('pii-1', 'current', 'pii');
    const totp = material('totp-1', 'current', 'totp');
    const cipher = keyringFromRecords([pii, totp]);
    const secret = cipher.encrypt('totp', Buffer.from('totp-secret'));
    expect(() => keyringFromRecords([pii]).decrypt(secret)).toThrow(FieldDecryptError);
    expect(cipher.decrypt(secret).toString('utf8')).toBe('totp-secret');
    expect(() => assertKeyFileMode(0o644, true)).toThrow(/group or others/);
    expect(() => assertKeyFileMode(0o600, true)).not.toThrow();

    const root = await mkdtemp(join(tmpdir(), 'sgr-keyring-'));
    directories.push(root);
    const keyFile = join(root, 'keys', 'keyring.json');
    const dataDir = join(root, 'data');
    await writeFile(
      join(root, 'keyring.json'),
      JSON.stringify({
        keys: [
          {
            id: 'pii-1',
            purpose: 'pii',
            status: 'current',
            key: randomBytes(32).toString('base64'),
          },
        ],
      }),
    );
    expect(() => assertKeyOutsideDirectory(join(root, 'keyring.json'), root)).toThrow(
      /must not be stored/,
    );
    expect(() => loadKeyringFile(keyFile)).toThrow();
    expect(dataDir).toContain(root);
  });
});

describe('content encryption', () => {
  it('round-trips file bytes and detects damage without treating plaintext as ciphertext', () => {
    const cipher = keyringFromRecords([material('file-1', 'current', 'attachment')]);
    const plain = Buffer.from('%PDF-1.7 synthetic');
    const encrypted = encryptContent(cipher, plain);
    expect(isEncryptedContent(encrypted)).toBe(true);
    expect(isEncryptedContent(plain)).toBe(false);
    expect(decryptContent(cipher, encrypted).equals(plain)).toBe(true);
    encrypted[encrypted.length - 1] ^= 0xff;
    expect(() => decryptContent(cipher, encrypted)).toThrow(/cannot be read/);
    const other = keyringFromRecords([material('file-2', 'current', 'attachment')]);
    expect(() => decryptContent(other, encryptContent(cipher, plain))).toThrow(/cannot be read/);
  });
});
