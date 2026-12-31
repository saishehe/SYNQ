import { randomUUID } from 'node:crypto';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { closeWindows } from './gate.ts';

test.afterEach(closeWindows);

const PASSWORD = 'Atmos-demo-2026!';
const API = '/api/v1';

async function signIn(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}
async function open(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await signIn(page, email);
  return page;
}
async function go(page: Page, path: string) {
  await page.evaluate((to) => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, path);
}
/** A new student with money, so tests running at the same time do not share a balance. */
async function student(browser: Browser, paise: number) {
  const context = await browser.newContext();
  const email = `${randomUUID()}@students.atmos.example`;
  await context.request.post(`${API}/auth/register/student`, { data: { email, password: PASSWORD, fullName: 'Asha Example', studentId: `T${randomUUID().slice(0, 8)}` } });
  const { accessToken } = await (await context.request.post(`${API}/auth/login`, { data: { email: 'dosm@students.atmos.example', password: PASSWORD } })).json();
  const refill = await context.request.post(`${API}/refills`, { headers: { Authorization: `Bearer ${accessToken}` },
    data: { id: randomUUID(), account: email, amountPaise: paise, method: 'swd', capturedAt: new Date().toISOString(), capturedOffline: false } });
  expect(refill.ok()).toBe(true);
  await context.close();
  return email;
}
/** The stall enters an order; returns a picture of the code on its screen. */
async function showCode(stall: Page, times: number) {
  await go(stall, '/vendor/pay');
  const more = stall.getByRole('button', { name: /^One more/ }).first();
  for (let i = 0; i < times; i++) await more.click();
  await stall.getByRole('button', { name: 'Show payment code' }).click();
  const code = stall.getByRole('img', { name: 'Payment code for this order' });
  await expect(code).toBeVisible();
  return code.screenshot();
}
async function scanPhoto(page: Page, buffer: Buffer) {
  await go(page, '/pay');
  await page.getByLabel('Choose a photo of the code').setInputFiles({ name: 'code.png', mimeType: 'image/png', buffer });
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test('an attendee scans the stall, approves the exact amount, and both screens show it paid', async ({ browser }, info) => {
  const email = await student(browser, 20_000);
  const stall = await open(browser, 'vendor@atmos.example');
  const attendee = await open(browser, email);
  await scanPhoto(attendee, await showCode(stall, 2));
  await expect(attendee.getByRole('heading', { level: 1, name: 'Demo Chai Stall' })).toBeVisible();
  const button = attendee.getByRole('button', { name: /^Pay ₹/ });
  const amount = (await button.textContent())!.replace('Pay ', '');
  await expect(stall.getByText(amount, { exact: true }).first()).toBeVisible();
  await expect(stall.getByText('Waiting for the customer to approve')).toBeVisible();
  await noOverflow(attendee);
  await attendee.screenshot({ path: info.outputPath('approve.png'), fullPage: true });
  await stall.screenshot({ path: info.outputPath('stall.png'), fullPage: true });

  await attendee.context().setOffline(true);
  await expect(attendee.getByText('Wallet payments need a connection')).toBeVisible();
  await expect(button).toBeDisabled();
  await attendee.context().setOffline(false);
  await button.click();
  await expect(attendee.getByRole('heading', { level: 1, name: 'Paid' })).toBeVisible();
  const code = (await attendee.locator('strong').textContent())!;
  await expect(stall.getByRole('status').filter({ hasText: code })).toContainText(`Paid ${amount}`);
  await stall.screenshot({ path: info.outputPath('stall-paid.png'), fullPage: true });

  // Refund: the stall asks, DOSM decides, the money comes back.
  await go(stall, '/vendor/orders');
  const row = stall.getByRole('row').filter({ hasText: code });
  await row.getByRole('button', { name: 'Ready' }).click();
  stall.on('dialog', (d) => void d.accept('Ran out of cups'));
  await row.getByRole('button', { name: 'Request refund' }).click();
  await expect(row).toContainText('Refund being decided');
  await expect(stall.getByText('Asha')).toHaveCount(0);
  const dosm = await open(browser, 'dosm@students.atmos.example');
  await go(dosm, '/dept/dosm/finance');
  dosm.on('dialog', (d) => void d.accept());
  const request = dosm.locator('section').filter({ has: dosm.getByRole('heading', { name: 'Refund requests' }) }).last().getByRole('row').filter({ hasText: code });
  await request.getByRole('button', { name: 'Refund', exact: true }).click();
  await expect(request).toContainText('Refunded by');
  await expect(row).toContainText('Refunded');
  await dosm.screenshot({ path: info.outputPath('finance.png'), fullPage: true });
  await go(attendee, '/wallet');
  await expect(attendee.getByText('₹200.00', { exact: true })).toBeVisible();
  await attendee.getByRole('link', { name: 'Refund, Demo Chai Stall' }).click();
  await expect(attendee.getByText(`+${amount}`)).toBeVisible();
  await attendee.screenshot({ path: info.outputPath('receipt.png'), fullPage: true });
});

test('a printed stall code leads through sign-in to the menu, and a lost answer is resolved without paying twice', async ({ browser }, info) => {
  const email = await student(browser, 20_000);
  const page = await (await browser.newContext()).newPage();
  await page.goto('/pay/s/DEMO-CHAI');
  await signIn(page, email);
  await expect(page.getByRole('heading', { level: 1, name: 'Demo Chai Stall' })).toBeVisible();
  await page.getByRole('button', { name: /^One more/ }).first().click();
  await page.screenshot({ path: info.outputPath('menu.png'), fullPage: true });
  await page.getByRole('button', { name: 'Review order' }).click();
  // The payment reaches the server, but its answer never reaches the phone.
  await page.route('**/confirm', async (route) => { await route.fetch(); await route.abort(); });
  await page.getByRole('button', { name: /^Pay ₹/ }).click();
  await expect(page.getByRole('heading', { name: /We do not know yet|Paid/ })).toBeVisible();
  const check = page.getByRole('button', { name: 'Check this payment' });
  if (await check.isVisible()) await check.click().catch(() => {}); // a live update may resolve it first
  await expect(page.getByRole('heading', { level: 1, name: 'Paid' })).toBeVisible();
  await go(page, '/wallet');
  await expect(page.getByRole('link', { name: 'Purchase, Demo Chai Stall' })).toHaveCount(1);
});

test('codes that are not ours are refused, and a short balance cannot pay', async ({ browser }) => {
  const attendee = await open(browser, await student(browser, 100));
  const stall = await open(browser, 'vendor@atmos.example');
  const picture = await showCode(stall, 1);
  await scanPhoto(attendee, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  await expect(attendee.getByRole('alert')).toContainText('No code was found');
  await scanPhoto(attendee, picture);
  await expect(attendee.getByRole('alert')).toContainText('more. Top up at a DOSM counter');
  await expect(attendee.getByRole('button', { name: /^Pay ₹/ })).toHaveCount(0);
  await stall.getByRole('button', { name: 'Withdraw this order' }).click();
  await expect(attendee.getByText('The stall withdrew this order')).toBeVisible(); // without a reload
});
