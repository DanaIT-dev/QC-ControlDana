import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statfsSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';

const SET_ID = /^[0-9]{8}T[0-9]{9}$/;
const KEY_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAGIC = Buffer.from('SGRB1\0');
const MAGIC_V2 = Buffer.from('SGRB2\0');
const BUNDLE = Buffer.from('SGRBUNDLE1\n');
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const EMPTY_PAYLOAD_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export function assertSetId(id) {
  if (!SET_ID.test(id)) {
    throw new Error('Nightly backup id is not allowed');
  }
}

export function minskSetId(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Minsk',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hourCycle: 'h23',
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? '';
  const id = `${pick('year')}${pick('month')}${pick('day')}T${pick('hour')}${pick('minute')}${pick('second')}${pick('fractionalSecond')}`;
  assertSetId(id);
  return id;
}

export function assertFreeBytes(availableBytes, requiredBytes) {
  if (!Number.isFinite(availableBytes) || !Number.isFinite(requiredBytes) || requiredBytes < 0) {
    throw new Error('Backup capacity check received an invalid size');
  }
  if (availableBytes < requiredBytes) {
    throw new Error('Not enough free space for the backup');
  }
}

export function availableBytes(directory) {
  const stats = statfsSync(directory);
  return Number(stats.bavail) * Number(stats.bsize);
}

function pidIsRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function acquireLock(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const path = join(root, '.backup.lock');
  const take = () => {
    const fd = openSync(path, 'wx', 0o600);
    writeSync(fd, `${process.pid}\n`);
    closeSync(fd);
    chmodSync(path, 0o600);
  };
  try {
    take();
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error;
    }
    const recorded = Number.parseInt(readFileSync(path, 'utf8'), 10);
    if (pidIsRunning(recorded)) {
      throw new Error('Another backup is already running', { cause: error });
    }
    unlinkSync(path);
    take();
  }
  return () => {
    try {
      unlinkSync(path);
    } catch {
      // The lock is already gone after an interrupted cleanup.
    }
  };
}

function deriveKey(secret, salt) {
  if (secret.length < 16) {
    throw new Error('Backup encryption key file is missing or too short');
  }
  return scryptSync(secret, salt, 32);
}

export function encryptBuffer(plain, secret, keyId = 'nightly-1') {
  if (!KEY_ID.test(keyId)) {
    throw new Error('Backup key id is not allowed');
  }
  const salt = randomBytes(SALT_LENGTH);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret, salt), iv, {
    authTagLength: TAG_LENGTH,
  });
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  const keyIdBytes = Buffer.from(keyId, 'utf8');
  return Buffer.concat([
    MAGIC_V2,
    Buffer.from([keyIdBytes.length]),
    keyIdBytes,
    salt,
    iv,
    tag,
    encrypted,
  ]);
}

export function decryptBuffer(payload, secret) {
  const versioned =
    payload.length >= MAGIC_V2.length && payload.subarray(0, MAGIC_V2.length).equals(MAGIC_V2);
  const legacy = payload.length >= MAGIC.length && payload.subarray(0, MAGIC.length).equals(MAGIC);
  if (!versioned && !legacy) {
    throw new Error('Backup payload is not an encrypted archive');
  }
  const headerStart = versioned
    ? MAGIC_V2.length + 1 + (payload[MAGIC_V2.length] ?? 0)
    : MAGIC.length;
  if (payload.length < headerStart + SALT_LENGTH + IV_LENGTH + TAG_LENGTH) {
    throw new Error('Backup payload is not an encrypted archive');
  }
  const salt = payload.subarray(headerStart, headerStart + SALT_LENGTH);
  const iv = payload.subarray(headerStart + SALT_LENGTH, headerStart + SALT_LENGTH + IV_LENGTH);
  const tagStart = headerStart + SALT_LENGTH + IV_LENGTH;
  const tag = payload.subarray(tagStart, tagStart + TAG_LENGTH);
  const encrypted = payload.subarray(tagStart + TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(secret, salt), iv, {
    authTagLength: TAG_LENGTH,
  });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

function sha256(body) {
  return createHash('sha256').update(body).digest('hex');
}

export function bundleBackup({ dump, globals, objects, metadata }) {
  if (!dump.subarray(0, 5).equals(Buffer.from('PGDMP'))) {
    throw new Error('PostgreSQL dump structure is not a custom-format archive');
  }
  const header = Buffer.from(
    `${JSON.stringify({
      metadata,
      globalsSha256: sha256(globals),
      objects: objects.map((object) => ({ key: object.key, sha256: object.sha256 })),
    })}\n`,
  );
  const chunks = [
    BUNDLE,
    Buffer.from(String(dump.length).padStart(12, '0')),
    dump,
    Buffer.from(String(globals.length).padStart(12, '0')),
    globals,
    Buffer.from(String(header.length).padStart(12, '0')),
    header,
  ];
  for (const object of objects) {
    chunks.push(Buffer.from(String(object.body.length).padStart(12, '0')), object.body);
  }
  return Buffer.concat(chunks);
}

function readLength(plain, offset) {
  const length = Number(plain.subarray(offset, offset + 12).toString('utf8'));
  if (!Number.isInteger(length) || length < 0 || offset + 12 + length > plain.length) {
    throw new Error('Backup bundle is incomplete');
  }
  return { length, next: offset + 12 };
}

export function unbundleBackup(plain) {
  if (!plain.subarray(0, BUNDLE.length).equals(BUNDLE)) {
    throw new Error('Decrypted backup has an unexpected header');
  }
  let offset = BUNDLE.length;
  const dumpLength = readLength(plain, offset);
  offset = dumpLength.next;
  const dump = plain.subarray(offset, offset + dumpLength.length);
  offset += dumpLength.length;
  const globalsLength = readLength(plain, offset);
  offset = globalsLength.next;
  const globals = plain.subarray(offset, offset + globalsLength.length);
  offset += globalsLength.length;
  const headerLength = readLength(plain, offset);
  offset = headerLength.next;
  const header = JSON.parse(plain.subarray(offset, offset + headerLength.length).toString('utf8'));
  offset += headerLength.length;
  const objects = header.objects.map((object) => {
    const size = readLength(plain, offset);
    offset = size.next;
    const body = plain.subarray(offset, offset + size.length);
    offset += size.length;
    const digest = sha256(body);
    if (digest !== object.sha256) {
      throw new Error('Restored object checksum does not match the backup index');
    }
    return { key: object.key, body, sha256: digest };
  });
  if (offset !== plain.length) {
    throw new Error('Backup bundle has trailing bytes');
  }
  if (!dump.subarray(0, 5).equals(Buffer.from('PGDMP'))) {
    throw new Error('PostgreSQL dump structure is not a custom-format archive');
  }
  if (sha256(globals) !== header.globalsSha256) {
    throw new Error('PostgreSQL role dump checksum does not match');
  }
  return { metadata: header.metadata, globals, objects, dump };
}

function decodeXml(value) {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

export function parseListedKeys(xml) {
  const keys = [];
  for (const match of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) {
    keys.push(decodeXml(match[1] ?? ''));
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const token = xml.match(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/);
  return { keys, token: truncated ? decodeXml(token?.[1] ?? '') : '' };
}

function hmac(key, value) {
  return createHmac('sha256', key).update(value).digest();
}

export function signS3Request({
  method,
  url,
  accessKeyId,
  secretAccessKey,
  region,
  now = new Date(),
}) {
  const amzdate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const datestamp = amzdate.slice(0, 8);
  const scope = `${datestamp}/${region}/s3/aws4_request`;
  const canonicalQuery = [...url.searchParams.entries()]
    .map(([key, value]) => [encodeURIComponent(key), encodeURIComponent(value)])
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const canonicalHeaders = [
    `host:${url.host}`,
    `x-amz-content-sha256:${EMPTY_PAYLOAD_HASH}`,
    `x-amz-date:${amzdate}`,
  ].join('\n');
  const canonical = [
    method,
    url.pathname
      .split('/')
      .map((part) => encodeURIComponent(decodeURIComponent(part)))
      .join('/'),
    canonicalQuery,
    `${canonicalHeaders}\n`,
    'host;x-amz-content-sha256;x-amz-date',
    EMPTY_PAYLOAD_HASH,
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzdate, scope, sha256(canonical)].join('\n');
  const key = hmac(
    hmac(hmac(hmac(`AWS4${secretAccessKey}`, datestamp), region), 's3'),
    'aws4_request',
  );
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`,
    amzdate,
  };
}

async function signedText(input) {
  const signed = signS3Request(input);
  const response = await input.fetchImpl(input.url, {
    method: input.method,
    headers: {
      authorization: signed.authorization,
      'x-amz-content-sha256': EMPTY_PAYLOAD_HASH,
      'x-amz-date': signed.amzdate,
      host: input.url.host,
    },
  });
  if (!response.ok) {
    throw new Error(`Object storage request failed with status ${response.status}`);
  }
  return input.method === 'GET' && input.binary
    ? Buffer.from(await response.arrayBuffer())
    : response.text();
}

export async function collectObjects({
  endpoint,
  bucket,
  region,
  accessKeyId,
  secretAccessKey,
  inventory,
  fetchImpl,
}) {
  const listed = [];
  let token = '';
  do {
    const url = new URL(`${endpoint.replace(/\/$/, '')}/${bucket}`);
    url.searchParams.set('list-type', '2');
    if (token) {
      url.searchParams.set('continuation-token', token);
    }
    const xml = await signedText({
      method: 'GET',
      url,
      accessKeyId,
      secretAccessKey,
      region,
      fetchImpl,
    });
    const page = parseListedKeys(xml);
    listed.push(...page.keys);
    token = page.token;
  } while (token);
  const expected = new Map(inventory.map((item) => [item.key, item.sha256]));
  for (const key of expected.keys()) {
    if (!listed.includes(key)) {
      throw new Error('Object storage is missing a file recorded in PostgreSQL');
    }
  }
  const objects = [];
  for (const key of listed) {
    const url = new URL(
      `${endpoint.replace(/\/$/, '')}/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`,
    );
    const body = await signedText({
      method: 'GET',
      url,
      accessKeyId,
      secretAccessKey,
      region,
      fetchImpl,
      binary: true,
    });
    const digest = sha256(body);
    const recorded = expected.get(key);
    if (expected.has(key) && recorded !== digest) {
      throw new Error('Object storage checksum does not match PostgreSQL');
    }
    objects.push({ key, body, sha256: digest });
  }
  return objects;
}

function setsDirectory(root) {
  return resolve(root, 'sets');
}

function setDirectory(root, id) {
  assertSetId(id);
  const sets = setsDirectory(root);
  const target = resolve(sets, id);
  if (target !== join(sets, id)) {
    throw new Error('Nightly backup path is not allowed');
  }
  return target;
}

function currentId(root) {
  const link = join(root, 'current');
  if (!existsSync(link)) {
    return null;
  }
  const value = readlinkSync(link);
  if (value !== join('sets', basename(value)) && !value.startsWith(`sets${sep}`)) {
    throw new Error('Nightly current link is not allowed');
  }
  const id = basename(value);
  assertSetId(id);
  return id;
}

export function readNightlySet(root, keyFile, id) {
  const secret = readFileSync(resolve(keyFile));
  const encrypted = readFileSync(join(setDirectory(root, id), 'backup.enc'));
  return unbundleBackup(decryptBuffer(encrypted, secret));
}

export function exportNightlySet(root, keyFile, id, destination) {
  const decoded = readNightlySet(root, keyFile, id);
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  chmodSync(destination, 0o700);
  writeMode(join(destination, 'dump.custom'), decoded.dump);
  writeMode(join(destination, 'globals.sql'), decoded.globals);
  const links = [];
  for (const object of decoded.objects) {
    if (object.key.startsWith('/') || object.key.split('/').includes('..')) {
      throw new Error('Restored object key is not allowed');
    }
    const base = resolve(destination, 'objects');
    const target = resolve(base, object.key);
    if (target !== join(base, object.key)) {
      throw new Error('Restored object key is not allowed');
    }
    mkdirSync(resolve(target, '..'), { recursive: true, mode: 0o700 });
    writeMode(target, object.body);
    links.push({ key: object.key, sha256: object.sha256 });
  }
  return { objectCount: decoded.objects.length, links, metadata: decoded.metadata };
}

function fsyncPath(path) {
  const fd = openSync(path, 'r');
  fsyncSync(fd);
  closeSync(fd);
}

function writeMode(path, body) {
  writeFileSync(path, body, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export async function runNightly(input) {
  const root = resolve(input.root);
  const keyPath = resolve(input.keyFile);
  if (keyPath === root || keyPath.startsWith(`${root}${sep}`)) {
    throw new Error('Backup encryption key must not be stored inside the backup directory');
  }
  if (!existsSync(keyPath)) {
    throw new Error('Backup encryption key file is missing or too short');
  }
  const secret = readFileSync(keyPath);
  const required =
    input.dump.length +
    input.globals.length +
    input.objects.reduce((sum, object) => sum + object.body.length, 0);
  assertFreeBytes(
    input.freeBytes ?? availableBytes(rootExists(root)),
    required * 3 + 64 * 1024 * 1024,
  );
  const release = acquireLock(root);
  const id = input.setId ?? minskSetId(input.now);
  removeIncompleteStaging(root);
  const staging = join(root, 'staging', id);
  let promoted = false;
  try {
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    chmodSync(join(root, 'staging'), 0o700);
    chmodSync(staging, 0o700);
    const objects = input.objects;
    const bundle = bundleBackup({
      dump: input.dump,
      globals: input.globals,
      objects,
      metadata: { ...input.metadata, setId: id, timezone: 'Europe/Minsk', redis: 'excluded' },
    });
    const encrypted = encryptBuffer(bundle, secret, input.keyId ?? 'nightly-1');
    const plain = decryptBuffer(encrypted, secret);
    const decoded = unbundleBackup(plain);
    if (!decoded.dump.equals(input.dump) || decoded.objects.length !== objects.length) {
      throw new Error('Encrypted backup does not round-trip');
    }
    const cipherPath = join(staging, 'backup.enc');
    writeMode(cipherPath, encrypted);
    const manifest = {
      version: 1,
      setId: id,
      timezone: 'Europe/Minsk',
      createdAt: (input.now ?? new Date()).toISOString(),
      encryption: 'node-aes-256-gcm',
      keyId: input.keyId ?? 'nightly-1',
      ciphertextSha256: sha256(encrypted),
      dumpSha256: sha256(input.dump),
      globalsSha256: sha256(input.globals),
      objectCount: objects.length,
      sizeBytes: encrypted.length,
      components: ['postgresql', 'postgresql-roles', 'object-storage', 'config-metadata'],
      redis: 'excluded',
      metadata: input.metadata,
    };
    const manifestBody = `${JSON.stringify(manifest, null, 2)}\n`;
    writeMode(join(staging, 'manifest.json'), manifestBody);
    writeMode(
      join(staging, 'SHA256SUMS'),
      `${sha256(encrypted)}  backup.enc\n${sha256(manifestBody)}  manifest.json\n`,
    );
    fsyncPath(cipherPath);
    fsyncPath(join(staging, 'manifest.json'));
    fsyncPath(join(staging, 'SHA256SUMS'));
    fsyncPath(staging);
    mkdirSync(setsDirectory(root), { recursive: true, mode: 0o700 });
    chmodSync(setsDirectory(root), 0o700);
    const published = setDirectory(root, id);
    renameSync(staging, published);
    const previous = currentId(root);
    const temporary = join(root, `.current-${id}`);
    symlinkSync(join('sets', id), temporary);
    renameSync(temporary, join(root, 'current'));
    promoted = true;
    const removed = [];
    if (input.deletePrevious === false) {
      return { id, manifest, removed };
    }
    for (const entry of readdirSync(setsDirectory(root))) {
      if (entry === id || !SET_ID.test(entry)) {
        continue;
      }
      rmSync(setDirectory(root, entry), { recursive: true, force: false });
      removed.push(entry);
    }
    if (previous && previous !== id && !removed.includes(previous)) {
      throw new Error('Previous nightly backup was not removed after promotion');
    }
    return { id, manifest, removed };
  } catch (error) {
    if (!promoted) {
      rmSync(staging, { recursive: true, force: true });
    }
    throw error;
  } finally {
    release();
    rmSync(join(tmpdir(), `sgr-nightly-${id}`), { recursive: true, force: true });
  }
}

function rootExists(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
}

function removeIncompleteStaging(root) {
  const stagingRoot = join(root, 'staging');
  if (!existsSync(stagingRoot)) {
    return;
  }
  for (const entry of readdirSync(stagingRoot)) {
    if (!SET_ID.test(entry)) {
      continue;
    }
    rmSync(join(stagingRoot, entry), { recursive: true, force: false });
  }
}
