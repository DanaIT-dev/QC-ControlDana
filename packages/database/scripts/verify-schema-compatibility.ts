import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { execSql } from '../src/backup-runtime';
import {
  databaseNameOf,
  isLoopbackHost,
  postgresHostOf,
  postgresUrlWithoutSchema,
  postgresUserOf,
  withDatabaseName,
} from '../src/database-url';
import { applyTestDatabaseEnv } from '../src/test-env';

const COMPAT_DATABASE = 'sgr_schema_compat_test';
const MIGRATION_NAME = '20261201120000_cancel_draft_and_room_search';
const WORKTREE = '/tmp/qc-dana-prev-compat';
const API_ORIGIN = 'http://127.0.0.1:3411';
const WEB_ORIGIN = 'http://127.0.0.1:3310';
const REDIS_DB = 13;

const repoRoot = resolve(__dirname, '../../..');
const envFile = existsSync(resolve(repoRoot, '.env'))
  ? resolve(repoRoot, '.env')
  : resolve(repoRoot, '.env.example');
loadDotenv({ path: envFile, override: false });

const BUSINESS_SQL = `SELECT json_build_object(
  'acts', (SELECT count(*) FROM acts),
  'defects', (SELECT count(*) FROM defect_items),
  'organizations', (SELECT count(*) FROM organizations),
  'actDigest', (
    SELECT md5(coalesce(string_agg(
      id::text || '|' || status::text || '|' || coalesce("officialNumber", '') || '|' || coalesce("issuedOn"::text, ''),
      ',' ORDER BY id
    ), '')) FROM acts
  ),
  'defectDigest', (
    SELECT md5(coalesce(string_agg(
      id::text || '|' || status::text || '|' || coalesce(location, ''),
      ',' ORDER BY id
    ), '')) FROM defect_items
  )
)::text`;

function redact(text: string): string {
  return text.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://[redacted]').slice(-1500);
}

function run(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  label: string,
): void {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`${label} failed`);
  }
}

function commandOutput(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(redact(result.stderr || `${command} failed`));
  }
  return (result.stdout ?? '').trim();
}

function oldCommit(): string {
  const migrationPath = `packages/database/prisma/migrations/${MIGRATION_NAME}/migration.sql`;
  const headHasIt = spawnSync('git', ['cat-file', '-e', `HEAD:${migrationPath}`], {
    cwd: repoRoot,
  });
  const sha = commandOutput(
    'git',
    ['rev-parse', headHasIt.status === 0 ? 'HEAD^' : 'HEAD'],
    repoRoot,
  );
  const oldHasIt = spawnSync('git', ['cat-file', '-e', `${sha}:${migrationPath}`], {
    cwd: repoRoot,
  });
  if (oldHasIt.status === 0) {
    throw new Error(`Commit ${sha} already contains ${MIGRATION_NAME}`);
  }
  return sha;
}

function ensureWorktree(sha: string): void {
  spawnSync('git', ['worktree', 'remove', '--force', WORKTREE], { cwd: repoRoot });
  run(
    'git',
    ['worktree', 'add', '--detach', WORKTREE, sha],
    repoRoot,
    process.env,
    'git worktree add',
  );
}

function businessSnapshot(databaseName: string): string {
  return execSql(databaseName, BUSINESS_SQL).trim();
}

function migrationCount(databaseName: string): number {
  const value = execSql(
    databaseName,
    `SELECT count(*) FROM public."_prisma_migrations" WHERE migration_name = '${MIGRATION_NAME}'`,
  ).trim();
  return Number(value);
}

async function installRlsSecret(): Promise<void> {
  const secret = process.env.RLS_CONTEXT_SECRET ?? '';
  if (secret.length < 32) {
    throw new Error('RLS_CONTEXT_SECRET is required for the compatibility database');
  }
  const adminUrl = process.env.POSTGRES_ADMIN_URL ?? '';
  const pool = new Pool({
    connectionString: postgresUrlWithoutSchema(withDatabaseName(adminUrl, COMPAT_DATABASE)),
  });
  try {
    const existing = await pool.query(
      `SELECT 1 FROM public.sgr_rls_secrets WHERE revoked_at IS NULL LIMIT 1`,
    );
    if ((existing.rowCount ?? 0) === 0) {
      await pool.query(`INSERT INTO public.sgr_rls_secrets (secret) VALUES ($1)`, [secret]);
    }
  } finally {
    await pool.end();
  }
}

function createCompatDatabase(): void {
  execSql(
    'postgres',
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${COMPAT_DATABASE}' AND pid <> pg_backend_pid()`,
  );
  execSql('postgres', `DROP DATABASE IF EXISTS ${COMPAT_DATABASE}`);
  execSql('postgres', `CREATE DATABASE ${COMPAT_DATABASE}`);
  const users = [
    'sgr_app',
    'sgr_auth',
    'sgr_worker',
    'sgr_owner',
    'sgr_migrator',
    'sgr_app_user',
    'sgr_auth_user',
    'sgr_worker_user',
  ];
  execSql(
    'postgres',
    `GRANT CONNECT, CREATE, TEMP ON DATABASE ${COMPAT_DATABASE} TO ${users.join(', ')}`,
  );
  execSql(COMPAT_DATABASE, 'CREATE EXTENSION IF NOT EXISTS pgcrypto');
  execSql(COMPAT_DATABASE, 'ALTER SCHEMA public OWNER TO sgr_owner');
}

function compatEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const databaseUrl = env.DATABASE_URL ?? '';
  applyTestDatabaseEnv(withDatabaseName(databaseUrl, COMPAT_DATABASE), env);
  const redisUrl = env.REDIS_URL ?? '';
  const redis = new URL(redisUrl);
  redis.pathname = `/${REDIS_DB}`;
  env.REDIS_URL = redis.toString();
  if (env.WORKER_REDIS_URL) {
    const workerRedis = new URL(env.WORKER_REDIS_URL);
    workerRedis.pathname = `/${REDIS_DB}`;
    env.WORKER_REDIS_URL = workerRedis.toString();
  }
  env.NODE_ENV = 'development';
  env.API_HOST = '127.0.0.1';
  env.API_PORT = '3411';
  env.WEB_ORIGIN = WEB_ORIGIN;
  env.PUBLIC_APP_URL = WEB_ORIGIN;
  env.REDIS_KEY_PREFIX = 'sgr-test';
  env.S3_BUCKET = 'sgr-attachments-compat-test';
  env.SMTP_HOST = '127.0.0.1';
  env.SMTP_PORT = '1025';
  env.SGR_KEEP_PROCESS_ENV = '1';
  delete env.SGR_REQUIRE_E2E_TARGET;
  delete env.SGR_E2E_TARGET_CONFIRM;
  return env;
}

function s3(): S3Client {
  return new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID?.trim() || process.env.S3_ACCESS_KEY?.trim() || '',
      secretAccessKey:
        process.env.S3_SECRET_ACCESS_KEY?.trim() || process.env.S3_SECRET_KEY?.trim() || '',
    },
  });
}

async function ensureBucket(): Promise<void> {
  const client = s3();
  try {
    await client.send(new CreateBucketCommand({ Bucket: 'sgr-attachments-compat-test' }));
  } catch (error) {
    const name = error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
    if (!name.includes('BucketAlready') && !name.includes('BucketAlreadyOwnedByYou')) {
      throw error;
    }
  }
}

async function emptyBucket(): Promise<void> {
  const client = s3();
  const listed = await client.send(
    new ListObjectsV2Command({ Bucket: 'sgr-attachments-compat-test' }),
  );
  const objects = (listed.Contents ?? [])
    .map((item) => item.Key)
    .filter((key): key is string => Boolean(key))
    .map((Key) => ({ Key }));
  if (objects.length > 0) {
    await client.send(
      new DeleteObjectsCommand({
        Bucket: 'sgr-attachments-compat-test',
        Delete: { Objects: objects },
      }),
    );
  }
}

const API_LOG = '/tmp/qc-dana-compat-api.log';

function apiLogTail(): string {
  if (!existsSync(API_LOG)) {
    return '';
  }
  return redact(readFileSync(API_LOG, 'utf8')).slice(-2000);
}

function startApi(cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  writeFileSync(API_LOG, '');
  const log = openSync(API_LOG, 'a');
  return spawn('pnpm', ['--filter', '@sgr-registry/api', 'exec', 'tsx', 'src/main.ts'], {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', log, log],
  });
}

async function stopApi(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid) {
    return;
  }
  await new Promise<void>((resolveStop) => {
    const timer = setTimeout(resolveStop, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveStop();
    });
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  });
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 90_000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${API_ORIGIN}/api/health`);
      if (response.ok) {
        return;
      }
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : 'connection failed';
    }
    await new Promise((resolveDelay) => {
      setTimeout(resolveDelay, 1000);
    });
  }
  throw new Error(`API health did not become ready: ${last}\n${apiLogTail()}`);
}

async function exercise(input: { location: boolean }): Promise<void> {
  const password = process.env.SEED_DEMO_PASSWORD ?? '';
  if (!password) {
    throw new Error('SEED_DEMO_PASSWORD is required for the compatibility login');
  }
  const login = await fetch(`${API_ORIGIN}/api/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: WEB_ORIGIN,
    },
    body: JSON.stringify({
      email: 'alexey.viktorov@example.sgr.local',
      password,
    }),
  });
  if (!login.ok) {
    throw new Error(`Login failed with HTTP ${login.status}`);
  }
  const cookie = login.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .filter(Boolean)
    .join('; ');
  if (!cookie) {
    throw new Error('Login did not set a session cookie');
  }
  const registry = await fetch(`${API_ORIGIN}/api/registry/defects?pageSize=25`, {
    headers: { cookie },
  });
  if (!registry.ok) {
    const detail = (await registry.text()).replace(/\s+/g, ' ').slice(0, 240);
    throw new Error(`Registry read failed with HTTP ${registry.status}: ${detail}`);
  }
  const body = (await registry.json()) as { totalCount?: unknown };
  if (typeof body.totalCount !== 'number') {
    throw new Error('Registry response has no totalCount');
  }
  if (input.location) {
    const filtered = await fetch(
      `${API_ORIGIN}/api/registry/defects?pageSize=25&location=${encodeURIComponent('1')}`,
      { headers: { cookie } },
    );
    if (!filtered.ok) {
      throw new Error(`Room filter failed with HTTP ${filtered.status}`);
    }
  }
}

async function cleanRedis(): Promise<void> {
  const redisUrl = process.env.REDIS_URL ?? '';
  const parsed = new URL(redisUrl);
  parsed.pathname = `/${REDIS_DB}`;
  const redis = new Redis(parsed.toString(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    let cursor = '0';
    do {
      const [next, batch] = await redis.scan(cursor, 'MATCH', 'sgr-test:*', 'COUNT', 200);
      cursor = next;
      if (batch.length > 0) {
        await redis.del(...batch);
      }
    } while (cursor !== '0');
  } finally {
    redis.disconnect();
  }
}

async function main(): Promise<void> {
  const adminUrl = process.env.POSTGRES_ADMIN_URL ?? '';
  if (
    !adminUrl ||
    !isLoopbackHost(postgresHostOf(adminUrl)) ||
    databaseNameOf(adminUrl) !== 'sgr_registry'
  ) {
    throw new Error('Compatibility probe requires the local development admin URL');
  }
  for (const name of [
    'DATABASE_URL',
    'AUTH_DATABASE_URL',
    'WORKER_DATABASE_URL',
    'MIGRATION_DATABASE_URL',
  ]) {
    const value = process.env[name] ?? '';
    if (!isLoopbackHost(postgresHostOf(value)) || databaseNameOf(value) !== 'sgr_registry') {
      throw new Error(`${name} is not the local development database`);
    }
  }
  if (postgresUserOf(process.env.MIGRATION_DATABASE_URL ?? '') !== 'sgr_migrator') {
    throw new Error('MIGRATION_DATABASE_URL must use the migrator role');
  }
  const connected = execSql('postgres', 'SELECT current_database()').trim();
  if (connected !== 'postgres') {
    throw new Error('Admin connection did not reach the local postgres database');
  }
  const developmentBefore = businessSnapshot('sgr_registry');
  if (migrationCount('sgr_registry') !== 0) {
    throw new Error('Development database already contains the new migration');
  }
  const sha = oldCommit();
  ensureWorktree(sha);
  run('pnpm', ['install', '--frozen-lockfile'], WORKTREE, process.env, 'install previous commit');
  run(
    'pnpm',
    [
      '--filter',
      '@sgr-registry/config',
      '--filter',
      '@sgr-registry/contracts',
      '--filter',
      '@sgr-registry/domain',
      '--filter',
      '@sgr-registry/database',
      '--filter',
      '@sgr-registry/jobs',
      'build',
    ],
    WORKTREE,
    process.env,
    'build previous commit',
  );
  createCompatDatabase();
  const env = compatEnv();
  if (databaseNameOf(env.MIGRATION_DATABASE_URL ?? '') !== COMPAT_DATABASE) {
    throw new Error('Compatibility environment does not target the isolated database');
  }
  for (const name of [
    'DATABASE_URL',
    'AUTH_DATABASE_URL',
    'WORKER_DATABASE_URL',
    'MIGRATION_DATABASE_URL',
  ]) {
    if (databaseNameOf(env[name] ?? '') !== COMPAT_DATABASE) {
      throw new Error(`${name} escaped the isolated compatibility database`);
    }
  }
  if (env.SGR_KEEP_PROCESS_ENV !== '1') {
    throw new Error('Seed would reload the development environment');
  }
  run('pnpm', ['db:migrate'], WORKTREE, env, 'migrate previous schema');
  if (migrationCount(COMPAT_DATABASE) !== 0) {
    throw new Error('Previous schema unexpectedly contains the new migration');
  }
  if (businessSnapshot('sgr_registry') !== developmentBefore) {
    throw new Error('Previous migration changed the development database');
  }
  await installRlsSecret();
  run(
    'pnpm',
    ['--filter', '@sgr-registry/database', 'exec', 'tsx', 'prisma/seed.ts'],
    WORKTREE,
    env,
    'seed compatibility database',
  );
  if (businessSnapshot('sgr_registry') !== developmentBefore) {
    throw new Error('Compatibility seed changed the development database');
  }
  const seeded = businessSnapshot(COMPAT_DATABASE);
  const parsed = JSON.parse(seeded) as { acts: number };
  if (parsed.acts < 1) {
    throw new Error('Compatibility database was not filled');
  }
  await ensureBucket();
  let api = startApi(WORKTREE, env);
  try {
    await waitForHealth();
    await exercise({ location: false });
  } finally {
    await stopApi(api);
  }
  if (businessSnapshot(COMPAT_DATABASE) !== seeded) {
    throw new Error('Old application changed business rows on the old schema');
  }
  run('pnpm', ['db:migrate'], repoRoot, env, 'apply new migration');
  if (migrationCount(COMPAT_DATABASE) !== 1) {
    throw new Error('New migration was not applied to the compatibility database');
  }
  if (businessSnapshot(COMPAT_DATABASE) !== seeded) {
    throw new Error('Migration changed existing business rows');
  }
  if (migrationCount('sgr_registry') !== 0) {
    throw new Error('Development database was migrated');
  }
  api = startApi(WORKTREE, env);
  try {
    await waitForHealth();
    await exercise({ location: false });
  } finally {
    await stopApi(api);
  }
  if (businessSnapshot(COMPAT_DATABASE) !== seeded) {
    throw new Error('Old application changed business rows on the new schema');
  }
  run(
    'pnpm',
    [
      '--filter',
      '@sgr-registry/config',
      '--filter',
      '@sgr-registry/contracts',
      '--filter',
      '@sgr-registry/domain',
      '--filter',
      '@sgr-registry/database',
      '--filter',
      '@sgr-registry/jobs',
      'build',
    ],
    repoRoot,
    process.env,
    'build current packages',
  );
  api = startApi(repoRoot, env);
  try {
    await waitForHealth();
    await exercise({ location: true });
  } finally {
    await stopApi(api);
  }
  api = startApi(WORKTREE, env);
  try {
    await waitForHealth();
    await exercise({ location: false });
  } finally {
    await stopApi(api);
  }
  const functionCount = execSql(
    COMPAT_DATABASE,
    `SELECT count(*) FROM pg_proc WHERE proname = 'sgr_like_contains'`,
  ).trim();
  if (functionCount !== '1') {
    throw new Error('New schema function is missing after returning to the old application');
  }
  if (businessSnapshot(COMPAT_DATABASE) !== seeded) {
    throw new Error('Application switches changed business rows');
  }
  if (
    businessSnapshot('sgr_registry') !== developmentBefore ||
    migrationCount('sgr_registry') !== 0
  ) {
    throw new Error('Development database changed during the compatibility probe');
  }
  process.stdout.write(
    `${JSON.stringify({
      oldCommit: sha,
      database: COMPAT_DATABASE,
      oldAppOldSchema: true,
      migrationPreservedBusinessRows: true,
      oldAppNewSchema: true,
      newAppNewSchema: true,
      oldAppAfterNewSchemaWithoutRollback: true,
      developmentUnchanged: true,
    })}\n`,
  );
}

let failed = false;

void main()
  .catch((error: unknown) => {
    failed = true;
    console.error(error instanceof Error ? error.message : 'schema compatibility probe failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      execSql(
        'postgres',
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${COMPAT_DATABASE}' AND pid <> pg_backend_pid()`,
      );
      execSql('postgres', `DROP DATABASE IF EXISTS ${COMPAT_DATABASE}`);
    } catch (error) {
      failed = true;
      console.error(error instanceof Error ? error.message : 'compat database cleanup failed');
      process.exitCode = 1;
    }
    try {
      await emptyBucket();
    } catch {
      // The bucket is local and disposable. A missing bucket is not a data change.
    }
    try {
      await cleanRedis();
    } catch {
      // Redis DB 13 is not the development logical database.
    }
    spawnSync('git', ['worktree', 'remove', '--force', WORKTREE], { cwd: repoRoot });
    if (failed) {
      process.exitCode = 1;
    }
  });
