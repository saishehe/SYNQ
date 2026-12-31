import { expect, test } from '@playwright/test';

test('browser reaches the server, database and live connection', async ({ page }, info) => {
  const problems: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('401')) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'ATMOS' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Online');
  await page.screenshot({ path: info.outputPath('home.png') });

  await page.getByRole('link', { name: 'System status' }).click();
  await expect(page.getByText('Working')).toBeVisible();
  await expect(page.getByText('Up to date')).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toHaveCount(2);
  await expect(page.getByText(/^[\d.]+ ms$/)).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('status.png') });

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  expect(problems).toEqual([]);
});
