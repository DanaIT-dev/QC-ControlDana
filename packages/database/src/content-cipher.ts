import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { EnvelopeCipher, FieldDecryptError, type CryptoPurpose } from './envelope-crypto';

export const CONTENT_MAGIC = Buffer.from('SGRC1\0');
const PURPOSE: CryptoPurpose = 'attachment';

export class ContentDecryptError extends Error {
  constructor() {
    super('Encrypted file cannot be read with the available keys');
    this.name = 'ContentDecryptError';
  }
}

export function isEncryptedContent(payload: Buffer): boolean {
  return (
    payload.length >= CONTENT_MAGIC.length &&
    payload.subarray(0, CONTENT_MAGIC.length).equals(CONTENT_MAGIC)
  );
}

export function encryptContent(cipher: EnvelopeCipher, plaintext: Buffer): Buffer {
  const token = Buffer.from(cipher.encrypt(PURPOSE, plaintext), 'utf8');
  return Buffer.concat([CONTENT_MAGIC, token]);
}

export function decryptContent(cipher: EnvelopeCipher, payload: Buffer): Buffer {
  if (!isEncryptedContent(payload)) {
    throw new ContentDecryptError();
  }
  try {
    return cipher.decrypt(payload.subarray(CONTENT_MAGIC.length).toString('utf8'));
  } catch (error) {
    if (error instanceof FieldDecryptError) {
      throw new ContentDecryptError();
    }
    throw new ContentDecryptError();
  }
}

export function contentKekId(cipher: EnvelopeCipher): string {
  return cipher.currentId(PURPOSE);
}

export function sha256Buffer(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export async function readStreamLimited(
  body: Readable | AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new Error('Object exceeds the read limit');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
