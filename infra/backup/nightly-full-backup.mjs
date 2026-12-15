import { readFileSync } from 'node:fs';
import { collectObjects, runNightly } from './nightly-lib.mjs';

const root = process.env.NIGHTLY_ROOT ?? '';
const keyFile = process.env.BACKUP_KEY_FILE ?? '';
const dumpPath = process.env.NIGHTLY_DUMP ?? '';
const globalsPath = process.env.NIGHTLY_GLOBALS ?? '';
const inventoryPath = process.env.NIGHTLY_INVENTORY ?? '';
const metadataPath = process.env.NIGHTLY_METADATA ?? '';

if (!root || !keyFile || !dumpPath || !globalsPath || !inventoryPath || !metadataPath) {
  throw new Error('Nightly backup is missing a required path');
}

const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));
const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
const objects = await collectObjects({
  endpoint: requiredEnv('S3_ENDPOINT'),
  bucket: requiredEnv('S3_BUCKET'),
  region: process.env.S3_REGION || 'us-east-1',
  accessKeyId: requiredEnv('S3_ACCESS_KEY_ID'),
  secretAccessKey: requiredEnv('S3_SECRET_ACCESS_KEY'),
  inventory,
  fetchImpl: globalThis.fetch,
});
const result = await runNightly({
  root,
  keyFile,
  dump: readFileSync(dumpPath),
  globals: readFileSync(globalsPath),
  objects,
  metadata,
  deletePrevious: process.env.NIGHTLY_DELETE_PREVIOUS !== 'false',
  keyId: process.env.BACKUP_KEY_ID || 'nightly-1',
});
process.stdout.write(
  `${JSON.stringify({
    event: 'nightly_backup_completed',
    setId: result.id,
    sizeBytes: result.manifest.sizeBytes,
    objectCount: result.manifest.objectCount,
    removed: result.removed.length,
    ciphertextSha256: result.manifest.ciphertextSha256,
  })}\n`,
);

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Nightly backup is missing ${name}`);
  }
  return value;
}
