import { createHash } from 'node:crypto';

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

export class RedisUnavailableError extends Error {
  constructor() {
    super('Session store unavailable');
    this.name = 'RedisUnavailableError';
  }
}

export function sessionKey(prefix: string, sessionHash: string): string {
  return `${prefix}:sess:${sessionHash}`;
}

export function userSessionsKey(prefix: string, userId: string): string {
  return `${prefix}:user-sess:${userId}`;
}

function digestIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function loginFailuresEmailKey(prefix: string, email: string): string {
  return `${prefix}:login-fail:email:${digestIdentifier(email.trim().toLowerCase())}`;
}

export function loginFailuresIpKey(prefix: string, ip: string): string {
  return `${prefix}:login-fail:ip:${digestIdentifier(ip)}`;
}
