import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';

const DEMO_PASSWORD = 'Dana-SGR-Demo-2026!';
const ADMIN = 'alexey.viktorov@example.sgr.local';

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 700, height: 800 },
  { width: 390, height: 844 },
] as const;

function applicationErrors(errors: string[]): string[] {
  return errors.filter(
    (message) =>
      !message.includes('favicon') &&
      !message.includes('caret-color') &&
      !(/Failed to load resource/i.test(message) && /\b(400|403|404)\b/.test(message)),
  );
}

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

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Электронная почта').fill(ADMIN);
  await page.getByLabel('Пароль', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/registry/);
}

async function chooseFirst(page: Page, label: string) {
  await page.getByRole('combobox', { name: label, exact: true }).first().click();
  const option = page.getByRole('option').first();
  await expect(option).toBeVisible();
  await option.click();
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  );
  expect(overflow).toBe(false);
}

async function createUndatedAct(page: Page, location: string) {
  await page.getByRole('main').getByRole('link', { name: 'Создать акт' }).click();
  await expect(page).toHaveURL(/\/acts\/new/);
  await page.getByRole('combobox', { name: 'Объект', exact: true }).click();
  await page.getByRole('option', { name: /Северный парк/ }).click();
  await chooseFirst(page, 'Заказчик');
  await page
    .getByRole('main')
    .getByRole('textbox', { name: 'Помещение', exact: true })
    .fill(location);
  await page.getByLabel('Описание').fill('Синтетический дефект для проверки даты акта');
  await chooseFirst(page, 'Вид дефекта');
  await page.getByLabel('Форма').click();
  await page.getByRole('option', { name: 'С-1' }).click();
  await page.getByRole('button', { name: 'Сохранить акт' }).click();
  await expect(page).toHaveURL(
    /\/acts\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  );
}

async function setActDate(page: Page, isoDate: string, formatted: string) {
  await page.getByRole('button', { name: 'Изменить данные акта' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Дата акта').fill(isoDate);
  await dialog.getByRole('button', { name: 'Сохранить' }).click();
  await expect(page.getByText('Данные акта сохранены')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Обновить данные' })).toHaveCount(0);
  await expect(page.getByText(formatted).first()).toBeVisible();
}

test.describe('act date, room filter, and cancellation', () => {
  test('saves a missing act date, finds the room, and cancels the synthetic act', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors = attachConsole(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page);
    const stamp = `${Date.now()}`;
    const newerLocation = `кв. 224 ${stamp}`;
    const olderLocation = `кв. 224 ${stamp} старый`;

    await createUndatedAct(page, newerLocation);
    await expect(page.getByText('Не указана').first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await setActDate(page, '2026-12-01', '01.12.2026');
    await page.reload();
    await expect(page.getByText('01.12.2026').first()).toBeVisible();
    await expect(page.getByText('Не указана')).toHaveCount(0);
    await page.getByRole('button', { name: 'Изменить данные акта' }).click();
    await expect(page.getByRole('dialog').getByLabel('Дата акта')).toHaveValue('2026-12-01');
    await page.keyboard.press('Escape');

    await page
      .getByRole('navigation', { name: 'Основная навигация' })
      .getByRole('link', { name: 'Реестр', exact: true })
      .click();
    await expect(page).toHaveURL(/\/registry/);
    await createUndatedAct(page, olderLocation);
    await setActDate(page, '2020-01-15', '15.01.2020');

    await page.goto('/registry');
    const room = page.locator('#registry-location');
    await room.fill(`224 ${stamp}`);
    await expect(page).toHaveURL(new RegExp(`location=.*${stamp}`));
    await expect(page.getByText('Дата акта: сначала новые')).toBeVisible();
    const newer = page.getByText(newerLocation, { exact: true });
    const older = page.getByText(olderLocation, { exact: true });
    await expect(newer).toBeVisible();
    await expect(older).toBeVisible();
    const newerBox = await newer.boundingBox();
    const olderBox = await older.boundingBox();
    expect(newerBox).toBeTruthy();
    expect(olderBox).toBeTruthy();
    expect(newerBox!.y).toBeLessThan(olderBox!.y);
    await page.reload();
    await expect(room).toHaveValue(`224 ${stamp}`);
    await newer.click();
    await expect(page).toHaveURL(/\/acts\//);
    await expect(page.getByText('01.12.2026').first()).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`location=.*${stamp}`));
    await expect(room).toHaveValue(`224 ${stamp}`);

    await room.fill(`нет-такого-${stamp}`);
    await expect(page.getByText('Помещение не найдено')).toBeVisible();
    await page.getByRole('button', { name: 'Очистить помещение' }).click();
    await expect(page).not.toHaveURL(/location=/);
    await room.fill(`224 ${stamp}`);
    await expect(newer).toBeVisible();
    await newer.click();
    await page.getByRole('button', { name: 'Аннулировать' }).click();
    await page.getByLabel('Причина').fill('Синтетическая проверка аннулирования');
    await page.getByRole('dialog').getByRole('button', { name: 'Аннулировать' }).click();
    await expect(page.getByText('Аннулирован').first()).toBeVisible();
    await expect(page.getByText('Синтетическая проверка аннулирования')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Аннулирован').first()).toBeVisible();
    expect(applicationErrors(errors)).toEqual([]);
  });

  test('keeps the room filter usable on desktop, tablet, split, and mobile widths', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const errors = attachConsole(page);
    await login(page);
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.goto('/registry');
      const room = page.locator('#registry-location');
      await expect(room).toBeVisible();
      await expect(room).toHaveAttribute('placeholder', 'Номер или наименование помещения');
      const box = await room.boundingBox();
      expect(box).toBeTruthy();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
      await expectNoHorizontalOverflow(page);
    }
    expect(applicationErrors(errors)).toEqual([]);
  });
});
