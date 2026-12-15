import { describe, expect, it } from 'vitest';
import {
  generateRecoveryCode,
  hashRecoveryCode,
  normalizeRecoveryCode,
  totpCode,
  verifyTotp,
} from '../../src/totp';

describe('TOTP', () => {
  it('matches the RFC 6238 SHA-1 vector and rejects a reused step', () => {
    const secret = Buffer.from('12345678901234567890', 'utf8');
    expect(totpCode(secret, 59_000)).toBe('287082');
    expect(verifyTotp(secret, '287082', 59_000, null)).toEqual({ ok: true, step: 1 });
    expect(verifyTotp(secret, '287082', 59_000, 1).ok).toBe(false);
    expect(verifyTotp(secret, '000000', 59_000, null).ok).toBe(false);
  });

  it('hashes recovery codes without keeping the displayed value', () => {
    const code = generateRecoveryCode();
    expect(code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    const hash = hashRecoveryCode(code);
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain(code.replace(/-/g, ''));
    expect(hashRecoveryCode(` ${code.toLowerCase()} `)).toBe(hash);
    expect(normalizeRecoveryCode(code)).toHaveLength(16);
  });
});
