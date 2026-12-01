import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { loadConfig } from '@sgr-registry/config';
import {
  assertSafeTestDatabaseUrl,
  createOwnerPrismaClient,
  upsertUserCredentials,
  type PrismaClient,
} from '@sgr-registry/database';
import {
  CSRF_HEADER_NAME,
  SESSION_COOKIE_NAME,
  CONFIRMED_LAST_FIRST_TOKEN_ORDER,
  calendarDateInTimeZone,
  personNameWriteFields,
} from '@sgr-registry/domain';
import { NotificationDispatcher, OutboxWriter } from '@sgr-registry/jobs';
import Redis from 'ioredis';
import { AppModule } from '../../src/app.module';
import { configureHttpApp } from '../../src/configure-http';
import { hashArgon2id } from '../../src/auth/crypto';
import type { UserRole } from '@sgr-registry/contracts';

const DEMO_PASSWORD = 'Dana-SGR-Demo-2026!';

let app: NestFastifyApplication;
let prisma: PrismaClient;
let redis: Redis;
const createdUserIds: string[] = [];
const createdActIds: string[] = [];
const createdObjectIds: string[] = [];
const createdOrganizationIds: string[] = [];
const createdDefectTypeIds: string[] = [];
const createdImportBatchIds: string[] = [];

interface InjectResponse {
  statusCode: number;
  json: () => unknown;
  cookies: Array<{ name: string; value: string }>;
}

interface Session {
  cookie: string;
  body: { csrfToken: string };
}

interface ActBody {
  id: string;
  version: number;
  status: string;
  issuedOn: string | null;
  officialNumber: string | null;
  createdAt: string;
  startedAt: string | null;
  defectItems: Array<{
    id: string;
    version: number;
    location: string | null;
    status: string;
    plannedDeadline: string | null;
    claimDeadline: string | null;
  }>;
}

interface RegistryBody {
  items: Array<{
    actId: string;
    defectItemId: string | null;
    location: string | null;
    issuedOn: string | null;
  }>;
  totalCount: number;
  actCount: number;
  page: number;
  pageSize: number;
}

async function inject(opts: {
  method: 'GET' | 'POST' | 'PATCH';
  url: string;
  payload?: unknown;
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
}): Promise<InjectResponse> {
  const instance = app.getHttpAdapter().getInstance();
  return instance.inject({
    method: opts.method,
    url: opts.url,
    payload: opts.payload,
    cookies: opts.cookies,
    headers: {
      origin: loadConfig().WEB_ORIGIN,
      'x-request-id': `reported-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      ...(opts.payload !== undefined ? { 'content-type': 'application/json' } : {}),
      ...opts.headers,
    },
  }) as Promise<InjectResponse>;
}

async function createUser(role: UserRole) {
  const email = `reported.${role.toLowerCase()}.${Date.now()}.${Math.random().toString(16).slice(2)}@example.sgr.local`;
  const user = await prisma.user.create({
    data: {
      ...personNameWriteFields(`Проверка ${role}`, CONFIRMED_LAST_FIRST_TOKEN_ORDER),
      email,
      role,
    },
  });
  await upsertUserCredentials(prisma, {
    userId: user.id,
    passwordHash: await hashArgon2id(DEMO_PASSWORD, { memoryCost: 4096, timeCost: 1 }),
  });
  createdUserIds.push(user.id);
  return user;
}

async function login(email: string): Promise<Session> {
  const response = await inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password: DEMO_PASSWORD },
  });
  const body = response.json() as { csrfToken: string };
  const cookie = response.cookies.find((item) => item.name === SESSION_COOKIE_NAME)?.value ?? '';
  return { body, cookie };
}

async function mutate(
  session: Session,
  opts: { method: 'POST' | 'PATCH'; url: string; payload?: unknown },
) {
  return inject({
    method: opts.method,
    url: opts.url,
    payload: opts.payload ?? {},
    cookies: { [SESSION_COOKIE_NAME]: session.cookie },
    headers: {
      [CSRF_HEADER_NAME]: session.body.csrfToken,
      'idempotency-key': `reported-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    },
  });
}

async function read(session: Session, url: string) {
  return inject({
    method: 'GET',
    url,
    cookies: { [SESSION_COOKIE_NAME]: session.cookie },
  });
}

function errorBody(response: InjectResponse): { message?: string; error?: string } {
  return response.json() as { message?: string; error?: string };
}

function errorText(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (current instanceof Error) {
      parts.push(current.message);
      const meta = (current as { meta?: { message?: unknown } }).meta?.message;
      if (typeof meta === 'string') {
        parts.push(meta);
      }
      current = (current as { cause?: unknown }).cause;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return parts.join('\n');
}

async function expectIdentityRejected(query: string, values: unknown[]): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(query, ...values);
    throw new Error('identity update was accepted');
  } catch (error) {
    expect(errorText(error)).toContain(
      'Act official number and form identity cannot be changed after creation',
    );
  }
}

async function createCatalog(suffix: string) {
  const object = await prisma.propertyObject.create({
    data: { name: `Объект проверки ${suffix}`, address: 'Минск' },
  });
  createdObjectIds.push(object.id);
  const customer = await prisma.organization.create({
    data: {
      officialName: `Заказчик проверки ${suffix}`,
      postalAddress: 'addr',
      email: `customer-${suffix}@example.sgr.local`,
      phone: '1',
      contactPerson: 'К',
      roles: { create: [{ role: 'CUSTOMER' }] },
    },
  });
  createdOrganizationIds.push(customer.id);
  const contractor = await prisma.organization.create({
    data: {
      officialName: `Подрядчик проверки ${suffix}`,
      postalAddress: 'addr',
      email: `contractor-${suffix}@example.sgr.local`,
      phone: '2',
      contactPerson: 'П',
      roles: { create: [{ role: 'LIABLE_CONTRACTOR' }] },
    },
  });
  createdOrganizationIds.push(contractor.id);
  const defectType = await prisma.defectType.create({
    data: { code: `RP-${suffix}`, name: `Вид ${suffix}`, sortOrder: 10 },
  });
  createdDefectTypeIds.push(defectType.id);
  return { object, customer, contractor, defectType };
}

async function createAct(session: Session, payload: Record<string, unknown>): Promise<string> {
  const response = await mutate(session, { method: 'POST', url: '/api/acts', payload });
  expect(response.statusCode, JSON.stringify(response.json())).toBe(201);
  const id = (response.json() as { id: string }).id;
  createdActIds.push(id);
  return id;
}

async function actDetail(session: Session, actId: string): Promise<ActBody> {
  const response = await read(session, `/api/acts/${actId}`);
  expect(response.statusCode).toBe(200);
  return response.json() as ActBody;
}

describe('reported act cancellation, date, and room search', () => {
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.REDIS_KEY_PREFIX = 'sgr-test';
    const config = loadConfig();
    const safeDatabase = assertSafeTestDatabaseUrl(config.MIGRATION_DATABASE_URL);
    const databaseName = decodeURIComponent(
      safeDatabase.pathname.replace(/^\//, '').split('/')[0] ?? '',
    );
    if (databaseName === 'sgr_registry' || /prod/i.test(databaseName)) {
      throw new Error(`Refusing reported-defect tests on database "${databaseName}"`);
    }
    prisma = createOwnerPrismaClient(config.MIGRATION_DATABASE_URL);
    redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false, trustProxy: false }),
      { logger: false },
    );
    await configureHttpApp(app, config);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  beforeEach(async () => {
    const keys = await redis.keys('sgr-test:*');
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  });

  afterAll(async () => {
    const actIds = createdActIds.filter((id) => id.length > 0);
    if (actIds.length > 0) {
      await prisma.emailDelivery.deleteMany({
        where: { recipient: { event: { actId: { in: actIds } } } },
      });
      await prisma.notificationRecipient.deleteMany({
        where: { event: { actId: { in: actIds } } },
      });
      await prisma.notificationEvent.deleteMany({ where: { actId: { in: actIds } } });
      await prisma.outboxEvent.deleteMany({
        where: {
          OR: actIds.map((actId) => ({ payload: { path: ['actId'], equals: actId } })),
        },
      });
      await prisma.attachment.deleteMany({ where: { actId: { in: actIds } } });
      await prisma.attachment.deleteMany({ where: { defectItem: { actId: { in: actIds } } } });
      await prisma.defectInspectionAttempt.deleteMany({
        where: { defectItem: { actId: { in: actIds } } },
      });
      await prisma.actClosureRequest.deleteMany({ where: { actId: { in: actIds } } });
      await prisma.slaClock.deleteMany({ where: { defectItem: { actId: { in: actIds } } } });
      await prisma.defectItemEngineer.deleteMany({
        where: { defectItem: { actId: { in: actIds } } },
      });
      await prisma.defectItemLiableOrganization.deleteMany({
        where: { defectItem: { actId: { in: actIds } } },
      });
      await prisma.defectItem.deleteMany({ where: { actId: { in: actIds } } });
      await prisma.act.deleteMany({ where: { id: { in: actIds } } });
    }
    if (createdImportBatchIds.length > 0) {
      await prisma.importBatch.deleteMany({ where: { id: { in: createdImportBatchIds } } });
    }
    if (createdObjectIds.length > 0) {
      await prisma.propertyObjectEngineer.deleteMany({
        where: { propertyObjectId: { in: createdObjectIds } },
      });
      await prisma.propertyObject.deleteMany({ where: { id: { in: createdObjectIds } } });
    }
    if (createdOrganizationIds.length > 0) {
      await prisma.organizationRoleAssignment.deleteMany({
        where: { organizationId: { in: createdOrganizationIds } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: createdOrganizationIds } } });
    }
    if (createdDefectTypeIds.length > 0) {
      await prisma.defectType.deleteMany({ where: { id: { in: createdDefectTypeIds } } });
    }
    if (createdUserIds.length > 0) {
      await prisma.idempotencyRecord.deleteMany({
        where: { actorUserId: { in: createdUserIds } },
      });
      await prisma.user
        .deleteMany({ where: { id: { in: createdUserIds } } })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : '';
          if (!message.includes('audit_logs_actorUserId_fkey')) {
            throw error;
          }
        });
    }
    await app.close();
    await redis.quit();
    await prisma.$disconnect();
  });

  it('cancels an unfinished act without turning the failure into a server error', async () => {
    const admin = await createUser('ADMIN');
    const manager = await createUser('SGR_MANAGER');
    const engineer = await createUser('RESPONSIBLE_ENGINEER');
    const session = await login(admin.email);
    const engineerSession = await login(engineer.email);
    const suffix = Math.random().toString(16).slice(2, 8);
    const { object, customer, contractor, defectType } = await createCatalog(suffix);

    const draftId = await createAct(session, {
      objectId: object.id,
      defectItems: [{ defectTypeId: defectType.id }],
    });
    const draft = await actDetail(session, draftId);
    expect(draft.status).toBe('NEW');
    expect(draft.issuedOn).toBeNull();
    const draftStored = await prisma.act.findUniqueOrThrow({ where: { id: draftId } });
    expect(draftStored.officialNumber).toBeNull();
    expect(draftStored.importBatchId).toBeNull();

    const missingReason = await mutate(session, {
      method: 'POST',
      url: `/api/acts/${draftId}/cancel`,
      payload: { expectedVersion: draft.version, reason: '  ' },
    });
    expect(missingReason.statusCode).toBe(400);
    expect(errorBody(missingReason).message).toBe('Значение обязательно');
    expect((await prisma.act.findUniqueOrThrow({ where: { id: draftId } })).status).toBe('NEW');

    const forbidden = await mutate(engineerSession, {
      method: 'POST',
      url: `/api/acts/${draftId}/cancel`,
      payload: { expectedVersion: draft.version, reason: 'Нет такого права' },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(errorBody(forbidden).message).toBe('Недостаточно прав');
    expect(JSON.stringify(forbidden.json())).not.toMatch(/select|stack|prisma/i);
    expect((await prisma.act.findUniqueOrThrow({ where: { id: draftId } })).status).toBe('NEW');

    await prisma.act.update({ where: { id: draftId }, data: { version: { increment: 1 } } });
    const stale = await mutate(session, {
      method: 'POST',
      url: `/api/acts/${draftId}/cancel`,
      payload: { expectedVersion: draft.version, reason: 'Устаревшая версия' },
    });
    expect(stale.statusCode).toBe(409);
    expect(errorBody(stale).error).toBe('STALE_WRITE');
    expect(errorBody(stale).message).toContain('Обновите данные');
    expect((await prisma.act.findUniqueOrThrow({ where: { id: draftId } })).status).toBe('NEW');

    const currentDraft = await prisma.act.findUniqueOrThrow({ where: { id: draftId } });
    const cancelled = await mutate(session, {
      method: 'POST',
      url: `/api/acts/${draftId}/cancel`,
      payload: { expectedVersion: currentDraft.version, reason: 'Черновик без номера' },
    });
    expect(cancelled.statusCode, JSON.stringify(cancelled.json())).toBe(200);
    const cancelledRow = await prisma.act.findUniqueOrThrow({ where: { id: draftId } });
    expect(cancelledRow.status).toBe('CANCELLED');
    expect(cancelledRow.cancellationReason).toBe('Черновик без номера');
    expect(cancelledRow.cancelledByUserId).toBe(admin.id);
    expect(cancelledRow.cancelledAt).toBeInstanceOf(Date);
    expect(cancelledRow.officialNumber).toBeNull();
    expect(await prisma.defectItem.count({ where: { actId: draftId } })).toBe(1);

    const repeated = await mutate(session, {
      method: 'POST',
      url: `/api/acts/${draftId}/cancel`,
      payload: { expectedVersion: draft.version, reason: 'Повторное нажатие' },
    });
    expect(repeated.statusCode).toBe(200);
    expect(
      await prisma.auditLog.count({ where: { entityId: draftId, action: 'ACT_CANCELLED' } }),
    ).toBe(1);
    expect(
      await prisma.outboxEvent.count({
        where: { type: 'ACT_CANCELLED', payload: { path: ['actId'], equals: draftId } },
      }),
    ).toBe(1);

    const throwingQueue = {
      add: async () => {
        throw new Error('queue unavailable');
      },
    };
    await expect(
      new OutboxWriter(throwingQueue as never).enqueue(['11111111-1111-4111-8111-111111111111']),
    ).resolves.toBeUndefined();

    const progressId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      issuedOn: '2026-03-01',
      defectItems: [{ location: 'Кухня', defectTypeId: defectType.id, claimDetails: 'Трещина' }],
    });
    expect(
      (await mutate(session, { method: 'POST', url: `/api/acts/${progressId}/start` })).statusCode,
    ).toBe(200);
    const progress = await actDetail(session, progressId);
    const progressDefect = progress.defectItems[0]!;
    await prisma.defectItemLiableOrganization.create({
      data: { defectItemId: progressDefect.id, organizationId: contractor.id },
    });
    const submitted = await mutate(session, {
      method: 'POST',
      url: `/api/defects/${progressDefect.id}/submit-for-inspection`,
      payload: { expectedVersion: progressDefect.version, comment: 'Работа сдана' },
    });
    expect(submitted.statusCode).toBe(200);
    const attempt = await prisma.defectInspectionAttempt.findFirstOrThrow({
      where: { defectItemId: progressDefect.id },
    });
    expect(attempt.status).toBe('PENDING');
    const attachment = await prisma.attachment.create({
      data: {
        defectItemId: progressDefect.id,
        originalFilename: 'photo.pdf',
        safeDisplayName: 'photo.pdf',
        bucket: loadConfig().S3_TEST_BUCKET,
        sizeBytes: 32,
        declaredMimeType: 'application/pdf',
        sha256: `sha-${suffix}`,
        category: 'REPAIR_EVIDENCE',
        status: 'READY',
        uploadedById: admin.id,
      },
    });
    const closureRequest = await prisma.actClosureRequest.create({
      data: {
        actId: progressId,
        status: 'PENDING',
        reason: 'Просим закрыть без проверки',
        requestedByUserId: engineer.id,
        requestedByName: 'Инженер',
        requestedAt: new Date(),
      },
    });
    const progressVersion = (await prisma.act.findUniqueOrThrow({ where: { id: progressId } }))
      .version;
    const [firstCancel, secondCancel] = await Promise.all([
      mutate(session, {
        method: 'POST',
        url: `/api/acts/${progressId}/cancel`,
        payload: { expectedVersion: progressVersion, reason: 'Акт в работе отменён' },
      }),
      mutate(session, {
        method: 'POST',
        url: `/api/acts/${progressId}/cancel`,
        payload: { expectedVersion: progressVersion, reason: 'Акт в работе отменён' },
      }),
    ]);
    expect([firstCancel.statusCode, secondCancel.statusCode].sort()).toEqual([200, 200]);
    expect(
      await prisma.auditLog.count({ where: { entityId: progressId, action: 'ACT_CANCELLED' } }),
    ).toBe(1);
    const progressStored = await prisma.act.findUniqueOrThrow({ where: { id: progressId } });
    expect(progressStored.status).toBe('CANCELLED');
    expect(progressStored.cancellationReason).toBe('Акт в работе отменён');
    expect(progressStored.cancelledByUserId).toBe(admin.id);
    const defectAfter = await prisma.defectItem.findUniqueOrThrow({
      where: { id: progressDefect.id },
    });
    expect(defectAfter.status).toBe('PENDING_INSPECTION');
    expect(await prisma.attachment.findUnique({ where: { id: attachment.id } })).not.toBeNull();
    expect(
      (await prisma.defectInspectionAttempt.findUniqueOrThrow({ where: { id: attempt.id } }))
        .status,
    ).toBe('PENDING');
    expect(
      (await prisma.actClosureRequest.findUniqueOrThrow({ where: { id: closureRequest.id } }))
        .status,
    ).toBe('OBSOLETE');
    const decision = await mutate(session, {
      method: 'POST',
      url: `/api/acts/${progressId}/close-without-inspection/decisions`,
      payload: {
        requestId: closureRequest.id,
        expectedVersion: progressStored.version,
        defectFingerprint: '0',
        decision: 'APPROVE',
      },
    });
    expect(decision.statusCode).toBeGreaterThanOrEqual(400);
    expect(decision.statusCode).toBeLessThan(500);
    expect((await prisma.act.findUniqueOrThrow({ where: { id: progressId } })).status).toBe(
      'CANCELLED',
    );
    expect(
      (await prisma.act.findUniqueOrThrow({ where: { id: progressId } })).closureMethod,
    ).toBeNull();
    const accepted = await mutate(session, {
      method: 'POST',
      url: `/api/defects/${progressDefect.id}/accept-repair`,
      payload: { expectedVersion: defectAfter.version },
    });
    expect(accepted.statusCode).toBe(409);
    expect(errorBody(accepted).message).toContain('аннулированному акту');
    expect(
      (await prisma.defectItem.findUniqueOrThrow({ where: { id: progressDefect.id } })).status,
    ).toBe('PENDING_INSPECTION');

    const outbox = await prisma.outboxEvent.findFirst({
      where: { type: 'ACT_CANCELLED', payload: { path: ['actId'], equals: progressId } },
    });
    expect(outbox).not.toBeNull();
    const dispatcher = new NotificationDispatcher(prisma, { add: async () => undefined } as never);
    await dispatcher.dispatch(outbox!.id);
    const delivery = await prisma.emailDelivery.findFirst({
      where: { recipient: { event: { actId: progressId, type: 'ACT_CANCELLED' } } },
    });
    if (delivery) {
      try {
        await dispatcher.deliver(delivery.id);
      } catch {
        // A retryable SMTP failure must not restore the act.
      }
    }
    expect((await prisma.act.findUniqueOrThrow({ where: { id: progressId } })).status).toBe(
      'CANCELLED',
    );
    expect(manager.id).not.toBe(admin.id);

    const slaOutbox = await prisma.outboxEvent.create({
      data: {
        type: 'SLA_OVERDUE',
        payload: {
          type: 'SLA_OVERDUE',
          occurrenceBase: `sla-${progressDefect.id}`,
          actId: progressId,
          defectItemId: progressDefect.id,
          body: 'Срок истёк',
          automatic: true,
        },
      },
    });
    const noticesBefore = await prisma.notificationEvent.count({
      where: { defectItemId: progressDefect.id, type: 'SLA_OVERDUE' },
    });
    await dispatcher.dispatch(slaOutbox.id);
    expect(
      await prisma.notificationEvent.count({
        where: { defectItemId: progressDefect.id, type: 'SLA_OVERDUE' },
      }),
    ).toBe(noticesBefore);
    expect(
      (await prisma.outboxEvent.findUniqueOrThrow({ where: { id: slaOutbox.id } })).status,
    ).toBe('PROCESSED');
    expect(
      await prisma.defectItem.count({
        where: {
          id: progressDefect.id,
          status: { in: ['IN_PROGRESS', 'PENDING_INSPECTION'] },
          act: {
            status: { notIn: ['CANCELLED', 'IMPORTED_UNSPECIFIED'] },
            startedAt: { not: null },
          },
        },
      }),
    ).toBe(0);

    const batch = await prisma.importBatch.create({
      data: {
        sourceSystem: 'excel',
        sourceFileName: `import-${suffix}.xlsx`,
        sourceFileSha256: 'c'.repeat(64),
        sourceSheet: 'Лист',
        environment: 'test',
        databaseName: 'sgr_registry_test',
        status: 'COMPLETED',
        startedAt: new Date(),
      },
    });
    createdImportBatchIds.push(batch.id);
    const importedId = await createAct(session, {
      objectId: object.id,
      defectItems: [{ location: 'Подвал', defectTypeId: defectType.id }],
    });
    await prisma.act.update({
      where: { id: importedId },
      data: {
        importBatchId: batch.id,
        sourceSystem: 'excel',
        sourceImportKey: `import-${suffix}`,
        sourceActNumberRaw: 'SRC-1',
        importedAt: new Date('2024-01-01T00:00:00.000Z'),
      },
    });
    const importedVersion = (await prisma.act.findUniqueOrThrow({ where: { id: importedId } }))
      .version;
    const importedCancel = await mutate(session, {
      method: 'POST',
      url: `/api/acts/${importedId}/cancel`,
      payload: { expectedVersion: importedVersion, reason: 'Импортированный черновик' },
    });
    expect(importedCancel.statusCode, JSON.stringify(importedCancel.json())).toBe(200);
    const importedStored = await prisma.act.findUniqueOrThrow({ where: { id: importedId } });
    expect(importedStored.status).toBe('CANCELLED');
    expect(importedStored.importBatchId).toBe(batch.id);
    expect(importedStored.sourceImportKey).toBe(`import-${suffix}`);
    expect(importedStored.sourceActNumberRaw).toBe('SRC-1');

    const completedId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      issuedOn: '2026-03-02',
      defectItems: [{ location: 'Холл', defectTypeId: defectType.id, claimDetails: 'Скол' }],
    });
    expect(
      (await mutate(session, { method: 'POST', url: `/api/acts/${completedId}/start` })).statusCode,
    ).toBe(200);
    const completed = await actDetail(session, completedId);
    expect(
      (
        await mutate(session, {
          method: 'POST',
          url: `/api/defects/${completed.defectItems[0]!.id}/complete`,
          payload: { expectedVersion: completed.defectItems[0]!.version },
        })
      ).statusCode,
    ).toBe(200);
    const completedVersion = (await prisma.act.findUniqueOrThrow({ where: { id: completedId } }))
      .version;
    const refused = await mutate(session, {
      method: 'POST',
      url: `/api/acts/${completedId}/cancel`,
      payload: { expectedVersion: completedVersion, reason: 'Поздняя отмена' },
    });
    expect(refused.statusCode).toBe(409);
    expect(errorBody(refused).message).toBe('Завершённый акт нельзя аннулировать');
    expect((await prisma.act.findUniqueOrThrow({ where: { id: completedId } })).status).toBe(
      'COMPLETED',
    );

    const rollbackId = await createAct(session, {
      defectItems: [{ defectTypeId: defectType.id }],
    });
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.act.update({
          where: { id: rollbackId },
          data: {
            status: 'CANCELLED',
            cancellationReason: 'Этот текст не должен сохраниться',
            cancelledAt: new Date(),
          },
        });
        throw new Error('rollback-marker');
      }),
    ).rejects.toThrow('rollback-marker');
    const rolledBack = await prisma.act.findUniqueOrThrow({ where: { id: rollbackId } });
    expect(rolledBack.status).toBe('NEW');
    expect(rolledBack.cancellationReason).toBeNull();
    expect(rolledBack.cancelledAt).toBeNull();
  });

  it('saves an act date that was omitted at creation and keeps the calendar day', async () => {
    const admin = await createUser('ADMIN');
    const session = await login(admin.email);
    const suffix = Math.random().toString(16).slice(2, 8);
    const { object, customer, defectType } = await createCatalog(`date-${suffix}`);
    const actId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      defectItems: [
        {
          location: 'кв. 224',
          defectTypeId: defectType.id,
          plannedDeadline: '2026-05-01',
        },
      ],
    });
    const created = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    expect(created.issuedOn).toBeNull();
    expect(created.officialNumber).toBeNull();
    expect(created.year).toBeNull();
    expect(created.sequence).toBeNull();
    const createdAt = created.createdAt;

    const saved = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: { expectedVersion: created.version, issuedOn: '2026-12-01' },
    });
    expect(saved.statusCode, JSON.stringify(saved.json())).toBe(200);
    const stored = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    expect(stored.issuedOn?.toISOString()).toBe('2026-12-01T12:00:00.000Z');
    expect(calendarDateInTimeZone(stored.issuedOn!, 'Europe/Minsk')).toBe('2026-12-01');
    expect(calendarDateInTimeZone(stored.issuedOn!, 'America/Los_Angeles')).toBe('2026-12-01');
    expect(stored.createdAt.toISOString()).toBe(createdAt.toISOString());
    expect(stored.startedAt).toBeNull();
    expect(stored.officialNumber).not.toBeNull();
    const allocatedNumber = stored.officialNumber;
    const allocatedYear = stored.year;
    const allocatedSequence = stored.sequence;
    const detail = await actDetail(session, actId);
    expect(detail.issuedOn).toBe('2026-12-01');
    expect(detail.defectItems[0]?.location).toBe('кв. 224');
    expect(detail.defectItems[0]?.plannedDeadline).toBe('2026-05-01');
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: actId, action: 'ACT_HEADER_UPDATED' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(JSON.stringify(audit.oldValue)).toContain('"issuedOn":null');
    expect(JSON.stringify(audit.newValue)).toContain('2026-12-01');
    expect(
      await prisma.notificationEvent.count({
        where: { actId, type: { startsWith: 'SLA_' } },
      }),
    ).toBe(0);

    const unchanged = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: { expectedVersion: stored.version },
    });
    expect(unchanged.statusCode).toBe(200);
    expect((await actDetail(session, actId)).issuedOn).toBe('2026-12-01');

    const changed = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: { expectedVersion: stored.version, issuedOn: '2026-11-15' },
    });
    expect(changed.statusCode).toBe(200);
    const renumbered = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    expect(calendarDateInTimeZone(renumbered.issuedOn!, 'Europe/Minsk')).toBe('2026-11-15');
    expect(renumbered.officialNumber).toBe(allocatedNumber);
    expect(renumbered.year).toBe(allocatedYear);
    expect(renumbered.sequence).toBe(allocatedSequence);
    expect(renumbered.startedAt).toBeNull();
    expect(renumbered.createdAt.toISOString()).toBe(createdAt.toISOString());

    const invalid = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: { expectedVersion: renumbered.version, issuedOn: '2026-02-31' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(errorBody(invalid).message).toContain('Некорректная дата');
    expect(
      calendarDateInTimeZone(
        (await prisma.act.findUniqueOrThrow({ where: { id: actId } })).issuedOn!,
        'Europe/Minsk',
      ),
    ).toBe('2026-11-15');

    const cleared = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: { expectedVersion: renumbered.version, issuedOn: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect((await prisma.act.findUniqueOrThrow({ where: { id: actId } })).issuedOn).toBeNull();
    expect((await actDetail(session, actId)).issuedOn).toBeNull();

    const restored = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: {
        expectedVersion: (await prisma.act.findUniqueOrThrow({ where: { id: actId } })).version,
        issuedOn: '2026-12-01',
      },
    });
    expect(restored.statusCode).toBe(200);
    const startedResponse = await mutate(session, {
      method: 'POST',
      url: `/api/acts/${actId}/start`,
    });
    expect(startedResponse.statusCode, JSON.stringify(startedResponse.json())).toBe(200);
    const started = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    const deadlineBefore = (await prisma.defectItem.findFirstOrThrow({ where: { actId } }))
      .plannedDeadline;
    const clearAfterStart = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: { expectedVersion: started.version, issuedOn: null },
    });
    expect(clearAfterStart.statusCode).toBe(400);
    const moved = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: { expectedVersion: started.version, issuedOn: '2024-01-10' },
    });
    expect(moved.statusCode).toBe(200);
    const afterMove = await prisma.act.findUniqueOrThrow({ where: { id: actId } });
    expect(calendarDateInTimeZone(afterMove.issuedOn!, 'Europe/Minsk')).toBe('2024-01-10');
    expect(afterMove.startedAt?.toISOString()).toBe(started.startedAt?.toISOString());
    expect(afterMove.createdAt.toISOString()).toBe(createdAt.toISOString());
    expect(
      (
        await prisma.defectItem.findFirstOrThrow({ where: { actId } })
      ).plannedDeadline?.toISOString(),
    ).toBe(deadlineBefore?.toISOString());
    const staleDate = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${actId}/header`,
      payload: { expectedVersion: started.version, issuedOn: '2025-01-01' },
    });
    expect(staleDate.statusCode).toBe(409);
    expect(errorBody(staleDate).error).toBe('STALE_WRITE');
    expect(
      calendarDateInTimeZone(
        (await prisma.act.findUniqueOrThrow({ where: { id: actId } })).issuedOn!,
        'Europe/Minsk',
      ),
    ).toBe('2024-01-10');

    const batch = await prisma.importBatch.create({
      data: {
        sourceSystem: 'excel',
        sourceFileName: `date-${suffix}.xlsx`,
        sourceFileSha256: 'd'.repeat(64),
        sourceSheet: 'Лист',
        environment: 'test',
        databaseName: 'sgr_registry_test',
        status: 'COMPLETED',
        startedAt: new Date(),
      },
    });
    createdImportBatchIds.push(batch.id);
    const importedKey = `date-import-${suffix}`;
    const imported = await prisma.act.create({
      data: {
        formCode: 'S1',
        year: 2024,
        sequence: 1_000_000_000 + Math.floor(Math.random() * 1_000_000_000),
        objectId: object.id,
        customerOrganizationId: customer.id,
        createdById: admin.id,
        status: 'NEW',
        importBatchId: batch.id,
        sourceSystem: 'excel',
        sourceImportKey: importedKey,
        sourceActNumberRaw: 'SRC-224',
        sourceFileName: `date-${suffix}.xlsx`,
        importedAt: new Date('2024-04-01T00:00:00.000Z'),
        defectItems: {
          create: [{ location: 'Архив', defectTypeId: defectType.id, status: 'IN_PROGRESS' }],
        },
      },
    });
    const importedId = imported.id;
    createdActIds.push(importedId);
    const importedBefore = await prisma.act.findUniqueOrThrow({ where: { id: importedId } });
    const importedSave = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${importedId}/header`,
      payload: { expectedVersion: importedBefore.version, issuedOn: '2024-04-13' },
    });
    expect(importedSave.statusCode, JSON.stringify(importedSave.json())).toBe(200);
    const importedAfter = await prisma.act.findUniqueOrThrow({ where: { id: importedId } });
    expect(calendarDateInTimeZone(importedAfter.issuedOn!, 'Europe/Minsk')).toBe('2024-04-13');
    expect(importedAfter.officialNumber).toBeNull();
    expect(importedAfter.year).toBe(importedBefore.year);
    expect(importedAfter.sequence).toBe(importedBefore.sequence);
    expect(importedAfter.sourceImportKey).toBe(importedKey);
    expect(importedAfter.sourceActNumberRaw).toBe('SRC-224');
    expect(importedAfter.importBatchId).toBe(batch.id);
    expect(importedAfter.importedAt?.toISOString()).toBe(importedBefore.importedAt?.toISOString());

    const olderId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      issuedOn: '2020-01-15',
      defectItems: [{ location: `порядок ${suffix}`, defectTypeId: defectType.id }],
    });
    const newerId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      issuedOn: '2026-12-01',
      defectItems: [{ location: `порядок ${suffix}`, defectTypeId: defectType.id }],
    });
    const listed = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent(`порядок ${suffix}`)}&pageSize=25`,
      )
    ).json() as RegistryBody;
    const orderedIds = listed.items.map((item) => item.actId);
    expect(orderedIds.indexOf(newerId)).toBeGreaterThanOrEqual(0);
    expect(orderedIds.indexOf(newerId)).toBeLessThan(orderedIds.indexOf(olderId));
    expect(listed.items.find((item) => item.actId === newerId)?.issuedOn).toBe('2026-12-01');
    expect(listed.totalCount).toBe(listed.items.length);
  });

  it('assigns the first act number once and rejects later identity changes', async () => {
    const admin = await createUser('ADMIN');
    const session = await login(admin.email);
    const suffix = Math.random().toString(16).slice(2, 8);
    const { object, customer, defectType } = await createCatalog(`number-${suffix}`);
    const leftId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      defectItems: [{ location: `номер-а ${suffix}`, defectTypeId: defectType.id }],
    });
    const rightId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      defectItems: [{ location: `номер-б ${suffix}`, defectTypeId: defectType.id }],
    });
    const [leftBefore, rightBefore] = await Promise.all([
      prisma.act.findUniqueOrThrow({ where: { id: leftId } }),
      prisma.act.findUniqueOrThrow({ where: { id: rightId } }),
    ]);
    expect(leftBefore.officialNumber).toBeNull();
    expect(rightBefore.officialNumber).toBeNull();
    const [leftSave, rightSave] = await Promise.all([
      mutate(session, {
        method: 'PATCH',
        url: `/api/acts/${leftId}/header`,
        payload: { expectedVersion: leftBefore.version, issuedOn: '2026-07-01' },
      }),
      mutate(session, {
        method: 'PATCH',
        url: `/api/acts/${rightId}/header`,
        payload: { expectedVersion: rightBefore.version, issuedOn: '2026-07-01' },
      }),
    ]);
    expect(leftSave.statusCode, JSON.stringify(leftSave.json())).toBe(200);
    expect(rightSave.statusCode, JSON.stringify(rightSave.json())).toBe(200);
    const [leftStored, rightStored] = await Promise.all([
      prisma.act.findUniqueOrThrow({ where: { id: leftId } }),
      prisma.act.findUniqueOrThrow({ where: { id: rightId } }),
    ]);
    expect(leftStored.officialNumber).toBeTruthy();
    expect(rightStored.officialNumber).toBeTruthy();
    expect(leftStored.officialNumber).not.toBe(rightStored.officialNumber);
    expect(leftStored.year).toBe(rightStored.year);
    expect(leftStored.sequence).not.toBe(rightStored.sequence);
    expect(
      await prisma.act.count({
        where: {
          formCode: leftStored.formCode,
          year: leftStored.year,
          sequence: leftStored.sequence,
        },
      }),
    ).toBe(1);

    const freshId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      defectItems: [{ location: `номер-гонка ${suffix}`, defectTypeId: defectType.id }],
    });
    const freshBefore = await prisma.act.findUniqueOrThrow({ where: { id: freshId } });
    const [firstAssign, secondAssign] = await Promise.all([
      mutate(session, {
        method: 'PATCH',
        url: `/api/acts/${freshId}/header`,
        payload: { expectedVersion: freshBefore.version, issuedOn: '2026-07-15' },
      }),
      mutate(session, {
        method: 'PATCH',
        url: `/api/acts/${freshId}/header`,
        payload: { expectedVersion: freshBefore.version, issuedOn: '2026-07-15' },
      }),
    ]);
    expect([firstAssign.statusCode, secondAssign.statusCode].sort()).toEqual([200, 409]);
    const assignConflict = firstAssign.statusCode === 409 ? firstAssign : secondAssign;
    expect(errorBody(assignConflict).error).toBe('STALE_WRITE');
    const freshlyNumbered = await prisma.act.findUniqueOrThrow({ where: { id: freshId } });
    expect(freshlyNumbered.officialNumber).toBeTruthy();
    expect(freshlyNumbered.version).toBe(freshBefore.version + 1);
    expect(
      await prisma.act.count({
        where: { officialNumber: freshlyNumbered.officialNumber },
      }),
    ).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { entityId: freshId, action: 'ACT_HEADER_UPDATED' },
      }),
    ).toBe(1);

    const repeat = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${leftId}/header`,
      payload: { expectedVersion: leftStored.version, issuedOn: '2026-07-01' },
    });
    expect(repeat.statusCode).toBe(200);
    const repeated = await prisma.act.findUniqueOrThrow({ where: { id: leftId } });
    expect(repeated.officialNumber).toBe(leftStored.officialNumber);
    expect(repeated.year).toBe(leftStored.year);
    expect(repeated.sequence).toBe(leftStored.sequence);
    expect(repeated.version).toBe(leftStored.version);

    const contested = await prisma.act.findUniqueOrThrow({ where: { id: rightId } });
    const [firstRace, secondRace] = await Promise.all([
      mutate(session, {
        method: 'PATCH',
        url: `/api/acts/${rightId}/header`,
        payload: { expectedVersion: contested.version, issuedOn: '2026-08-01' },
      }),
      mutate(session, {
        method: 'PATCH',
        url: `/api/acts/${rightId}/header`,
        payload: { expectedVersion: contested.version, issuedOn: '2026-08-01' },
      }),
    ]);
    const raceCodes = [firstRace.statusCode, secondRace.statusCode].sort();
    expect(raceCodes).toEqual([200, 409]);
    const conflict = firstRace.statusCode === 409 ? firstRace : secondRace;
    expect(errorBody(conflict).error).toBe('STALE_WRITE');
    const raced = await prisma.act.findUniqueOrThrow({ where: { id: rightId } });
    expect(raced.officialNumber).toBe(rightStored.officialNumber);
    expect(raced.year).toBe(rightStored.year);
    expect(raced.sequence).toBe(rightStored.sequence);
    expect(raced.version).toBe(contested.version + 1);
    expect(calendarDateInTimeZone(raced.issuedOn!, 'Europe/Minsk')).toBe('2026-08-01');

    const beforeRejectedRewrite = {
      officialNumber: raced.officialNumber,
      year: raced.year,
      sequence: raced.sequence,
      formCode: raced.formCode,
      issuedOn: raced.issuedOn,
    };
    await expectIdentityRejected(
      `UPDATE public.acts SET "officialNumber" = $1 WHERE id = $2::uuid`,
      [`${raced.officialNumber}-changed`, rightId],
    );
    await expectIdentityRejected(
      `UPDATE public.acts SET year = $1, sequence = $2 WHERE id = $3::uuid`,
      [(raced.year ?? 0) + 1, (raced.sequence ?? 0) + 1, rightId],
    );
    await expectIdentityRejected(`UPDATE public.acts SET "formCode" = 'S23' WHERE id = $1::uuid`, [
      rightId,
    ]);
    const protectedRow = await prisma.act.findUniqueOrThrow({ where: { id: rightId } });
    expect(protectedRow.officialNumber).toBe(beforeRejectedRewrite.officialNumber);
    expect(protectedRow.year).toBe(beforeRejectedRewrite.year);
    expect(protectedRow.sequence).toBe(beforeRejectedRewrite.sequence);
    expect(protectedRow.formCode).toBe(beforeRejectedRewrite.formCode);
    expect(protectedRow.issuedOn?.toISOString()).toBe(
      beforeRejectedRewrite.issuedOn?.toISOString(),
    );

    const partialId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      defectItems: [{ location: `номер-частичный ${suffix}`, defectTypeId: defectType.id }],
    });
    const partialBefore = await prisma.act.findUniqueOrThrow({ where: { id: partialId } });
    await expectIdentityRejected(`UPDATE public.acts SET year = 1801 WHERE id = $1::uuid`, [
      partialId,
    ]);
    await expectIdentityRejected(
      `UPDATE public.acts SET "officialNumber" = $1 WHERE id = $2::uuid`,
      [`partial-${suffix}`, partialId],
    );
    await expectIdentityRejected(
      `UPDATE public.acts SET year = 1801, sequence = $1 WHERE id = $2::uuid`,
      [910_000_000 + Math.floor(Math.random() * 1_000_000), partialId],
    );
    const partialUntouched = await prisma.act.findUniqueOrThrow({ where: { id: partialId } });
    expect(partialUntouched.officialNumber).toBeNull();
    expect(partialUntouched.year).toBeNull();
    expect(partialUntouched.sequence).toBeNull();
    expect(partialUntouched.issuedOn).toBeNull();
    expect(partialUntouched.version).toBe(partialBefore.version);

    const issuedBeforeFailure = partialUntouched.issuedOn;
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `UPDATE public.acts SET "issuedOn" = $1 WHERE id = $2::uuid`,
          new Date('2026-09-01T12:00:00.000Z'),
          partialId,
        );
        throw new Error('rollback-marker');
      }),
    ).rejects.toThrow('rollback-marker');
    const rolledBack = await prisma.act.findUniqueOrThrow({ where: { id: partialId } });
    expect(rolledBack.issuedOn).toBe(issuedBeforeFailure);
    expect(rolledBack.officialNumber).toBeNull();

    const directSequence = 1_700_000_000 + Math.floor(Math.random() * 10_000_000);
    const assigned = await prisma.$executeRawUnsafe(
      `UPDATE public.acts
       SET "officialNumber" = $1, year = 1801, sequence = $2
       WHERE id = $3::uuid
         AND "officialNumber" IS NULL
         AND year IS NULL
         AND sequence IS NULL`,
      `S1-1801-${directSequence}`,
      directSequence,
      partialId,
    );
    expect(assigned).toBe(1);
    await expectIdentityRejected(`UPDATE public.acts SET sequence = $1 WHERE id = $2::uuid`, [
      directSequence + 1,
      partialId,
    ]);
    const directlyAssigned = await prisma.act.findUniqueOrThrow({ where: { id: partialId } });
    expect(directlyAssigned.officialNumber).toBe(`S1-1801-${directSequence}`);
    expect(directlyAssigned.year).toBe(1801);
    expect(directlyAssigned.sequence).toBe(directSequence);

    const batch = await prisma.importBatch.create({
      data: {
        sourceSystem: 'excel',
        sourceFileName: `number-${suffix}.xlsx`,
        sourceFileSha256: 'e'.repeat(64),
        sourceSheet: 'Лист',
        environment: 'test',
        databaseName: 'sgr_registry_test',
        status: 'COMPLETED',
        startedAt: new Date(),
      },
    });
    createdImportBatchIds.push(batch.id);
    const importedSequence = 1_800_000_000 + Math.floor(Math.random() * 10_000_000);
    const importedKey = `number-import-${suffix}`;
    const importedNumber = `S1-1991-${importedSequence}`;
    const imported = await prisma.act.create({
      data: {
        formCode: 'S1',
        year: 1991,
        sequence: importedSequence,
        officialNumber: importedNumber,
        objectId: object.id,
        customerOrganizationId: customer.id,
        createdById: admin.id,
        status: 'NEW',
        importBatchId: batch.id,
        sourceSystem: 'excel',
        sourceImportKey: importedKey,
        sourceActNumberRaw: 'SRC-NUMBER',
        sourceFileName: `number-${suffix}.xlsx`,
        importedAt: new Date('2024-04-01T00:00:00.000Z'),
        defectItems: {
          create: [
            { location: `импорт ${suffix}`, defectTypeId: defectType.id, status: 'IN_PROGRESS' },
          ],
        },
      },
    });
    createdActIds.push(imported.id);
    const importedSave = await mutate(session, {
      method: 'PATCH',
      url: `/api/acts/${imported.id}/header`,
      payload: { expectedVersion: imported.version, issuedOn: '2024-05-02' },
    });
    expect(importedSave.statusCode, JSON.stringify(importedSave.json())).toBe(200);
    await expectIdentityRejected(
      `UPDATE public.acts SET "officialNumber" = $1 WHERE id = $2::uuid`,
      [`${importedNumber}-rewritten`, imported.id],
    );
    const importedAfter = await prisma.act.findUniqueOrThrow({ where: { id: imported.id } });
    expect(importedAfter.officialNumber).toBe(importedNumber);
    expect(importedAfter.year).toBe(1991);
    expect(importedAfter.sequence).toBe(importedSequence);
    expect(importedAfter.sourceImportKey).toBe(importedKey);
    expect(importedAfter.sourceActNumberRaw).toBe('SRC-NUMBER');
    expect(importedAfter.importBatchId).toBe(batch.id);
    expect(calendarDateInTimeZone(importedAfter.issuedOn!, 'Europe/Minsk')).toBe('2024-05-02');
  });

  it('filters the registry by room before pagination without widening access', async () => {
    const admin = await createUser('ADMIN');
    const outsider = await createUser('RESPONSIBLE_ENGINEER');
    const session = await login(admin.email);
    const outsiderSession = await login(outsider.email);
    const suffix = Math.random().toString(16).slice(2, 8);
    const { object, customer, defectType } = await createCatalog(`room-${suffix}`);
    const other = await prisma.propertyObject.create({
      data: { name: `Другой объект ${suffix}`, address: 'Минск' },
    });
    createdObjectIds.push(other.id);
    const actId = await createAct(session, {
      formCode: 'S1',
      objectId: object.id,
      customerOrganizationId: customer.id,
      issuedOn: '2026-06-01',
      defectItems: [
        { location: '224', defectTypeId: defectType.id },
        { location: 'Квартира 224', defectTypeId: defectType.id },
        { location: 'кв. 224', defectTypeId: defectType.id },
        { location: 'ПОДВАЛ', defectTypeId: defectType.id },
        { location: 'Ёлка', defectTypeId: defectType.id },
        { location: '100%', defectTypeId: defectType.id },
        { location: 'a_b', defectTypeId: defectType.id },
        { defectTypeId: defectType.id, claimDetails: 'Без помещения' },
        { location: 'кухня', defectTypeId: defectType.id },
      ],
    });
    const otherId = await createAct(session, {
      objectId: other.id,
      defectItems: [{ location: 'Квартира 224', defectTypeId: defectType.id }],
    });
    await createAct(session, { objectId: object.id });

    const byNumberResponse = await read(
      session,
      `/api/registry/defects?location=224&objectIds=${object.id}&pageSize=25`,
    );
    expect(byNumberResponse.statusCode, JSON.stringify(byNumberResponse.json())).toBe(200);
    const byNumber = byNumberResponse.json() as RegistryBody;
    expect(byNumber.totalCount).toBe(3);
    expect(byNumber.actCount).toBe(1);
    expect(byNumber.items.map((item) => item.location).sort()).toEqual([
      '224',
      'Квартира 224',
      'кв. 224',
    ]);
    expect(byNumber.items.every((item) => item.actId === actId)).toBe(true);
    expect(byNumber.items.some((item) => item.location === 'кухня')).toBe(false);

    const summary = (
      await read(session, `/api/registry/summary?location=224&objectIds=${object.id}`)
    ).json() as { total: number; actCount: number };
    expect(summary.total).toBe(3);
    expect(summary.actCount).toBe(1);

    const folded = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent('  подвал  ')}&objectIds=${object.id}`,
      )
    ).json() as RegistryBody;
    expect(folded.items.map((item) => item.location)).toEqual(['ПОДВАЛ']);
    const yo = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent('елка')}&objectIds=${object.id}`,
      )
    ).json() as RegistryBody;
    expect(yo.items.map((item) => item.location)).toEqual(['Ёлка']);

    const percent = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent('100%')}&objectIds=${object.id}`,
      )
    ).json() as RegistryBody;
    expect(percent.totalCount).toBe(1);
    expect(percent.items[0]?.location).toBe('100%');
    const underscore = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent('a_b')}&objectIds=${object.id}`,
      )
    ).json() as RegistryBody;
    expect(underscore.items.map((item) => item.location)).toEqual(['a_b']);
    const onlyPercent = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent('%')}&objectIds=${object.id}`,
      )
    ).json() as RegistryBody;
    expect(onlyPercent.items.map((item) => item.location)).toEqual(['100%']);
    const onlyUnderscore = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent('_')}&objectIds=${object.id}`,
      )
    ).json() as RegistryBody;
    expect(onlyUnderscore.items.map((item) => item.location)).toEqual(['a_b']);

    const otherObject = (
      await read(session, `/api/registry/defects?location=224&objectIds=${other.id}`)
    ).json() as RegistryBody;
    expect(otherObject.items.map((item) => item.actId)).toEqual([otherId]);

    const outsiderList = (
      await read(outsiderSession, `/api/registry/defects?location=224&objectIds=${object.id}`)
    ).json() as RegistryBody;
    expect(outsiderList.totalCount).toBe(0);
    expect(outsiderList.items).toEqual([]);
    expect((await read(outsiderSession, `/api/acts/${actId}`)).statusCode).toBe(404);

    const token = `этаж ${suffix}`;
    const pageActId = await createAct(session, {
      objectId: object.id,
      customerOrganizationId: customer.id,
      defectItems: Array.from({ length: 26 }, (_, index) => ({
        location: `${token} ${index}`,
        defectTypeId: defectType.id,
      })),
    });
    const pageOne = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent(token)}&pageSize=25&page=1`,
      )
    ).json() as RegistryBody;
    const pageTwo = (
      await read(
        session,
        `/api/registry/defects?location=${encodeURIComponent(token)}&pageSize=25&page=2`,
      )
    ).json() as RegistryBody;
    expect(pageOne.totalCount).toBe(26);
    expect(pageOne.actCount).toBe(1);
    expect(pageOne.items).toHaveLength(25);
    expect(pageTwo.totalCount).toBe(26);
    expect(pageTwo.items).toHaveLength(1);
    expect(pageTwo.items[0]?.actId).toBe(pageActId);
    const pageSummary = (
      await read(session, `/api/registry/summary?location=${encodeURIComponent(token)}`)
    ).json() as { total: number; actCount: number };
    expect(pageSummary.total).toBe(26);
    expect(pageSummary.actCount).toBe(1);
    expect(
      (await read(session, `/api/registry/defects?location=${encodeURIComponent('Я'.repeat(201))}`))
        .statusCode,
    ).toBe(400);
  });
});
