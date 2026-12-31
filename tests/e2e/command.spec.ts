import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { API, call, hours, noOverflow, open, operator, person, closeWindows } from './gate.ts';

test.afterEach(closeWindows);

const ADMIN = 'admin@atmos.example';
const VIEWS = ['Overview', 'Registration', 'Controlz', 'DOSH', 'DOSM', 'DoRA', 'DoPE', 'Vendors', 'Accommodation', 'Helpdesk'];
const tile = (page: Page, label: string) => page.getByRole('link').filter({ has: page.getByText(label, { exact: true }) });
const figure = async (page: Page, label: string) => Number((await tile(page, label).locator('span').nth(1).innerText()).replace(/[^\d.]/g, ''));
const view = (page: Page, name: string) => page.getByRole('navigation', { name: 'Department' }).getByRole('link', { name, exact: true }).click();

test('figures change by themselves when people register and pay', async ({ browser, request }, info) => {
  const page = await open(browser, ADMIN);
  await expect(page.getByRole('heading', { name: 'Command Centre' })).toBeVisible();
  const [guests, sales] = [await figure(page, 'External guests'), await figure(page, 'Stall sales')];
  const guest = await person(request, 'guest');
  await expect.poll(() => figure(page, 'External guests')).toBeGreaterThan(guests);

  // Real activity through the same screens' API: a refill, a stall order and its payment.
  const dosm = await call(request, await operator(request));
  await dosm('POST', '/shifts', { openingFloatPaise: 0 });
  await dosm('POST', '/refills', { id: randomUUID(), account: guest, amountPaise: 50_000, method: 'cash', capturedAt: new Date().toISOString(), capturedOffline: false, receiptCode: `R-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}` });
  const vendor = await call(request, 'vendor@atmos.example');
  const item = (await vendor('POST', '/vendor/menu', { name: `Plate ${randomUUID().slice(0, 4)}`, pricePaise: 12_300 })).id;
  const quote = await vendor('POST', '/vendor/quotes', { items: [{ itemId: item, quantity: 1 }] });
  const paid = await (await call(request, guest))('POST', `/pay/quotes/${quote.token}/confirm`, { key: randomUUID(), amountPaise: 12_300 });
  await expect.poll(() => figure(page, 'Stall sales')).toBeGreaterThanOrEqual(sales + 123);
  await expect(page.getByText('New activity appears by itself.')).toBeVisible();
  await expect(page.getByText(/These figures include demo records: accounts \(\d+\)/)).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath('overview.png'), fullPage: true });

  // Search leads to the payment itself.
  await page.getByLabel('Search every record').fill(paid.code);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('row', { name: /Stall order/ }).getByRole('link', { name: paid.code }).first().click();
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await expect(page.getByRole('cell', { name: new RegExp(paid.code) }).first()).toBeVisible();
});

test('every department view opens, fits, and leads to working screens', async ({ browser, request }, info) => {
  test.slow();
  const tag = randomUUID().slice(0, 5);
  const admin = await call(request, ADMIN);
  const controlz = await call(request, 'controlz@students.atmos.example');
  const room = await admin('POST', '/spaces', { name: `Test room ${tag}`, kind: 'room', capacity: 30 });
  await controlz('POST', '/reservations/assign', { spaceId: room.id, purpose: 'Rehearsal', headcount: 5, teamKind: 'self', from: hours(-1), to: hours(2) });
  await controlz('POST', '/resources', { name: `Test speaker ${tag}`, category: 'Sound', totalQuantity: 2, lowStockThreshold: 2 });
  await admin('POST', '/accommodation/units', { buildingName: `Test block ${tag}`, roomLabel: '1', capacity: 4 });
  const guest = await call(request, await person(request, 'guest'));
  await guest('POST', '/helpdesk/tickets', { category: 'general', subject: `Lost a bag ${tag}`, description: 'Near the stage', priority: 'urgent' });

  const page = await open(browser, ADMIN);
  const links = new Set<string>();
  for (const name of VIEWS) {
    await view(page, name);
    await expect(page.getByRole('navigation', { name: 'Department' }).getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: 'Pending approvals' })).toBeVisible();
    await noOverflow(page);
    await expect(page.locator('main')).not.toContainText('Quixote'); // people stay on the screens that are about them
    await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
    for (const href of await page.locator('main a').evaluateAll((all) => all.map((a) => a.getAttribute('href')!))) if (!/^\/(work|help|events)\/[0-9a-f-]{36}/.test(href)) links.add(href);
  }
  await view(page, 'Controlz');
  await expect(page.getByRole('row', { name: new RegExp(`Test room ${tag}.*Personal booking`) })).toBeVisible();
  expect(links.size).toBeGreaterThan(15);
  for (const href of links) {
    await page.evaluate((to) => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, href);
    await expect(page.locator('main h1'), href).toBeVisible();
    await expect(page.locator('main'), href).not.toContainText(/page not found|do not have access/i);
  }
});

test('filters stay in the address, and demo data can be left out', async ({ browser }) => {
  const page = await open(browser, ADMIN);
  await view(page, 'Vendors');
  await expect(page.getByRole('row', { name: /Demo Chai Stall/ }).first()).toBeVisible();
  await page.getByLabel('Leave out demo data').click();
  await expect(page.getByLabel('Leave out demo data')).toBeChecked();
  await expect(page.getByText('Demo data is left out, except in alerts and task lists.')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Includes');
  await expect(page.getByRole('row', { name: /Demo Chai Stall.*Open for payments/ })).toHaveCount(0);
  await page.getByLabel('Period').selectOption('7d');
  await expect(page.getByText('in the last 7 days').first()).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/view=vendors.*demo=exclude.*period=7d/);
  await expect(page.getByLabel('Leave out demo data')).toBeChecked();
  await view(page, 'DOSM');
  await expect(page.getByRole('heading', { name: 'Wallets' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible();
});

test('a crowded gate raises an alert that clears once it eases', async ({ browser, request }) => {
  test.slow();
  const dosh = await call(request, 'dosh@students.atmos.example');
  const name = `Test gate ${randomUUID().slice(0, 5)}`;
  const { id } = await dosh('POST', '/gates', { name, categories: ['student'], congestionPerMinute: 30 });
  const page = await open(browser, ADMIN);
  await view(page, 'DOSH');
  await expect(page.getByRole('row', { name: new RegExp(`${name}.*limit 30`) })).toBeVisible();
  await dosh('POST', '/crowd-reports', { gateId: id, level: 'high' });
  const all = page.getByRole('button', { name: /^Show all/ });
  const alert = page.getByRole('link', { name: `${name}: a large crowd was reported` });
  await expect(async () => { if (await all.isVisible()) await all.click(); await expect(alert).toBeVisible({ timeout: 1_000 }); }).toPass({ timeout: 25_000 });
  await dosh('POST', '/crowd-reports', { gateId: id, level: 'low' });
  await expect(alert).toHaveCount(0, { timeout: 25_000 });
});

test('nobody else can open it or read its figures', async ({ browser, request }) => {
  for (const email of ['dosm@students.atmos.example', 'vendor@atmos.example', 'guest@atmos.example']) {
    const page = await open(browser, email);
    const asked: string[] = [];
    page.on('request', (r) => { if (r.url().includes('/command-centre')) asked.push(r.url()); });
    await page.goto('/admin');
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Command Centre' })).toHaveCount(0);
    expect(asked).toEqual([]);
    const { accessToken } = await (await request.post(`${API}/auth/login`, { data: { email, password: 'Atmos-demo-2026!' } })).json();
    for (const path of ['snapshot', 'search?q=demo', 'work']) {
      expect((await request.get(`${API}/command-centre/${path}`, { headers: { Authorization: `Bearer ${accessToken}` } })).status()).toBe(403);
    }
    await page.context().close();
  }
});
