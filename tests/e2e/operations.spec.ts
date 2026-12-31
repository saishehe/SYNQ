import { type Browser, expect, type Page, test } from '@playwright/test';
import { open as openAs, operator, person, closeWindows } from './gate.ts';

test.afterEach(closeWindows);

const PASSWORD = 'Atmos-demo-2026!';
const email = (name: string) => `${name}@${['admin', 'guest', 'vendor', 'guard'].includes(name) ? 'atmos.example' : 'students.atmos.example'}`;

async function open(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email(name));
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  return page;
}
/** Moves within the signed-in app, as a person clicking would, without reloading it. */
async function go(page: Page, path: string) {
  await page.evaluate((to) => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, path);
}
const local = (days: number, hour: number) => {
  const d = new Date(); d.setDate(d.getDate() + days);
  return `${d.toLocaleDateString('en-CA')}T${String(hour).padStart(2, '0')}:00`;
};
const unique = (info: { project: { name: string } }) => `${info.project.name} ${Date.now().toString().slice(-6)}`;

test('a club event is approved, published and saved, updating open screens', async ({ browser }, info) => {
  const title = `Showcase ${unique(info)}`;
  const student = await open(browser, 'student');
  await go(student, '/events');
  const club = await open(browser, 'club');
  await club.getByLabel('Title').fill(title);
  await club.getByLabel('From').fill(local(5, 17));
  await club.getByLabel('To', { exact: true }).fill(local(5, 19));
  await club.getByRole('button', { name: 'Create' }).click();
  await club.getByRole('row').filter({ hasText: title }).getByRole('button', { name: 'Submit for approval' }).click();

  const dora = await open(browser, 'dora');
  await go(dora, '/dept/dora/review');
  const row = dora.getByRole('row').filter({ hasText: title });
  await row.getByRole('button', { name: 'Approve' }).click();
  await row.getByRole('button', { name: 'Publish' }).click();
  await expect(dora.getByRole('alert')).toContainText('Still waiting for: Plan security and gates');

  const dosh = await open(browser, 'dosh');
  const task = dosh.getByRole('row').filter({ hasText: title }); // on the department's own overview
  await task.getByRole('button', { name: 'Mark done' }).click();
  await task.getByLabel('Note (optional)').fill('Two guards at the entrance');
  await task.getByRole('button', { name: 'Save and finish' }).click();
  await expect(task).toHaveCount(0);
  await row.getByRole('button', { name: 'Publish' }).click();

  await student.getByRole('link', { name: title }).click(); // appears without a reload
  await student.getByRole('button', { name: 'Add to my schedule' }).click();
  await expect(student.getByRole('button', { name: 'Remove from my schedule' })).toBeVisible();
  await go(student, '/schedule');
  await expect(student.getByRole('link', { name: title })).toBeVisible();
});

test('a pro-show is refused, corrected and approved, and DOSH is asked for gates', async ({ browser }, info) => {
  const title = `Headliner ${unique(info)}`;
  const hall = `Main stage ${unique(info)}`;
  const admin = await open(browser, 'admin');
  await go(admin, '/admin/tools/rooms');
  await admin.getByLabel('Name').fill(hall);
  await admin.getByLabel('Type').selectOption('auditorium');
  await admin.getByLabel('Capacity').fill('900');
  await admin.getByRole('button', { name: 'Add room' }).click();
  await expect(admin.getByRole('row').filter({ hasText: hall })).toBeVisible();

  const dope = await open(browser, 'dope');
  await go(dope, '/dept/dope/proshows');
  await dope.getByLabel('Title').fill(title);
  await dope.getByLabel('Venue').selectOption({ label: hall });
  await dope.getByLabel('From').fill(local(6, 18));
  await dope.getByLabel('To', { exact: true }).fill(local(6, 21));
  await dope.getByRole('button', { name: 'Create' }).click();
  const show = dope.getByRole('row').filter({ hasText: title });
  await show.getByRole('button', { name: 'Send for approval' }).click();

  await go(admin, '/admin');
  const pending = admin.locator('section').filter({ has: admin.getByRole('heading', { name: 'Pending approvals' }) }).last().getByRole('row').filter({ hasText: title });
  await pending.getByRole('button', { name: 'Refuse' }).click();
  await pending.getByRole('button', { name: 'Confirm refusal' }).click();
  await expect(pending.getByRole('alert')).toBeVisible(); // a reason is required
  await pending.getByLabel('Reason').fill('Add a rain plan');
  await pending.getByRole('button', { name: 'Confirm refusal' }).click();
  await expect(show).toContainText('Add a rain plan');
  await show.getByRole('button', { name: 'Send for approval' }).click();
  await pending.getByRole('button', { name: 'Approve' }).click();
  await expect(pending).toContainText('Approve the auditorium');
  await pending.getByRole('button', { name: 'Approve' }).click();
  await expect(pending).toHaveCount(0);

  await show.getByRole('link', { name: 'Track progress' }).click();
  const steps = dope.getByRole('list', { name: 'Steps' });
  await expect(steps.getByRole('listitem').filter({ has: dope.getByRole('heading', { name: 'Set the entry gates and times' }) }).last()).toContainText('To do, DOSH');
  await expect(steps).toContainText('After: Set the entry gates and times');
  await expect(dope.getByText(/Approve the pro-show, rejected by .*Add a rain plan/)).toBeVisible();
  expect(await dope.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await dope.screenshot({ path: info.outputPath('tracker.png'), fullPage: true });

  const dosh = await open(browser, 'dosh');
  await go(dosh, '/work');
  await dosh.getByRole('row').filter({ hasText: title }).getByRole('link', { name: 'Open gates' }).click();
  await expect(dosh.getByRole('heading', { level: 1, name: /Gates/ })).toBeVisible();
});

test('Super Admin builds a workflow, and the teams it names carry it out', async ({ browser }, info) => {
  const name = `Stage clean-up ${unique(info)}`;
  const admin = await open(browser, 'admin');
  await go(admin, '/admin/workflows');
  await admin.getByRole('button', { name: 'New workflow' }).click();
  await admin.getByLabel('Workflow name').fill(name);
  await admin.getByLabel('Step name').fill('Count the chairs');
  await admin.getByLabel('Done by').selectOption('rooms');
  await admin.getByRole('button', { name: 'Add a step' }).click();
  await admin.getByLabel('Step name').nth(1).fill('Check the exits');
  await admin.getByLabel('Done by').nth(1).selectOption('security');
  await admin.getByRole('group', { name: 'Starts after' }).nth(1).getByLabel('Count the chairs').check();
  await admin.getByRole('button', { name: 'Create workflow' }).click();
  await admin.getByLabel('Workflow to start').selectOption({ label: name });
  await admin.getByLabel('What it is for').fill(`${name} day one`);
  await admin.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(admin.getByRole('heading', { level: 1, name: `${name} day one` })).toBeVisible();

  const controlz = await open(browser, 'controlz');
  await go(controlz, '/work');
  const mine = controlz.getByRole('row').filter({ hasText: name }).filter({ has: controlz.getByRole('button', { name: 'Mark done' }) });
  await mine.getByRole('button', { name: 'Mark done' }).click();
  await mine.getByRole('button', { name: 'Save and finish' }).click();
  await expect(mine).toHaveCount(0);
  await expect(admin.getByText(/Count the chairs, completed by/)).toBeVisible(); // live, without a reload
  const next = admin.getByRole('list', { name: 'Steps' }).getByRole('listitem').filter({ has: admin.getByRole('heading', { name: 'Check the exits' }) }).last();
  await next.getByRole('button', { name: 'Assign' }).click();
  await next.getByRole('button', { name: 'Save person' }).click();
  await expect(next.getByRole('button', { name: 'Reassign' })).toBeVisible();
});

test('a help ticket with a photo reaches its department and the answer comes back live', async ({ browser }, info) => {
  const subject = `Lost bottle ${unique(info)}`;
  const student = await open(browser, 'student');
  await go(student, '/help');
  await student.getByLabel('About').selectOption('wallet');
  await student.getByLabel('Subject').fill(subject);
  await student.getByLabel('What happened').fill('It is blue.');
  await student.getByLabel('Photo (optional)').setInputFiles({
    name: 'p.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
  });
  await student.getByRole('button', { name: 'Send ticket' }).click();
  await expect(student.getByRole('heading', { level: 1, name: subject })).toBeVisible();

  const dosm = await open(browser, 'dosm');
  await go(dosm, '/help/queue');
  await dosm.getByRole('link', { name: subject }).click();
  await dosm.getByLabel('Status').selectOption('resolved');
  await dosm.getByLabel('Resolution (needed to resolve)').fill('Found at the counter');
  await dosm.getByRole('button', { name: 'Update ticket' }).click();
  await expect(student.getByText('Found at the counter')).toBeVisible();
});

test('an emergency alert reaches an open screen', async ({ browser }, info) => {
  const title = `Medical diversion ${unique(info)}`;
  const guest = await open(browser, 'guest');
  await go(guest, '/bulletin');
  const dosh = await open(browser, 'dosh');
  await go(dosh, '/dept/dosh/announce');
  dosh.on('dialog', (d) => void d.accept());
  const form = dosh.locator('section').filter({ has: dosh.getByRole('heading', { name: 'Emergency broadcast' }) }).last();
  await form.getByLabel('Type').selectOption('medical');
  await form.getByLabel('Headline').fill(title);
  await form.getByLabel('What people should do').fill('Keep the path clear.');
  await form.getByRole('button', { name: 'Send emergency alert' }).click();
  await expect(guest.getByRole('heading', { name: title })).toBeVisible();
});

test('cash taken offline waits on the device, then is credited once', async ({ browser, request }) => {
  const payer = await person(request, 'student');
  const student = await openAs(browser, payer);
  await go(student, '/wallet');
  await expect(student.getByText('₹0.00')).toBeVisible();

  const dosm = await openAs(browser, await operator(request));
  await go(dosm, '/dept/dosm/counter');
  await dosm.getByRole('button', { name: 'Open shift' }).click();
  await expect(dosm.getByRole('button', { name: 'Close shift' })).toBeVisible();
  await dosm.context().setOffline(true);
  await expect(dosm.getByText('Offline. Cash refills are saved')).toBeVisible();
  await dosm.getByLabel('Student ID or email').fill(payer);
  await dosm.getByLabel('Amount in rupees').fill('150');
  await dosm.getByRole('button', { name: 'Record refill' }).click();
  await expect(dosm.getByText('NOT spendable until it syncs')).toBeVisible();
  await expect(dosm.getByRole('heading', { name: 'Waiting to sync (1)' })).toBeVisible();
  await expect(student.getByText('₹0.00')).toBeVisible();
  await expect(dosm.getByLabel('Paid by').locator('option')).toHaveText(['Cash']); // no SWD offline
  // The record outlives the page, and the operator cannot leave it behind.
  await dosm.evaluate(() => navigator.serviceWorker.ready);
  await dosm.reload();
  await expect(dosm.getByRole('heading', { name: 'Waiting to sync (1)' })).toBeVisible();
  await expect(dosm.getByLabel('Connection and sync')).toContainText('Offline');
  await dosm.screenshot({ path: test.info().outputPath('counter-offline.png'), fullPage: true });
  await dosm.getByRole('button', { name: 'Sign out' }).click();
  await expect(dosm.getByText('1 record on this device has not reached the server')).toBeVisible();

  await dosm.context().setOffline(false);
  await expect(dosm.getByRole('heading', { name: /Waiting to sync/ })).toHaveCount(0);
  await expect(student.getByText('₹150.00', { exact: true })).toBeVisible();
  await expect(dosm.getByLabel('Connection and sync')).toContainText('Sync completed');
  await dosm.reload(); // opening again sends nothing twice
  await expect(dosm.getByLabel('Connection and sync')).toContainText('0 waiting to sync');
  await expect(student.getByText('₹150.00', { exact: true })).toBeVisible();
});

const people = ['admin', 'student', 'guest', 'guard', 'controlz', 'dosh', 'dosm', 'dora', 'dope', 'club', 'vendor'];
for (const name of people) {
  test(`every screen ${name} can reach loads cleanly`, async ({ browser }) => {
    const page = await open(browser, name);
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const workspaces = page.getByLabel('Workspace');
    const ids = await workspaces.count() ? await workspaces.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value)) : [''];
    for (const id of ids) {
      if (id) await workspaces.selectOption(id);
      const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('link');
      const paths = await nav.evaluateAll((links) => links.map((l) => l.getAttribute('href')!));
      for (const path of paths) {
        await go(page, path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.getByText('Loading')).toHaveCount(0);
        await expect(page.getByRole('alert'), path).toHaveCount(0);
        await expect(page.getByRole('heading', { name: /No access|Page not found/ }), path).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${path} overflows`).toBeLessThanOrEqual(0);
        await page.screenshot({ path: test.info().outputPath(`${path.replace(/\W+/g, '-')}.png`), fullPage: true });
      }
    }
    expect(problems).toEqual([]);
  });
}
