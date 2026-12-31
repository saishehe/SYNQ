import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { call, code, gate, go, noOverflow, open, openPass, person, present, today, closeWindows } from './gate.ts';

test.afterEach(closeWindows);

const strip = (page: Page) => page.getByLabel('Connection and sync');
const result = (page: Page) => page.getByLabel('Scan result');
/** Offline, then reopened from nothing: only what is stored on the device is left. */
async function reopenOffline(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.context().setOffline(true);
  await page.reload();
}
async function scan(guard: Page, holder: Page, expected: string) {
  await present(guard, await code(holder).screenshot());
  await expect(result(guard).getByText(expected, { exact: true })).toBeVisible();
}
const next = (guard: Page) => guard.getByRole('button', { name: 'Next person' }).click();

test('the app can be installed and opens without a connection, and keeps no server data in its cache', async ({ browser, request }) => {
  await today(await call(request, 'dosh@students.atmos.example'));
  const page = await open(browser, await person(request, 'student'));
  await go(page, '/wallet');
  await expect(page.getByText('₹0.00')).toBeVisible();
  const manifest = await (await request.get((await page.locator('link[rel=manifest]').getAttribute('href'))!)).json();
  expect(manifest).toMatchObject({ name: 'ATMOS', display: 'standalone', start_url: '/' });
  for (const icon of manifest.icons) expect((await request.get(icon.src)).headers()['content-type']).toMatch(/^image\//);
  // Chrome's own verdict on whether it would offer to install the app. Test windows are private ones, which it always mentions.
  await page.evaluate(() => navigator.serviceWorker.ready);
  const { installabilityErrors } = await (await page.context().newCDPSession(page)).send('Page.getInstallabilityErrors');
  expect(installabilityErrors.map((e) => e.errorId).filter((e) => e !== 'in-incognito')).toEqual([]);
  await openPass(page);
  await reopenOffline(page);
  // The pass this phone already opened, with a code made here and now.
  await expect(code(page)).toBeVisible();
  await expect(page.getByText('No connection. Showing what this phone saved')).toBeVisible();
  const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (n) => (await (await caches.open(n)).keys()).map((r) => new URL(r.url).pathname)))).flat());
  expect(cached).toContain('/index.html');
  expect(cached.filter((p) => /api|socket|health/.test(p))).toEqual([]);
  await go(page, '/profile');
  await expect(page.getByRole('heading', { name: 'ATMOS on this device' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('You need a connection to sign out')).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  // Nothing about the person stays behind for whoever uses this device next.
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});

test('wallet payments never work offline, and nothing is sent later', async ({ browser, request }) => {
  const page = await open(browser, await person(request, 'student'));
  await page.evaluate(() => navigator.serviceWorker.ready);
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/') && !r.url().includes('/auth/')) sent.push(r.url()); });
  await page.context().setOffline(true);
  await go(page, '/pay');
  await expect(page.getByText(/not work.*offline|need.*connection|No connection/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Scan with camera' })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Scan with camera' })).toBeDisabled();
  await page.context().setOffline(false);
  await expect(page.getByRole('button', { name: 'Scan with camera' })).toBeEnabled();
  await page.waitForTimeout(1_500);
  expect(sent).toEqual([]);
});

test('an offline guard phone admits listed passes once, refuses the rest, and syncs once', async ({ browser, request }, info) => {
  const student = await open(browser, await person(request, 'student'));
  const dosh = await call(request, 'dosh@students.atmos.example');
  await today(dosh);
  await openPass(student);
  const guard = await gate(browser, request);
  const late = await open(browser, await person(request, 'student', 'Late Comer'));
  await openPass(late); // after this phone took its list
  await reopenOffline(guard);
  await expect(strip(guard)).toContainText('Offline');
  await expect(guard.getByText('Admitting now: campus entry.')).toBeVisible();

  await scan(guard, student, 'Admit');
  await expect(result(guard).getByText('ZQ', { exact: true })).toBeVisible();
  await expect(result(guard)).toContainText('Decided by this phone');
  await expect(strip(guard)).toContainText('1 waiting to sync');
  await noOverflow(guard);
  await guard.screenshot({ path: info.outputPath('offline-admit.png'), fullPage: true });
  await next(guard);
  await scan(guard, student, 'Refuse');
  await expect(result(guard)).toContainText('All entries on this pass are used');
  await next(guard);
  await scan(guard, late, 'Refuse');
  await expect(result(guard)).toContainText('Send them to the help counter');
  await guard.screenshot({ path: info.outputPath('offline-not-listed.png'), fullPage: true });
  await next(guard);
  // A code made two minutes ago, as in an old screenshot.
  const drawn = () => student.evaluate(() => document.querySelector('[aria-label="Entry pass code"] path')!.getAttribute('d'));
  const before = await drawn();
  await student.clock.setFixedTime(Date.now() - 120_000);
  await expect.poll(drawn).not.toBe(before);
  await scan(guard, student, 'Refuse');
  await expect(result(guard)).toContainText('This code is old');
  await next(guard);
  await student.clock.setFixedTime(Date.now());
  await student.reload();
  await expect(code(student)).toBeVisible();
  // Closing the app does not make it forget who came in.
  await guard.reload();
  await scan(guard, student, 'Refuse');
  await expect(strip(guard)).toContainText('5 waiting to sync');
  await guard.getByRole('button', { name: 'Sign out' }).click();
  await expect(guard.getByText('5 records on this device have not reached the server')).toBeVisible();

  const batches: number[] = [];
  // Accepted ones only: after reopening, the first attempt also renews the session and is repeated.
  guard.on('response', (r) => { if (r.ok() && r.url().endsWith('/guard/scans/sync')) batches.push(r.request().postDataJSON().scans.length); });
  const reloaded = guard.waitForResponse('**/guard/station');
  await guard.context().setOffline(false);
  await expect(strip(guard)).toContainText('Sync completed', { timeout: 20_000 });
  await expect(strip(guard)).toContainText('0 waiting to sync');
  await expect(guard.getByText('Scans that need attention')).toHaveCount(0);
  await (await reloaded).finished();
  await expect(result(guard).getByText('Refuse', { exact: true })).toBeVisible(); // reconnecting does not take the answer off the screen
  await guard.screenshot({ path: info.outputPath('synced.png'), fullPage: true });
  await next(guard);
  await guard.context().setOffline(true);
  await guard.context().setOffline(false);
  await expect(strip(guard)).toContainText('Online');
  expect(batches).toEqual([5]);
  // The student's own screen now shows the entry, and another gate refuses the pass.
  await scan(await gate(browser, request), student, 'Refuse');
});

test('without a list an offline phone admits nobody', async ({ browser, request }) => {
  const guard = await gate(browser, request);
  const student = await open(browser, await person(request, 'student'));
  await openPass(student);
  await guard.evaluate(() => new Promise<void>((done, fail) => {
    const r = indexedDB.open('atmos-gate');
    r.onerror = () => fail(r.error);
    r.onsuccess = () => { const tx = r.result.transaction('lists', 'readwrite'); tx.objectStore('lists').clear(); tx.oncomplete = () => { r.result.close(); done(); }; };
  }));
  await reopenOffline(guard);
  await expect(guard.getByText('this phone has no list for a current shift')).toBeVisible();
  await expect(guard.getByRole('button', { name: 'Scan with camera' })).toHaveCount(0);
  await guard.context().setOffline(false);
  await expect(guard.getByText(/Works offline until/)).toBeVisible({ timeout: 20_000 });
  await scan(guard, student, 'Admit');
});

test('one pass admitted by two offline phones is flagged for DOSH once both reconnect', async ({ browser, request }, info) => {
  const dosh = await call(request, 'dosh@students.atmos.example');
  await today(dosh);
  const initials = `Q${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
  const student = await open(browser, await person(request, 'student', `Quill ${initials[1]}${randomUUID().slice(0, 4)}`));
  await openPass(student);
  const [a, b] = [await gate(browser, request), await gate(browser, request)];
  const gates = await Promise.all([a, b].map((g) => g.getByRole('heading', { level: 1 }).innerText()));
  for (const g of [a, b]) await reopenOffline(g);
  await scan(a, student, 'Admit');
  await scan(b, student, 'Admit'); // it cannot know, and the screen says so
  await expect(b.getByText('It cannot see who has entered at other gates')).toBeVisible();
  for (const g of [a, b]) { await g.context().setOffline(false); await expect(strip(g)).toContainText('Sync completed', { timeout: 20_000 }); }

  const desk = await open(browser, 'dosh@students.atmos.example');
  await go(desk, '/dept/dosh/gates');
  const row = desk.getByRole('row').filter({ hasText: gates[0]! }).filter({ hasText: gates[1]! });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Admitted more often than the pass allows');
  await noOverflow(desk);
  await row.scrollIntoViewIfNeeded();
  await desk.screenshot({ path: info.outputPath('review.png') });
  desk.on('dialog', (d) => void d.accept('Spoke to the student'));
  await row.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(row).toContainText('Spoke to the student');
});
