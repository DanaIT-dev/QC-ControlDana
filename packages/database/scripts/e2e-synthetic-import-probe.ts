import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONFIRMED_LAST_FIRST_TOKEN_ORDER, personNameWriteFields } from '@sgr-registry/domain';
import { createOwnerPrismaClient, databaseNameOf } from '../src/index';
import { assertConnectedIsolatedDatabase } from '../src/test-database';
import {
  SYNTHETIC_AMBIGUOUS_OBJECT,
  SYNTHETIC_AMBIGUOUS_URL,
  SYNTHETIC_HOLD_URL,
  SYNTHETIC_MULTI_ROOM,
  SYNTHETIC_MULTI_ROOM_EDITED,
  SYNTHETIC_MULTI_URL,
} from '../src/synthetic-legacy-acts';

const repoRoot = resolve(__dirname, '../../..');
const envFile = existsSync(resolve(repoRoot, '.env'))
  ? resolve(repoRoot, '.env')
  : resolve(repoRoot, '.env.example');
loadDotenv({ path: envFile, override: false });

const databaseUrl = process.env.MIGRATION_DATABASE_URL ?? '';

async function open() {
  if (databaseNameOf(databaseUrl) !== 'sgr_registry_e2e') {
    throw new Error('Synthetic import probe refuses a database other than sgr_registry_e2e');
  }
  await assertConnectedIsolatedDatabase(databaseUrl, 'e2e');
  return createOwnerPrismaClient(databaseUrl);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const prisma = await open();
  try {
    if (command === 'emails') {
      const foreign = await prisma.user.findMany({
        where: { NOT: { email: { endsWith: '@example.sgr.local' } } },
        select: { email: true },
      });
      if (foreign.length > 0) {
        throw new Error('E2E database contains an address outside example.sgr.local');
      }
      process.stdout.write(`${JSON.stringify({ foreignRecipients: 0 })}\n`);
      return;
    }
    if (command === 'baseline' || command === 'counts') {
      const [acts, nonImported, audit, lazurny, ambiguousActs, holdActs, ambiguousObject] =
        await Promise.all([
          prisma.act.count(),
          prisma.act.count({ where: { importBatchId: null } }),
          prisma.auditLog.count(),
          prisma.user.count({ where: { fullName: { contains: 'Лазурный' } } }),
          prisma.act.count({ where: { sourceExternalUrl: SYNTHETIC_AMBIGUOUS_URL } }),
          prisma.act.count({ where: { sourceExternalUrl: SYNTHETIC_HOLD_URL } }),
          prisma.propertyObject.count({ where: { name: SYNTHETIC_AMBIGUOUS_OBJECT } }),
        ]);
      process.stdout.write(
        `${JSON.stringify({ acts, nonImported, audit, lazurny, ambiguousActs, holdActs, ambiguousObject })}\n`,
      );
      return;
    }
    if (command === 'ambiguous-users') {
      const names = ['Беркутов Алексей Борисович', 'Беркутов Андрей Борисович'] as const;
      const emails = [
        'synthetic.berkutov.alexey@example.sgr.local',
        'synthetic.berkutov.andrey@example.sgr.local',
      ] as const;
      for (const [index, fullName] of names.entries()) {
        const email = emails[index]!;
        const existing = await prisma.user.findUnique({ where: { email } });
        if (!existing) {
          await prisma.user.create({
            data: {
              ...personNameWriteFields(fullName, CONFIRMED_LAST_FIRST_TOKEN_ORDER),
              email,
              role: 'RESPONSIBLE_ENGINEER',
              status: 'ACTIVE',
            },
          });
        }
      }
      const object = await prisma.propertyObject.findFirst({
        where: { name: SYNTHETIC_AMBIGUOUS_OBJECT },
        select: { id: true },
      });
      if (!object) {
        await prisma.propertyObject.create({ data: { name: SYNTHETIC_AMBIGUOUS_OBJECT } });
      }
      process.stdout.write(
        `${JSON.stringify({ ambiguousUsers: 2, object: SYNTHETIC_AMBIGUOUS_OBJECT })}\n`,
      );
      return;
    }
    if (command === 'edit-location') {
      const updated = await prisma.defectItem.updateMany({
        where: {
          location: SYNTHETIC_MULTI_ROOM,
          act: { sourceExternalUrl: SYNTHETIC_MULTI_URL },
        },
        data: { location: SYNTHETIC_MULTI_ROOM_EDITED },
      });
      if (updated.count !== 1) {
        throw new Error(`Expected to edit one synthetic defect, updated ${updated.count}`);
      }
      process.stdout.write(`${JSON.stringify({ updated: updated.count })}\n`);
      return;
    }
    if (command === 'provenance') {
      const act = await prisma.act.findFirst({
        where: { sourceExternalUrl: SYNTHETIC_MULTI_URL },
        include: { defectItems: { select: { id: true, location: true, sourceRows: true } } },
      });
      if (!act) {
        throw new Error('Synthetic multi-defect act was not found');
      }
      const proposals = await prisma.proposal.count({
        where: { defectItemId: { in: act.defectItems.map((item) => item.id) } },
      });
      const ambiguousActs = await prisma.act.count({
        where: { sourceExternalUrl: SYNTHETIC_AMBIGUOUS_URL },
      });
      const holdActs = await prisma.act.count({ where: { sourceExternalUrl: SYNTHETIC_HOLD_URL } });
      const lazurny = await prisma.user.count({ where: { fullName: { contains: 'Лазурный' } } });
      const object = await prisma.propertyObject.count({
        where: { name: SYNTHETIC_AMBIGUOUS_OBJECT },
      });
      const location = act.defectItems.find(
        (item) =>
          item.location === SYNTHETIC_MULTI_ROOM || item.location === SYNTHETIC_MULTI_ROOM_EDITED,
      )?.location;
      process.stdout.write(
        `${JSON.stringify({
          sourceSystem: act.sourceSystem,
          sourceActNumberRaw: act.sourceActNumberRaw,
          sourceRows: act.sourceRows,
          importBatchId: act.importBatchId,
          defectCount: act.defectItems.length,
          proposals,
          ambiguousActs,
          holdActs,
          lazurny,
          ambiguousObject: object,
          location,
        })}\n`,
      );
      return;
    }
    throw new Error(`Unknown probe command ${command ?? ''}`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'synthetic import probe failed';
  console.error(message);
  process.exit(1);
});
