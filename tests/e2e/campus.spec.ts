/** The campus map: one set of places, layers and directions, drawn in 3D or from above. */
import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { call, closeWindows, hours, noOverflow, open, person } from './gate.ts';

test.afterEach(closeWindows);
const label = (page: Page, name: string | RegExp) => page.getByRole('button', { name }).locator('visible=true').first();
const dosh = 'dosh@students.atmos.example';

test('anyone can find a place, read about it and get directions, without an account', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByRole('link', { name: 'Open the campus map' }).click();
  await expect(page.locator('canvas')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Building heights are not confirmed', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'OpenStreetMap contributors' })).toBeVisible();

  await page.getByRole('searchbox').fill('registration');
  await page.getByRole('list', { name: 'Search results' }).getByRole('button', { name: /LTC Lobby/ }).click();
  const panel = page.getByRole('complementary', { name: 'LTC Lobby' });
  await expect(label(page, /^LTC Lobby\s*\d+ stalls? open/)).toBeInViewport();
  await expect(panel).toContainText('Medical help');
  await expect(panel.getByText(/^In F Block/)).toBeVisible();
  await page.waitForTimeout(1500); // the view flies there
  await page.screenshot({ path: info.outputPath('place.png') });

  await panel.getByRole('button', { name: 'Directions to here' }).click();
  await page.getByLabel('From', { exact: true }).selectOption({ label: 'Campus gate (G01)' });
  await expect(page.getByText(/^About \d+ m, \d+ min on foot$/)).toBeVisible();
  await expect(page.getByText('Step-free routes have not been confirmed', { exact: false })).toBeVisible();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: info.outputPath('route.png') });
  await noOverflow(page);

  // The view from above keeps the same place and directions.
  await page.getByRole('button', { name: '2D view' }).click();
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(page.getByRole('application', { name: /from above/ })).toBeVisible();
  await expect(page.getByText(/^About \d+ m/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('flat.png') });
  expect(errors).toEqual([]);
});

test('a phone without 3D gets the map from above, and it moves, zooms and opens buildings', async ({ page }) => {
  await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind.startsWith('webgl') ? null : (real as (...a: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof real;
  });
  await page.goto('/map');
  const map = page.getByRole('application', { name: /from above/ });
  await expect(map).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
  const drawn = () => map.locator('g').first().getAttribute('transform');
  const before = await drawn();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(drawn).not.toBe(before);
  const zoomed = await drawn();
  await map.press('ArrowRight');
  await expect.poll(drawn).not.toBe(zoomed);
  // Choosing 3D here explains why it is not shown.
  await page.getByRole('button', { name: '3D view' }).click();
  await expect(page.getByText('The 3D view does not work on this device', { exact: false })).toBeVisible();
  await expect(map).toBeVisible();
});

test('each person sees only their own layers', async ({ browser, request }) => {
  const t = randomUUID().slice(0, 5);
  const [controlz, security] = await Promise.all([call(request, 'controlz@students.atmos.example'), call(request, dosh)]);
  await security('POST', '/gates', { name: `Lawn gate ${t}`, categories: ['student', 'gold'], place: 'G02' });
  await controlz('POST', '/spaces', { name: `Test hall ${t}`, kind: 'room', capacity: 20, place: 'A05' });
  const at = async (email: string, place: string) => { const p = await open(browser, email); await p.goto(`/map?view=2d&place=${place}`); return p.getByRole('complementary'); };

  const staff = await at(dosh, 'G02');
  await expect(staff.getByRole('listitem').filter({ hasText: `Lawn gate ${t}` })).toContainText('Last hour: 0 admitted, 0 refused.');
  const student = await person(request, 'student');
  const reader = await at(student, 'G02');
  await expect(reader).toContainText(`Lawn gate ${t}`);
  await expect(reader).not.toContainText('Last hour');
  await expect(await at('controlz@students.atmos.example', 'A05')).toContainText(`Test hall ${t}: free`);
  const outsider = await at(student, 'A05');
  await expect(outsider).toBeVisible();
  await expect(outsider).not.toContainText(`Test hall ${t}`);
});

test('DOSH gives a guest a hostel room, and the guest gets directions to it', async ({ browser, request }, info) => {
  const t = randomUUID().slice(0, 5);
  const email = await person(request, 'guest', `Visitor ${t}`);
  const staff = await open(browser, dosh);
  await staff.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Accommodation' }).click();
  await expect(staff.getByRole('button', { name: 'Add room' })).toBeVisible();
  const security = await call(request, dosh);
  const { id: unitId } = await security('POST', '/accommodation/units', { buildingName: 'Gautam Bhavan', roomLabel: `T${t}`, capacity: 1 });
  const [{ id: guestId }] = (await security('GET', '/accommodation/guests')).filter((g: { email: string }) => g.email === email);
  await security('POST', '/accommodation/allocations', { unitId, guestId, from: hours(-1), to: hours(20) });

  const guest = await open(browser, email);
  await guest.goto('/stay');
  await guest.getByRole('link', { name: 'Directions on the campus map' }).click();
  await guest.getByLabel('From', { exact: true }).selectOption({ label: 'Campus gate (G01)' });
  await expect(guest.getByLabel('To', { exact: true })).toHaveValue('B67');
  await expect(guest.getByText(/^About \d+ m/)).toBeVisible();
  await guest.getByRole('button', { name: 'Close directions' }).click();
  await expect(guest.getByRole('complementary', { name: 'Gautam Bhavan' })).toContainText(`Room T${t}`);
  await expect(label(guest, /^Gautam Bhavan\s*Your room/)).toBeInViewport(); // on the map, not behind a panel
  await guest.waitForTimeout(1500); // the view flies there
  await noOverflow(guest);
  await guest.screenshot({ path: info.outputPath('stay-map.png') });
});

test('DOSH keeps a route for a pro-show, others are led around it, and it opens again', async ({ browser, request }, info) => {
  const name = `Artist lane ${randomUUID().slice(0, 5)}`;
  const at = (n: number) => { const d = new Date(Date.now() + n * 3_600_000); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
  const page = await open(browser, dosh);
  await page.goto('/map?view=2d&from=B66&to=V21');
  await page.getByText('Keep this route for certain passes').click();
  const form = page.locator('form').filter({ has: page.getByRole('button', { name: 'Keep this route', exact: true }) });
  await form.getByLabel('Route name').fill(name);
  await form.getByLabel('Artist').check();
  await form.getByLabel('From', { exact: true }).fill(at(-1));
  await form.getByLabel('To', { exact: true }).fill(at(2));
  await form.getByRole('button').click();
  await expect(page.getByText('Saved. People see it on the map now.')).toBeVisible();

  const student = await open(browser, await person(request, 'student'));
  await student.goto('/map?view=2d&from=B66&to=V21');
  await expect(student.getByText(new RegExp(`(Goes around|no open way now:) .*${name}`))).toBeVisible();
  const layers = student.getByRole('button', { name: 'Layers' });
  if (await layers.getAttribute('aria-expanded') === 'false') await layers.click();
  await expect(student.getByText(`${name}: not for you`)).toBeVisible();
  await expect(student.getByText('Keep this route for certain passes')).toHaveCount(0);
  await student.screenshot({ path: info.outputPath('kept.png') });

  if (await page.getByRole('button', { name: 'Layers' }).getAttribute('aria-expanded') === 'false') await page.getByRole('button', { name: 'Layers' }).click();
  page.on('dialog', (d) => void d.accept());
  await page.getByRole('listitem').filter({ hasText: name }).getByRole('button', { name: 'Open to everyone' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: name })).toHaveCount(0);
  await expect(student.getByText(`${name}: not for you`)).toHaveCount(0); // without a reload
});

test('directions keep working without a connection', async ({ page, context }, info) => {
  await page.goto('/map?view=2d');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('Places and directions still work', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Directions' }).click();
  await page.getByLabel('From', { exact: true }).selectOption({ label: 'Library' });
  await page.getByLabel('To', { exact: true }).selectOption({ label: 'Medical Center' });
  await expect(page.getByText(/^About \d+ m/)).toBeVisible();
  await expect(label(page, 'Library')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('offline.png') });
});
