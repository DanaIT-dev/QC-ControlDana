export const AUTH_LOGIN_FAILED_MESSAGE = 'Неверный логин или пароль';
export const AUTH_RATE_LIMITED_MESSAGE = 'Слишком много попыток входа. Попробуйте позже.';
export const AUTH_MFA_REQUIRED_MESSAGE = 'Введите код подтверждения';
export const AUTH_MFA_FAILED_MESSAGE = 'Неверный код подтверждения';
export const SESSION_COOKIE_NAME = 'sgr_session';
export const CSRF_HEADER_NAME = 'x-csrf-token';

export const AUTH_AUDIT_ACTIONS = [
  'LOGIN_SUCCEEDED',
  'LOGIN_FAILED',
  'LOGIN_RATE_LIMITED',
  'LOGOUT',
  'LOGOUT_ALL',
  'SESSION_REJECTED_ARCHIVED_USER',
  'SESSION_REJECTED_VERSION_MISMATCH',
  'SESSION_REVOKED',
  'USER_PASSWORD_CHANGED',
  'PASSWORD_HASH_UPGRADED',
  'LOGIN_MFA_FAILED',
  'MFA_ENROLLMENT_STARTED',
  'MFA_ENABLED',
  'MFA_DISABLED',
  'MFA_RECOVERY_CODES_REGENERATED',
] as const;

export type AuthAuditAction = (typeof AUTH_AUDIT_ACTIONS)[number];
