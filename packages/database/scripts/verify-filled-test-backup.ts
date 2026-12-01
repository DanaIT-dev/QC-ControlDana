import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import {
  assertRestoreDatabaseName,
  dumpDatabase,
  execSql,
  restoreDatabase,
} from '../src/backup-runtime';
import {
  databaseNameOf,
  isLoopbackHost,
  postgresHostOf,
  withDatabaseName,
} from '../src/database-url';
import { assertConnectedIsolatedDatabase } from '../src/test-database';

const SOURCE = 'sgr_registry_test';
const DESTINATION = 'sgr_restore_drill_filled';
const DEVELOPMENT = 'sgr_registry';

const repoRoot = resolve(__dirname, '../../..');
const envFile = existsSync(resolve(repoRoot, '.env'))
  ? resolve(repoRoot, '.env')
  : resolve(repoRoot, '.env.example');
loadDotenv({ path: envFile, override: false });

const FINGERPRINT_SQL = `SELECT json_build_object(
  'users', (SELECT count(*) FROM users),
  'acts', (SELECT count(*) FROM acts),
  'defects', (SELECT count(*) FROM defect_items),
  'audit', (SELECT count(*) FROM audit_logs),
  'organizations', (SELECT count(*) FROM organizations),
  'actSample', (
    SELECT coalesce(id::text || '|' || status::text || '|' || coalesce("officialNumber", ''), '')
    FROM acts ORDER BY id LIMIT 1
  ),
  'actDigest', (
    SELECT md5(coalesce(string_agg(
      id::text || '|' || status::text || '|' || coalesce("officialNumber", '') || '|' || coalesce("issuedOn"::text, ''),
      ',' ORDER BY id
    ), '')) FROM acts
  )
)::text`;

function snapshot(databaseName: string): string {
  return execSql(databaseName, FINGERPRINT_SQL).trim();
}

function dropDestination(): void {
  assertRestoreDatabaseName(DESTINATION);
  execSql(
    'postgres',
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DESTINATION}' AND pid <> pg_backend_pid()`,
  );
  execSql('postgres', `DROP DATABASE IF EXISTS ${DESTINATION}`);
}

async function main(): Promise<void> {
  const adminUrl = process.env.POSTGRES_ADMIN_URL ?? '';
  if (!adminUrl || !isLoopbackHost(postgresHostOf(adminUrl))) {
    throw new Error('POSTGRES_ADMIN_URL must point at the local PostgreSQL server');
  }
  if (databaseNameOf(adminUrl) !== DEVELOPMENT) {
    throw new Error('Refusing to run the backup probe from an unexpected admin database');
  }
  await assertConnectedIsolatedDatabase(withDatabaseName(adminUrl, SOURCE), 'integration');
  const connected = execSql(SOURCE, 'SELECT current_database()').trim();
  if (connected !== SOURCE) {
    throw new Error(`Dump source is ${connected}, not ${SOURCE}`);
  }
  assertRestoreDatabaseName(DESTINATION);
  const developmentBefore = snapshot(DEVELOPMENT);
  const sourceBefore = snapshot(SOURCE);
  const parsed = JSON.parse(sourceBefore) as { users: number; acts: number; actSample: string };
  if (parsed.users < 1 || parsed.acts < 1 || !parsed.actSample) {
    throw new Error(`${SOURCE} is not a filled test database`);
  }

  const dump = dumpDatabase(SOURCE);
  const dumpSha = createHash('sha256').update(dump).digest('hex');
  dropDestination();
  execSql('postgres', `CREATE DATABASE ${DESTINATION}`);
  restoreDatabase(DESTINATION, dump);
  const restored = snapshot(DESTINATION);
  if (restored !== sourceBefore) {
    throw new Error('Restored database does not match the filled test database');
  }
  const sourceAfter = snapshot(SOURCE);
  const developmentAfter = snapshot(DEVELOPMENT);
  if (sourceAfter !== sourceBefore || developmentAfter !== developmentBefore) {
    throw new Error('Backup probe changed the source or development database');
  }
  process.stdout.write(
    `${JSON.stringify({
      source: SOURCE,
      restoredTo: DESTINATION,
      matchedFingerprint: true,
      dumpSha256IsNotProof: dumpSha,
      users: parsed.users,
      acts: parsed.acts,
      developmentUnchanged: true,
      sourceUnchanged: true,
    })}\n`,
  );
}

void main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'filled backup probe failed';
    console.error(message);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      dropDestination();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'destination cleanup failed';
      console.error(message);
      process.exitCode = 1;
    }
  });
