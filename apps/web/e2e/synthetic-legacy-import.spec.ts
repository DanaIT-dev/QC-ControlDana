/**
 * Mandatory synthetic import regression.
 *
 * Historical assertions and their replacements:
 * - 169 acts / 172 defects → handwritten 123 / 124, including 120 volume acts
 * - 82 matched links / 93 unresolved → 123 links and one fictional unmatched name
 * - «Лазарчик Е.В.» → «Лазурный Н.Н.», who is not created and grants no access
 * - SUPER_ADMIN label «read-only» → current matrix: the role can open the act,
 *   take it into work, and resolve an unmatched engineer
 * - viewport overflow, imported filter, provenance, absent Bitrix link, manual resolve
 * - rollback of one batch, repeat rollback, audit retained
 * - empty prices create no proposals; dates are fixed calendar days
 * - ambiguous engineer blocks apply and creates no act
 * - a later edit of a source field blocks re-apply and is not overwritten
 * - a second batch and pre-created rows survive rollback of the main batch
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';
import {
  SYNTHETIC_IMPORT_EXPECTED,
  SYNTHETIC_MULTI_ROOM_EDITED,
  SYNTHETIC_UNMATCHED_ENGINEER,
  SYNTHETIC_UNMATCHED_ROOM,
  writeSyntheticLegacyActsWorkbooks,
} from '../../../packages/database/src/synthetic-legacy-acts';
import { clickAdminNavItem, openMobileMenu } from './nav';

const DEMO_PASSWORD = 'Dana-SGR-Demo-2026!';
const ACCOUNTS = {
  admin: 'alexey.viktorov@example.sgr.local',
  superAdmin: 'super.admin@example.sgr.local',
  engineer: 'elena.krylova@example.sgr.local',
  contractor: 'igor.panteleev@example.sgr.local',
};
const ISSUED_LABEL = '15.03.2024';

let mainXlsx = '';
let ambiguousXlsx = '';
let holdXlsx = '';
let mainSha = '';
let importBatchId = '';
let nonImportedBefore = 0;

function attachConsole(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  return errors;
}

function applicationErrors(errors: string[]): string[] {
  return errors.filter(
    (message) => !message.includes('favicon') && !message.includes('caret-color'),
  );
}

function parseJsonPayload(output: string): Record<string, unknown> {
  const objects: string[] = [];
  let depth = 0;
  let start = -1;
  for (let index = 0; index < output.length; index += 1) {
    const character = output[index];
    if (character === '{') {
      if (depth === 0) {
        start = index;
      }
      depth += 1;
    } else if (character === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        objects.push(output.slice(start, index + 1));
      }
    }
  }
  for (let index = objects.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(objects[index]!) as Record<string, unknown>;
      if (
        parsed.applied != null ||
        parsed.created != null ||
        parsed.rolledBack != null ||
        parsed.alreadyRolledBack != null ||
        parsed.acts != null ||
        parsed.ambiguousUsers != null ||
        parsed.foreignRecipients != null ||
        parsed.updated != null ||
        parsed.sourceSystem != null
      ) {
        return parsed;
      }
    } catch {
      // try an earlier JSON object
    }
  }
  throw new Error(`No JSON payload in:\n${output.slice(-800)}`);
}

function runDatabaseScript(
  args: string[],
  label: string,
  options: { allowFailure?: boolean; env?: NodeJS.ProcessEnv } = {},
): { status: number; output: string } {
  const result = spawnSync('pnpm', ['--filter', '@sgr-registry/database', ...args], {
    encoding: 'utf8',
    cwd: resolve(__dirname, '../../..'),
    maxBuffer: 10 * 1024 * 1024,
    env: {
      ...process.env,
      SGR_ACTS_IMPORT_CONFIRM: 'sgr_registry_e2e',
      E2E_KEEP_UNMATCHED: SYNTHETIC_UNMATCHED_ENGINEER,
      ...options.env,
    },
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (!options.allowFailure) {
    expect(result.status, `${label}: ${output}`).toBe(0);
  }
  return { status: result.status ?? 1, output };
}

function probe(command: string): Record<string, unknown> {
  const result = runDatabaseScript(
    ['exec', 'tsx', 'scripts/e2e-synthetic-import-probe.ts', command],
    command,
  );
  return parseJsonPayload(result.output);
}

function importWorkbook(
  file: string,
  sha: string,
  apply: boolean,
): { status: number; output: string } {
  return runDatabaseScript(
    [
      'acts:import',
      '--',
      `--file=${file}`,
      apply ? '--apply' : '--dry-run',
      '--confirm-database=sgr_registry_e2e',
      `--expect-sha256=${sha}`,
    ],
    apply ? 'apply synthetic import' : 'dry-run synthetic import',
    { allowFailure: true },
  );
}

async function login(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Электронная почта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/registry/);
}

async function filterImportedOnly(page: Page) {
  await page.getByRole('button', { name: 'Фильтры' }).click();
  await page.getByRole('checkbox', { name: 'Импортированные' }).click();
  await page.getByRole('button', { name: 'Показать результаты' }).click();
}

async function openFirstVisibleAct(page: Page) {
  const card = page.locator('.defect-card').first();
  if ((await card.count()) > 0 && (await card.isVisible())) {
    await card.getByRole('button', { name: 'Открыть' }).click();
  } else {
    await page.locator('.registry-row').first().locator('a[href^="/acts/"]').click();
  }
  await expect(page).toHaveURL(/\/acts\//);
}

test.describe('synthetic imported acts', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    expect(process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL).toContain(
      'sgr_registry_e2e',
    );
    probe('emails');
    const directory = await mkdtemp(resolve(tmpdir(), 'sgr-synthetic-legacy-'));
    const files = await writeSyntheticLegacyActsWorkbooks(directory);
    mainXlsx = files.main;
    ambiguousXlsx = files.ambiguous;
    holdXlsx = files.hold;
    mainSha = createHash('sha256')
      .update(await readFile(mainXlsx))
      .digest('hex');
    probe('ambiguous-users');
    const ambiguousSha = createHash('sha256')
      .update(await readFile(ambiguousXlsx))
      .digest('hex');
    const blocked = importWorkbook(ambiguousXlsx, ambiguousSha, true);
    expect(blocked.status).not.toBe(0);
    expect(blocked.output).toContain('Неоднозначный инженер');
    const afterBlocked = probe('counts');
    expect(afterBlocked.ambiguousActs).toBe(0);
    nonImportedBefore = Number(afterBlocked.nonImported);
    const prepared = runDatabaseScript(
      ['exec', 'tsx', 'scripts/prepare-e2e-legacy-engineers.ts', mainXlsx],
      'prepare synthetic engineers',
    );
    expect(prepared.output).toContain(SYNTHETIC_UNMATCHED_ENGINEER);
    const dryRun = importWorkbook(mainXlsx, mainSha, false);
    expect(dryRun.status).toBe(0);
    const planned = parseJsonPayload(dryRun.output);
    const plannedCreated = planned.created as { acts?: number; defects?: number };
    expect(planned.applied).toBe(false);
    expect(plannedCreated.acts).toBe(SYNTHETIC_IMPORT_EXPECTED.acts);
    expect(plannedCreated.defects).toBe(SYNTHETIC_IMPORT_EXPECTED.defects);
    const applied = importWorkbook(mainXlsx, mainSha, true);
    expect(applied.status).toBe(0);
    const report = parseJsonPayload(applied.output);
    const created = report.created as {
      acts?: number;
      defects?: number;
      engineerLinks?: number;
      unresolvedEngineerReferences?: number;
    };
    expect(report.applied).toBe(true);
    expect(created.acts).toBe(123);
    expect(created.defects).toBe(124);
    expect(created.engineerLinks).toBe(123);
    expect(created.unresolvedEngineerReferences).toBe(1);
    importBatchId = String(report.importBatchId ?? '');
    expect(importBatchId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    const repeat = importWorkbook(mainXlsx, mainSha, true);
    expect(repeat.status).toBe(0);
    const repeated = parseJsonPayload(repeat.output);
    const repeatedCreated = repeated.created as { acts?: number; defects?: number };
    const unchanged = repeated.unchanged as { acts?: number };
    expect(repeatedCreated.acts).toBe(0);
    expect(repeatedCreated.defects).toBe(0);
    expect(unchanged.acts).toBe(123);
    const provenance = probe('provenance');
    expect(provenance.sourceSystem).toBe('LEGACY_DEFECT_ACT_REGISTRY');
    expect(provenance.sourceActNumberRaw).toBe('СИН-1');
    expect(provenance.defectCount).toBe(2);
    expect(provenance.proposals).toBe(0);
    expect(provenance.lazurny).toBe(0);
    expect(provenance.importBatchId).toBe(importBatchId);
    expect(Array.isArray(provenance.sourceRows)).toBe(true);
  });

  test.afterAll(() => {
    if (!importBatchId) {
      return;
    }
    runDatabaseScript(
      [
        'acts:import',
        '--',
        `--rollback-batch=${importBatchId}`,
        '--confirm-database=sgr_registry_e2e',
      ],
      'rollback synthetic batch afterAll',
      { allowFailure: true },
    );
  });

  test('shows synthetic registry pages, room filter, provenance and empty prices', async ({
    page,
  }) => {
    const errors = attachConsole(page);
    await login(page, ACCOUNTS.admin);
    await page.setViewportSize({ width: 1440, height: 900 });
    await filterImportedOnly(page);
    await expect(page.getByText('Всего: 124 · актов: 123')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Вперёд' })).toBeEnabled();
    await page.getByRole('button', { name: 'Вперёд' }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(page.getByText('Всего: 124 · актов: 123')).toBeVisible();
    const secondPage = await page.request.get(
      '/api/registry/defects?page=2&pageSize=50&importedOnly=true',
    );
    expect(secondPage.ok()).toBe(true);
    const secondBody = (await secondPage.json()) as { totalCount: number; items: unknown[] };
    expect(secondBody.totalCount).toBe(124);
    expect(secondBody.items.length).toBe(50);
    const thirdPage = await page.request.get(
      '/api/registry/defects?page=3&pageSize=50&importedOnly=true',
    );
    const thirdBody = (await thirdPage.json()) as { items: unknown[] };
    expect(thirdBody.items.length).toBe(24);
    await page.goto(`/registry?search=${encodeURIComponent('кв. 12')}`);
    await openFirstVisibleAct(page);
    await expect(page.getByText(ISSUED_LABEL, { exact: true })).toBeVisible();
    await page.goto('/registry');
    await page.locator('#registry-location').fill(SYNTHETIC_UNMATCHED_ROOM);
    await expect(page).toHaveURL(/location=/);
    await expect(page.getByText(SYNTHETIC_UNMATCHED_ENGINEER).first()).toBeVisible();
    await expect(page.getByText('Помещение V001')).toHaveCount(0);
    await page.getByLabel('Поиск').fill(SYNTHETIC_UNMATCHED_ENGINEER);
    await page.getByLabel('Поиск').press('Enter');
    await expect(page.getByText('Инженер не сопоставлен').first()).toBeVisible();
    await openFirstVisibleAct(page);
    await expect(page.getByText('Источник: импортированный реестр')).toBeVisible();
    await expect(page.getByText(ISSUED_LABEL, { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('link', { name: 'Bitrix — Открыть исходный документ' }),
    ).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/bitrix\.bir\.by/);
    const list = await page.request.get('/api/registry/defects?pageSize=50&importedOnly=true');
    const body = (await list.json()) as {
      totalCount: number;
      actCount: number;
      items: Array<{ actStatus: string; proposalA: unknown }>;
    };
    expect(body.totalCount).toBe(124);
    expect(body.actCount).toBe(123);
    expect(body.items.some((item) => item.actStatus === 'IMPORTED_UNSPECIFIED')).toBe(true);
    expect(body.items.some((item) => item.actStatus === 'IN_PROGRESS')).toBe(true);
    expect(body.items.every((item) => item.proposalA == null)).toBe(true);
    expect(applicationErrors(errors)).toEqual([]);
  });

  test('does not grant the unmatched engineer to an unassigned engineer or contractor', async ({
    page,
  }) => {
    await login(page, ACCOUNTS.engineer);
    const engineerList = await page.request.get(
      `/api/registry/defects?search=${encodeURIComponent(SYNTHETIC_UNMATCHED_ENGINEER)}&pageSize=50`,
    );
    expect(engineerList.ok()).toBe(true);
    const engineerBody = (await engineerList.json()) as { totalCount: number };
    expect(engineerBody.totalCount).toBe(0);
    await login(page, ACCOUNTS.contractor);
    const contractorList = await page.request.get(
      `/api/registry/defects?search=${encodeURIComponent(SYNTHETIC_UNMATCHED_ENGINEER)}&pageSize=50`,
    );
    expect(contractorList.ok()).toBe(true);
    const contractorBody = (await contractorList.json()) as { totalCount: number };
    expect(contractorBody.totalCount).toBe(0);
  });

  test('follows the current role matrix and does not overflow imported layouts', async ({
    page,
  }) => {
    const errors = attachConsole(page);
    await login(page, ACCOUNTS.superAdmin);
    await page.getByLabel('Поиск').fill(SYNTHETIC_UNMATCHED_ENGINEER);
    await page.getByLabel('Поиск').press('Enter');
    await expect(page.getByText(SYNTHETIC_UNMATCHED_ENGINEER).first()).toBeVisible();
    await openFirstVisibleAct(page);
    await expect(page.getByText('Источник: импортированный реестр')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Взять в работу' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Сопоставить инженера' })).toBeVisible();
    await page.goto('/registry');
    await filterImportedOnly(page);
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      );
      expect(overflow).toBe(false);
      if (viewport.width < 1280) {
        await openMobileMenu(page);
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.keyboard.press('Escape');
      }
    }
    await clickAdminNavItem(page, 'Пользователи');
    await expect(page.getByRole('heading', { name: 'Пользователи' })).toBeVisible();
    expect(applicationErrors(errors)).toEqual([]);
  });

  test('ADMIN can manually resolve an unmatched synthetic engineer', async ({ page }) => {
    const errors = attachConsole(page);
    await login(page, ACCOUNTS.admin);
    await page.getByLabel('Поиск').fill(SYNTHETIC_UNMATCHED_ENGINEER);
    await page.getByLabel('Поиск').press('Enter');
    await expect(page).toHaveURL(/[?&]search=/);
    const match = page
      .locator('.registry-row, .defect-card')
      .filter({ hasText: SYNTHETIC_UNMATCHED_ENGINEER })
      .first();
    await expect(match).toBeVisible();
    const openCard = match.getByRole('button', { name: 'Открыть' });
    if ((await openCard.count()) > 0) {
      await openCard.click();
    } else {
      await match.locator('a[href^="/acts/"]').click();
    }
    await expect(page).toHaveURL(/\/acts\//);
    await page.getByRole('button', { name: 'Сопоставить инженера' }).click();
    const engineerSelect = page.getByLabel('Учётная запись инженера');
    const firstEngineerValue = await engineerSelect.locator('option').nth(1).getAttribute('value');
    expect(firstEngineerValue).toBeTruthy();
    expect(await engineerSelect.textContent()).not.toMatch(/@/);
    await engineerSelect.selectOption(firstEngineerValue!);
    await page.getByRole('button', { name: 'Сопоставить', exact: true }).click();
    await expect(page.getByText('Инженер сопоставлен')).toBeVisible();
    expect(applicationErrors(errors)).toEqual([]);
  });

  test('keeps an edited source value, another batch, and audit when the main batch rolls back', async () => {
    const edited = probe('edit-location');
    expect(edited.updated).toBe(1);
    const conflict = importWorkbook(mainXlsx, mainSha, true);
    expect(conflict.status).not.toBe(0);
    expect(conflict.output).toContain('Импорт заблокирован');
    const preserved = probe('provenance');
    expect(preserved.location).toBe(SYNTHETIC_MULTI_ROOM_EDITED);
    const holdSha = createHash('sha256')
      .update(await readFile(holdXlsx))
      .digest('hex');
    const hold = importWorkbook(holdXlsx, holdSha, true);
    expect(hold.status).toBe(0);
    expect((parseJsonPayload(hold.output).created as { acts?: number }).acts).toBe(1);
    const beforeRollback = probe('counts');
    const rolled = runDatabaseScript(
      [
        'acts:import',
        '--',
        `--rollback-batch=${importBatchId}`,
        '--confirm-database=sgr_registry_e2e',
      ],
      'rollback synthetic batch',
    );
    const report = parseJsonPayload(rolled.output);
    expect(report.rolledBack === true || report.alreadyRolledBack === true).toBe(true);
    const again = runDatabaseScript(
      [
        'acts:import',
        '--',
        `--rollback-batch=${importBatchId}`,
        '--confirm-database=sgr_registry_e2e',
      ],
      'repeat synthetic rollback',
    );
    expect(parseJsonPayload(again.output).alreadyRolledBack).toBe(true);
    const after = probe('counts');
    expect(after.holdActs).toBe(1);
    expect(after.nonImported).toBe(nonImportedBefore);
    expect(after.ambiguousObject).toBe(1);
    expect(after.ambiguousActs).toBe(0);
    expect(Number(after.audit)).toBeGreaterThanOrEqual(Number(beforeRollback.audit));
    importBatchId = '';
  });
});
