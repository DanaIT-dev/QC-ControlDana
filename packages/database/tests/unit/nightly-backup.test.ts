import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptFile } from '../../src/backup-archive';
import {
  acquireLock,
  assertFreeBytes,
  collectObjects,
  encryptBuffer,
  minskSetId,
  readNightlySet,
  runNightly,
} from '../../../../infra/backup/nightly-lib.mjs';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'sgr-nightly-'));
  directories.push(root);
  const keyFile = join(root, 'backup.key');
  writeFileSync(keyFile, 'nightly-key-material-not-for-git');
  chmodSync(keyFile, 0o600);
  return { parent: root, backup: join(root, 'nightly'), keyFile };
}

function dump() {
  return Buffer.concat([Buffer.from('PGDMP'), Buffer.from('custom-dump')]);
}

function objects() {
  const body = Buffer.from('act-photo');
  return [
    {
      key: 'acts/photo.jpg',
      body,
      sha256: createHash('sha256').update(body).digest('hex'),
    },
  ];
}

async function backup(
  paths: { backup: string; keyFile: string },
  setId: string,
  extra: Record<string, unknown> = {},
) {
  return runNightly({
    root: paths.backup,
    keyFile: paths.keyFile,
    setId,
    dump: dump(),
    globals: Buffer.from('CREATE ROLE sgr_app;\n'),
    objects: objects(),
    metadata: { database: 'sgr_registry', bucket: 'sgr-attachments' },
    freeBytes: 1024 * 1024 * 1024,
    ...extra,
  });
}

describe('nightly full backup rotation', () => {
  it('uses the Minsk civil time in the set id', () => {
    expect(minskSetId(new Date('2026-12-15T00:00:00.000Z'))).toMatch(/^20261215T030000/);
  });

  it('keeps one verified copy and deletes the previous copy only after the next one is ready', async () => {
    const paths = workspace();
    const first = await backup(paths, '20261215T030000000');
    expect(first.removed).toEqual([]);
    writeFileSync(join(paths.parent, 'sgr-pre-keep.dump'), 'historical');
    writeFileSync(join(paths.backup, 'sets', 'do-not-delete.txt'), 'note');
    const second = await backup(paths, '20261216T030000000');
    expect(second.removed).toEqual(['20261215T030000000']);
    expect(readdirSync(join(paths.backup, 'sets')).sort()).toEqual([
      '20261216T030000000',
      'do-not-delete.txt',
    ]);
    expect(readFileSync(join(paths.parent, 'sgr-pre-keep.dump'), 'utf8')).toBe('historical');
    const restored = readNightlySet(paths.backup, paths.keyFile, '20261216T030000000');
    expect(restored.dump.equals(dump())).toBe(true);
    expect(restored.objects[0]?.body.equals(Buffer.from('act-photo'))).toBe(true);
    expect(restored.metadata.redis).toBe('excluded');
  });

  it('leaves the previous copy in place when the new copy fails', async () => {
    const paths = workspace();
    await backup(paths, '20261215T030000000');
    await expect(
      backup(paths, '20261216T030000000', {
        dump: Buffer.from('not-a-dump'),
        freeBytes: 1024 * 1024 * 1024,
      }),
    ).rejects.toThrow(/custom-format/);
    expect(readdirSync(join(paths.backup, 'sets'))).toEqual(['20261215T030000000']);
    expect(
      readNightlySet(paths.backup, paths.keyFile, '20261215T030000000').dump.equals(dump()),
    ).toBe(true);
  });

  it('rejects a missing key, a wrong key, a damaged archive, and a full disk', async () => {
    const paths = workspace();
    await expect(
      backup(paths, '20261215T030000000', { keyFile: join(paths.parent, 'missing.key') }),
    ).rejects.toThrow(/missing or too short/);
    await expect(backup(paths, '20261215T030000000', { freeBytes: 1024 })).rejects.toThrow(
      /free space/,
    );
    assertFreeBytes(11, 10);
    expect(() => assertFreeBytes(9, 10)).toThrow(/free space/);
    const created = await backup(paths, '20261215T030000000');
    const cipherPath = join(paths.backup, 'sets', created.id, 'backup.enc');
    const cipher = readFileSync(cipherPath);
    cipher[cipher.length - 1] ^= 0xff;
    writeFileSync(cipherPath, cipher);
    expect(() => readNightlySet(paths.backup, paths.keyFile, created.id)).toThrow();
    const encrypted = encryptBuffer(
      Buffer.concat([Buffer.from('PGDMP'), Buffer.from('x')]),
      readFileSync(paths.keyFile),
    );
    const cipherDir = join(paths.parent, 'cipher');
    mkdirSync(cipherDir);
    const cipherFile = join(cipherDir, 'archive.enc');
    const plainFile = join(cipherDir, 'archive.bin');
    writeFileSync(cipherFile, encrypted);
    decryptFile(cipherFile, plainFile, paths.keyFile);
    expect(readFileSync(plainFile).subarray(0, 5).toString()).toBe('PGDMP');
    writeFileSync(join(paths.parent, 'wrong.key'), 'another-backup-key-material');
    expect(() =>
      decryptFile(cipherFile, join(paths.parent, 'wrong.bin'), join(paths.parent, 'wrong.key')),
    ).toThrow();
  });

  it('removes only an interrupted staging directory and keeps the current copy', async () => {
    const paths = workspace();
    await backup(paths, '20261215T030000000');
    const interrupted = join(paths.backup, 'staging', '20261214T030000000');
    mkdirSync(interrupted, { recursive: true });
    writeFileSync(join(interrupted, 'backup.enc'), 'partial');
    await backup(paths, '20261216T030000000');
    expect(readdirSync(join(paths.backup, 'sets'))).toContain('20261216T030000000');
    expect(readdirSync(join(paths.backup, 'staging'))).toEqual([]);
  });

  it('refuses a second run while the lock is held', () => {
    const paths = workspace();
    const release = acquireLock(paths.backup);
    expect(() => acquireLock(paths.backup)).toThrow(/already running/);
    release();
    const again = acquireLock(paths.backup);
    again();
  });

  it('does not replace the current copy when object storage is unavailable', async () => {
    const paths = workspace();
    await backup(paths, '20261215T030000000');
    const body = Buffer.from('act-photo');
    await expect(
      collectObjects({
        endpoint: 'http://object-storage:9000',
        bucket: 'sgr-attachments',
        region: 'us-east-1',
        accessKeyId: 'access',
        secretAccessKey: 'secret-not-logged',
        inventory: [
          { key: 'acts/photo.jpg', sha256: createHash('sha256').update(body).digest('hex') },
        ],
        fetchImpl: async () => {
          throw new Error('storage down');
        },
      }),
    ).rejects.toThrow(/storage down/);
    expect(readNightlySet(paths.backup, paths.keyFile, '20261215T030000000').objects).toHaveLength(
      1,
    );
  });

  it('rejects a listed file whose checksum does not match PostgreSQL', async () => {
    const body = Buffer.from('act-photo');
    await expect(
      collectObjects({
        endpoint: 'http://object-storage:9000',
        bucket: 'sgr-attachments',
        region: 'us-east-1',
        accessKeyId: 'access',
        secretAccessKey: 'secret-not-logged',
        inventory: [{ key: 'acts/photo.jpg', sha256: '0'.repeat(64) }],
        fetchImpl: async (url: URL) => {
          const href = String(url);
          if (href.includes('list-type=2')) {
            return new Response(
              '<ListBucketResult><Contents><Key>acts/photo.jpg</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>',
            );
          }
          return new Response(body);
        },
      }),
    ).rejects.toThrow(/checksum/);
  });
});
