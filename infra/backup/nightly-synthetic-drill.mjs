import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} = createRequire(new URL('../../packages/database/package.json', import.meta.url))(
  '@aws-sdk/client-s3',
);
import { collectObjects, exportNightlySet, readNightlySet, runNightly } from './nightly-lib.mjs';

const sourceDatabase = 'sgr_restore_drill_nightly';
const restoredDatabase = 'sgr_restore_drill_nightly_out';
const bucket = 'sgr-restore-drill-nightly';
const objectKey = 'acts/drill-photo.bin';
const photo = Buffer.from('synthetic-act-photo');
const photoSha = createHash('sha256').update(photo).digest('hex');
const actId = '11111111-1111-4111-8111-111111111111';

assertDrillName(sourceDatabase);
assertDrillName(restoredDatabase);

const env = Object.fromEntries(
  readFileSync(new URL('../../.env', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.includes('=') && !line.startsWith('#'))
    .map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), line.slice(index + 1)];
    }),
);

const client = new S3Client({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION || 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
});

const root = mkdtempSync(join(tmpdir(), 'sgr-nightly-drill-'));
const keyFile = join(root, 'backup.key');
writeFileSync(keyFile, 'synthetic-nightly-key-material');
let passed = false;
try {
  sql('postgres', `DROP DATABASE IF EXISTS ${sourceDatabase}`);
  sql('postgres', `DROP DATABASE IF EXISTS ${restoredDatabase}`);
  sql('postgres', `CREATE DATABASE ${sourceDatabase}`);
  sql(
    sourceDatabase,
    `CREATE TABLE acts (id uuid PRIMARY KEY, title text NOT NULL);
     CREATE TABLE attachments (
       id uuid PRIMARY KEY,
       "actId" uuid REFERENCES acts(id),
       "defectItemId" uuid,
       "objectKey" text,
       sha256 text
     );
     INSERT INTO acts (id, title) VALUES ('${actId}', 'synthetic act');
     INSERT INTO attachments (id, "actId", "objectKey", sha256)
     VALUES ('22222222-2222-4222-8222-222222222222', '${actId}', '${objectKey}', '${photoSha}');`,
  );
  await client.send(new CreateBucketCommand({ Bucket: bucket })).catch((error) => {
    if (error?.name !== 'BucketAlreadyOwnedByYou' && error?.name !== 'BucketAlreadyExists') {
      throw error;
    }
  });
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: photo }));
  const dump = dockerOutput(
    'pg_dump',
    '-U',
    'sgr_registry',
    '-d',
    sourceDatabase,
    '--format=custom',
  );
  const globals = dockerOutput('pg_dumpall', '-U', 'sgr_registry', '--globals-only');
  const listed = await collectObjects({
    endpoint: env.S3_ENDPOINT,
    bucket,
    region: env.S3_REGION || 'us-east-1',
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    inventory: [{ key: objectKey, sha256: photoSha, actId }],
    fetchImpl: globalThis.fetch,
  });
  if (listed.length !== 1 || !listed[0].body.equals(photo)) {
    throw new Error('Synthetic object was not read back from storage');
  }
  const first = await runNightly({
    root: join(root, 'nightly'),
    keyFile,
    setId: '20261215T030000000',
    dump,
    globals,
    objects: listed,
    metadata: { database: sourceDatabase, bucket, actId, objectKey },
    freeBytes: 1024 * 1024 * 1024,
    deletePrevious: true,
  });
  await expectFailureKeeps(root, keyFile, dump, globals, listed);
  const exported = exportNightlySet(join(root, 'nightly'), keyFile, first.id, join(root, 'export'));
  if (exported.links[0]?.sha256 !== photoSha) {
    throw new Error('Exported document checksum does not match');
  }
  sql('postgres', `CREATE DATABASE ${restoredDatabase}`);
  const restore = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      'sgr-registry-postgres',
      'pg_restore',
      '-U',
      'sgr_registry',
      '-d',
      restoredDatabase,
      '--no-owner',
    ],
    { input: readFileSync(join(root, 'export', 'dump.custom')) },
  );
  if (restore.status !== 0) {
    throw new Error(`Synthetic database restore failed: ${restore.stderr.toString().trim()}`);
  }
  const title = sql(restoredDatabase, 'SELECT title FROM acts').trim();
  const link = sql(
    restoredDatabase,
    `SELECT "actId"::text || ' ' || "objectKey" || ' ' || sha256 FROM attachments`,
  ).trim();
  if (title !== 'synthetic act' || link !== `${actId} ${objectKey} ${photoSha}`) {
    throw new Error('Restored act is not linked to its document');
  }
  const decoded = readNightlySet(join(root, 'nightly'), keyFile, first.id);
  if (!decoded.objects[0].body.equals(photo)) {
    throw new Error('Restored document bytes do not match');
  }
  passed = true;
  process.stdout.write('{"event":"nightly_synthetic_drill_passed"}\n');
} finally {
  sql('postgres', `DROP DATABASE IF EXISTS ${sourceDatabase}`);
  sql('postgres', `DROP DATABASE IF EXISTS ${restoredDatabase}`);
  await client
    .send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }))
    .catch(() => undefined);
  await client.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => undefined);
  rmSync(root, { recursive: true, force: true });
  if (!passed) {
    process.exitCode = 1;
  }
}

async function expectFailureKeeps(root, keyFile, dump, globals, objects) {
  try {
    await runNightly({
      root: join(root, 'nightly'),
      keyFile,
      setId: '20261216T030000000',
      dump: Buffer.from('broken'),
      globals,
      objects,
      metadata: {},
      freeBytes: 1024 * 1024 * 1024,
    });
    throw new Error('Expected the second backup to fail');
  } catch (error) {
    if (!/custom-format/.test(error.message)) {
      throw error;
    }
  }
  readNightlySet(join(root, 'nightly'), keyFile, '20261215T030000000');
  if (!dump.subarray(0, 5).equals(Buffer.from('PGDMP'))) {
    throw new Error('Source dump is not a PostgreSQL custom archive');
  }
}

function assertDrillName(name) {
  if (!/^sgr_restore_drill_[a-z0-9_]+$/.test(name)) {
    throw new Error('Restore database name is not allowed');
  }
}

function sql(database, statement) {
  assertDrillName(database === 'postgres' ? 'sgr_restore_drill_admin' : database);
  const result = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      'sgr-registry-postgres',
      'psql',
      '-U',
      'sgr_registry',
      '-d',
      database,
      '-v',
      'ON_ERROR_STOP=1',
      '-Atc',
      statement,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`Synthetic database command failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

function dockerOutput(...args) {
  const result = spawnSync('docker', ['exec', 'sgr-registry-postgres', ...args]);
  if (result.status !== 0) {
    throw new Error(`Synthetic dump command failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout;
}
