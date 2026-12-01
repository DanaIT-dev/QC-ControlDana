import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { config as loadDotenv } from 'dotenv';
import { applyTestDatabaseEnv } from '../../../packages/database/src/test-env';
import {
  assertConnectedIsolatedDatabase,
  assertSafeTestDatabaseUrl,
} from '../../../packages/database/src/test-database';
import {
  assertSafeTestBucket,
  assertSafeTestEndpoint,
} from '../../../packages/database/src/test-bucket';
import { isLoopbackHost } from '../../../packages/database/src/database-url';

const repoRoot = resolve(import.meta.dirname, '../../..');
const envFile = existsSync(resolve(repoRoot, '.env'))
  ? resolve(repoRoot, '.env')
  : resolve(repoRoot, '.env.example');
loadDotenv({ path: envFile, override: true });

const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error(
    'Integration tests were not started: set TEST_DATABASE_URL to a dedicated database whose name ends with _test.',
  );
  process.exit(1);
}

try {
  assertSafeTestDatabaseUrl(databaseUrl);
} catch (error) {
  const message = error instanceof Error ? error.message : 'Unsafe test database URL';
  console.error(message);
  process.exit(1);
}

try {
  applyTestDatabaseEnv(databaseUrl);
} catch (error) {
  const message = error instanceof Error ? error.message : 'Cannot remap test database URLs';
  console.error(message);
  process.exit(1);
}
process.env.NODE_ENV = 'test';
process.env.REDIS_KEY_PREFIX = 'sgr-test';
process.env.AUTH_LOGIN_MAX_FAILURES = process.env.AUTH_LOGIN_MAX_FAILURES ?? '5';
process.env.AUTH_LOGIN_WINDOW_SECONDS = process.env.AUTH_LOGIN_WINDOW_SECONDS ?? '30';

async function main(): Promise<void> {
  try {
    assertSafeTestBucket(process.env.S3_TEST_BUCKET ?? 'sgr-attachments-test');
    assertSafeTestEndpoint(process.env.S3_ENDPOINT ?? '');
    const smtpHost = process.env.SMTP_HOST ?? '127.0.0.1';
    if (!isLoopbackHost(smtpHost)) {
      throw new Error(`Refusing SMTP host "${smtpHost}" for integration tests`);
    }
    if (process.env.REDIS_URL) {
      const redisHost = new URL(process.env.REDIS_URL).hostname;
      if (!isLoopbackHost(redisHost)) {
        throw new Error(`Refusing Redis host "${redisHost}" for integration tests`);
      }
    }
    await assertConnectedIsolatedDatabase(process.env.DATABASE_URL ?? '', 'integration');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unsafe integration target';
    console.error(message);
    process.exit(1);
  }

  const extraArgs = process.argv.slice(2).filter((arg) => arg !== '--');
  const child = spawn(
    'pnpm',
    ['exec', 'vitest', 'run', '--config', 'vitest.integration.config.mts', ...extraArgs],
    {
      cwd: resolve(import.meta.dirname, '..'),
      stdio: 'inherit',
      env: process.env,
    },
  );

  child.on('exit', (code) => {
    process.exit(code ?? 1);
  });
}

void main();
