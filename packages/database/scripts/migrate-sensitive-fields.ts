import { config as loadDotenv } from 'dotenv';
import { Client } from 'pg';
import { databaseNameOf } from '../src/database-url';
import { loadKeyringFile } from '../src/envelope-crypto';
import {
  assertSensitiveMigrationTarget,
  migrateSensitiveFields,
  type SensitiveFieldStore,
  type SensitiveSource,
  type StoredSensitive,
} from '../src/sensitive-field-migration';

loadDotenv();

const apply = process.argv.includes('--apply');
const repair = process.argv.includes('--repair');
const url = process.env.MIGRATION_DATABASE_URL;
const keyringFile = process.env.SGR_KEYRING_FILE;

if (!url || !keyringFile) {
  console.error('MIGRATION_DATABASE_URL and SGR_KEYRING_FILE are required');
  process.exit(3);
}

const databaseName = databaseNameOf(url);
try {
  assertSensitiveMigrationTarget(databaseName);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'refused');
  process.exit(3);
}

if (apply && process.env.SGR_FIELD_MIGRATION_CONFIRM !== databaseName) {
  console.error('Set SGR_FIELD_MIGRATION_CONFIRM to the test database name before --apply');
  process.exit(3);
}

const cipher = loadKeyringFile(keyringFile, { production: process.env.NODE_ENV === 'production' });
const client = new Client({ connectionString: url });

const store: SensitiveFieldStore = {
  async readSources(): Promise<SensitiveSource[]> {
    const result = await client.query<{
      userId: string;
      version: number;
      phone: string | null;
      birthDate: string | null;
    }>(`
      SELECT id AS "userId", version, phone, "birthDate"::text AS "birthDate"
      FROM public.users
      ORDER BY id
    `);
    return result.rows.map((row) => ({
      userId: row.userId,
      version: row.version,
      phone: row.phone,
      birthDate: row.birthDate,
    }));
  },
  async readStored(userId: string): Promise<StoredSensitive | null> {
    const result = await client.query<StoredSensitive>(
      `
        SELECT "sourceVersion", "phoneCipher", "birthDateCipher"
        FROM public.user_sensitive_fields
        WHERE "userId" = $1
      `,
      [userId],
    );
    return result.rows[0] ?? null;
  },
  async writeIfCurrent(input): Promise<'written' | 'stale'> {
    const result = await client.query(
      `
        INSERT INTO public.user_sensitive_fields (
          "userId", "phoneCipher", "birthDateCipher", "sourceVersion", "kekId", "updatedAt"
        )
        SELECT $1::uuid, $2, $3, $4, $5, now()
        FROM public.users
        WHERE id = $1::uuid AND version = $6
        ON CONFLICT ("userId") DO UPDATE
        SET "phoneCipher" = EXCLUDED."phoneCipher",
            "birthDateCipher" = EXCLUDED."birthDateCipher",
            "sourceVersion" = EXCLUDED."sourceVersion",
            "kekId" = EXCLUDED."kekId",
            "updatedAt" = now()
        WHERE EXISTS (
          SELECT 1 FROM public.users WHERE id = $1::uuid AND version = $6
        )
      `,
      [
        input.userId,
        input.phoneCipher,
        input.birthDateCipher,
        input.sourceVersion,
        input.kekId,
        input.expectedVersion,
      ],
    );
    return result.rowCount === 1 ? 'written' : 'stale';
  },
};

async function main(): Promise<void> {
  await client.connect();
  await client.query('SET ROLE sgr_owner');
  const report = await migrateSensitiveFields(store, cipher, { apply, repair });
  console.log(
    JSON.stringify({
      mode: report.mode,
      databaseName,
      examined: report.examined,
      skip: report.skip,
      insert: report.insert,
      repair: report.repair,
      drift: report.drift,
      decryptError: report.decryptError,
      stale: report.stale,
      written: report.written,
    }),
  );
  if (report.decryptError > 0 || report.drift > 0 || report.stale > 0) {
    process.exitCode = 2;
  }
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'migration failed';
    console.error(message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => undefined);
  });
