import { expect, type Page, test } from '@playwright/test';
import { closeWindows } from './gate.ts';

test.afterEach(closeWindows);

// Needs the demo accounts: npm run db:demo
const PASSWORD = 'Atmos-demo-2026!';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

const roles = [
  ['admin@atmos.example', 'Command Centre'],
  ['student@students.atmos.example', 'Hello, Asha'],
  ['guest@atmos.example', 'Hello, Guest'],
  ['controlz@students.atmos.example', 'Controlz'],
  ['dosh@students.atmos.example', 'DOSH'],
  ['dosm@students.atmos.example', 'DOSM'],
  ['dora@students.atmos.example', 'DoRA'],
  ['dope@students.atmos.example', 'DoPE'],
  ['club@students.atmos.example', 'Demo Music Club'],
  ['vendor@atmos.example', 'Demo Chai Stall'],
  ['guard@atmos.example', 'My gate'],
] as const;

for (const [email, heading] of roles) {
  test(`${email.split('@')[0]} lands on their own dashboard`, async ({ page }, info) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    await signIn(page, email);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(page.getByText('Loading')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    await page.screenshot({ path: info.outputPath('dashboard.png'), fullPage: true });
    expect(problems).toEqual([]);
  });
}

test('a session survives a reload, ends at sign out, and other screens stay closed', async ({ page }) => {
  await signIn(page, 'vendor@atmos.example');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Demo Chai Stall' })).toBeVisible();
  await page.goto('/admin/people');
  await expect(page.getByRole('heading', { name: 'No access' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.goto('/vendor');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('revoking access updates an open dashboard', async ({ browser }, info) => {
  const admin = await (await browser.newContext()).newPage();
  const student = await (await browser.newContext()).newPage();
  const id = `${Date.now()}${info.workerIndex}`;
  const email = `e2e-${id}@students.atmos.example`;

  await student.goto('/register');
  await student.getByLabel('Full name').fill('Live Update');
  await student.getByLabel('College email').fill(email);
  await student.getByLabel('Student ID').fill(`E${id}`.slice(0, 20));
  await student.getByLabel('Password').fill('a-long-password');
  await student.getByRole('button', { name: 'Create account' }).click();
  await expect(student.getByRole('heading', { name: 'Hello, Live' })).toBeVisible();

  await signIn(admin, 'admin@atmos.example');
  await admin.goto('/admin/access');
  await admin.getByLabel('Department or club').selectOption({ label: 'Controlz' });
  await admin.getByLabel('Find a student').fill(email);
  await expect(admin.locator('select[name="userId"]').locator('option')).toHaveCount(2);
  await admin.locator('select[name="userId"]').selectOption({ index: 1 });
  await admin.getByLabel('Act on workflow tasks assigned to own area').check();
  await admin.getByRole('button', { name: 'Give access' }).click();

  // The open student page gains the workspace without a reload.
  await student.getByLabel('Workspace').selectOption({ label: 'Controlz' });
  await expect(student.getByRole('heading', { level: 1, name: 'Controlz' })).toBeVisible();

  admin.on('dialog', (d) => void d.accept());
  await admin.getByRole('row').filter({ hasText: email }).getByRole('button', { name: 'Revoke' }).click();
  await expect(student.getByRole('heading', { name: 'No access' })).toBeVisible();
});

test('a new vendor replaces the temporary password and sees only their own empty stall', async ({ browser }, info) => {
  const admin = await (await browser.newContext()).newPage();
  const vendor = await (await browser.newContext()).newPage();
  const id = `${Date.now()}${info.workerIndex}`.slice(-9);
  const email = `e2e-vendor-${id}@atmos.example`;

  await signIn(admin, 'admin@atmos.example');
  await admin.goto('/admin/vendors');
  await admin.getByLabel('Stall name').fill(`Test Stall ${id}`);
  await admin.getByLabel('Stall code').fill(`T${id}`);
  await admin.getByLabel("Owner's name").fill('Test Owner');
  await admin.getByLabel("Owner's email").fill(email);
  await admin.getByRole('button', { name: 'Create vendor' }).click();
  const temporary = await admin.locator('code').innerText();

  await vendor.goto('/login');
  await vendor.getByLabel('Email').fill(email);
  await vendor.getByLabel('Password').fill(temporary);
  await vendor.getByRole('button', { name: 'Sign in' }).click();
  await expect(vendor.getByText('Replace your temporary password')).toBeVisible();
  await vendor.getByLabel('Current password').fill(temporary);
  await vendor.getByLabel('New password').fill('my-own-stall-password');
  await vendor.getByRole('button', { name: 'Change password' }).click();
  await expect(vendor.getByRole('heading', { name: `Test Stall ${id}` })).toBeVisible();
  await expect(vendor.getByText('Add your first menu item below.')).toBeVisible();

  await vendor.getByLabel('Name', { exact: true }).fill('Lemon soda');
  await vendor.getByLabel('Price in rupees').fill('30');
  await vendor.getByRole('button', { name: 'Add item' }).click();
  await expect(vendor.getByRole('button', { name: '₹30.00' })).toBeVisible();

  // Closing the stall removes the vendor's access straight away.
  admin.on('dialog', (d) => void d.accept());
  await admin.getByLabel(`Status of Test Stall ${id}`).selectOption('closed');
  await expect(vendor.getByRole('heading', { name: 'No access' })).toBeVisible();
});
