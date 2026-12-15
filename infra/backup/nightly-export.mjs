import { collectObjects, exportNightlySet } from './nightly-lib.mjs';

const root = process.env.NIGHTLY_ROOT ?? '';
const keyFile = process.env.BACKUP_KEY_FILE ?? '';
const destination = process.env.NIGHTLY_EXPORT ?? '';
const setId = process.env.NIGHTLY_SET_ID ?? '';
if (!root || !keyFile || !destination || !setId) {
  throw new Error('Nightly export is missing a required path');
}

const exported = exportNightlySet(root, keyFile, setId, destination);
let matched = exported.links.length;
if (process.env.S3_ENDPOINT) {
  const live = await collectObjects({
    endpoint: process.env.S3_ENDPOINT,
    bucket: process.env.S3_BUCKET,
    region: process.env.S3_REGION || 'us-east-1',
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    inventory: exported.links,
    fetchImpl: globalThis.fetch,
  });
  const liveByKey = new Map(live.map((object) => [object.key, object.sha256]));
  matched = exported.links.filter((link) => liveByKey.get(link.key) === link.sha256).length;
  if (matched !== exported.links.length) {
    throw new Error('Restored documents do not match object storage');
  }
}
process.stdout.write(
  `${JSON.stringify({
    event: 'nightly_export_checked',
    objectCount: exported.objectCount,
    matched,
  })}\n`,
);
