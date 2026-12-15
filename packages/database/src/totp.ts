import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function totpCode(secret: Buffer, timeMs: number, stepSeconds = 30, digits = 6): string {
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  const counterBytes = Buffer.alloc(8);
  counterBytes.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', secret).update(counterBytes).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    (hmac[offset + 1]! << 16) |
    (hmac[offset + 2]! << 8) |
    hmac[offset + 3]!;
  return (binary % 10 ** digits).toString().padStart(digits, '0');
}

export function totpStep(timeMs: number, stepSeconds = 30): number {
  return Math.floor(timeMs / 1000 / stepSeconds);
}

export function verifyTotp(
  secret: Buffer,
  code: string,
  nowMs: number,
  lastAcceptedStep: number | null,
  window = 1,
): { ok: true; step: number } | { ok: false } {
  if (!/^\d{6}$/.test(code)) {
    return { ok: false };
  }
  const current = totpStep(nowMs);
  for (let offset = -window; offset <= window; offset += 1) {
    const step = current + offset;
    if (step < 0 || (lastAcceptedStep !== null && step <= lastAcceptedStep)) {
      continue;
    }
    const candidate = totpCode(secret, step * 30 * 1000);
    if (
      candidate.length === code.length &&
      timingSafeEqual(Buffer.from(candidate), Buffer.from(code))
    ) {
      return { ok: true, step };
    }
  }
  return { ok: false };
}

export function encodeBase32(value: Buffer): string {
  let bits = 0;
  let buffer = 0;
  let output = '';
  for (const byte of value) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  }
  return output;
}

export function totpAuthUrl(input: { secret: Buffer; account: string; issuer?: string }): string {
  const issuer = input.issuer ?? 'QC.Dana';
  const label = `${issuer}:${input.account}`;
  const params = new URLSearchParams({
    secret: encodeBase32(input.secret),
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`;
}

export function generateTotpSecret(): Buffer {
  return randomBytes(20);
}

export function generateRecoveryCode(): string {
  const bytes = randomBytes(16);
  const raw = Array.from(bytes, (byte) => RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length]).join(
    '',
  );
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export function normalizeRecoveryCode(value: string): string {
  return value.trim().replace(/[-\s]/g, '').toUpperCase();
}

export function hashRecoveryCode(value: string): string {
  return createHash('sha256').update(normalizeRecoveryCode(value)).digest('hex');
}
