import { expect, type Page } from '@playwright/test';

export const DESKTOP_NAV_MIN_WIDTH = 1280;

export function isCompactNav(page: Page): boolean {
  return (page.viewportSize()?.width ?? DESKTOP_NAV_MIN_WIDTH) < DESKTOP_NAV_MIN_WIDTH;
}

export async function openMobileMenu(page: Page) {
  const trigger = page.getByRole('button', { name: 'Открыть меню' });
  const dialog = page.getByRole('dialog');
  await expect(trigger).toBeVisible();
  // The SSR button is clickable before hydration attaches the sheet handler.
  await expect(trigger).toHaveAttribute('data-ready', '');
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await trigger.click({ timeout: 3_000 });
    }
    await expect(dialog).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
}

export async function clickPrimaryNavItem(page: Page, name: string) {
  if (isCompactNav(page)) {
    await openMobileMenu(page);
    await page.getByRole('dialog').getByRole('link', { name, exact: true }).click();
    return;
  }
  await page
    .getByRole('navigation', { name: 'Основная навигация' })
    .getByRole('link', { name, exact: true })
    .click();
}

export async function clickAdminNavItem(page: Page, name: string) {
  if (isCompactNav(page)) {
    await openMobileMenu(page);
    await page.getByRole('dialog').getByRole('link', { name, exact: true }).click();
    return;
  }
  const trigger = page.getByRole('button', { name: 'Администрирование' });
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeVisible();
  const item = page.getByRole('menuitem', { name, exact: true });
  // Scroll the trigger into the nav slot, then open the menu again if hydration swallowed the click.
  await expect(async () => {
    if (!(await item.isVisible())) {
      await trigger.click({ timeout: 3_000 });
    }
    await expect(item).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
  await item.click();
}

export async function expectPrimaryNavItem(page: Page, name: string, visible: boolean) {
  if (isCompactNav(page)) {
    await openMobileMenu(page);
    const link = page.getByRole('dialog').getByRole('link', { name, exact: true });
    if (visible) {
      await expect(link).toBeVisible();
    } else {
      await expect(link).toHaveCount(0);
    }
    await page.keyboard.press('Escape');
    return;
  }
  const link = page
    .getByRole('navigation', { name: 'Основная навигация' })
    .getByRole('link', { name, exact: true });
  if (visible) {
    await expect(link).toBeVisible();
  } else {
    await expect(link).toHaveCount(0);
  }
}

export async function expectAdminNavItem(page: Page, name: string, visible: boolean) {
  if (isCompactNav(page)) {
    await openMobileMenu(page);
    const link = page.getByRole('dialog').getByRole('link', { name, exact: true });
    if (visible) {
      await expect(link).toBeVisible();
    } else {
      await expect(link).toHaveCount(0);
    }
    await page.keyboard.press('Escape');
    return;
  }
  const trigger = page.getByRole('button', { name: 'Администрирование' });
  if (!visible) {
    if ((await trigger.count()) === 0) {
      return;
    }
    await trigger.click();
    await expect(page.getByRole('menuitem', { name, exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    return;
  }
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
}

export async function expectNoAdminMenu(page: Page) {
  if (isCompactNav(page)) {
    await openMobileMenu(page);
    await expect(
      page.getByRole('dialog').getByText('Администрирование', { exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    return;
  }
  await expect(page.getByRole('button', { name: 'Администрирование' })).toHaveCount(0);
}
