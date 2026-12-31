/** Whole journeys through the screens, from the person who asks to the person who sees the result. */
import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { call, code, go, hours, newGuard, noOverflow, open, openPass, operator, person, present, startScanning, today, closeWindows } from './gate.ts';

test.afterEach(closeWindows);

const tag = () => randomUUID().slice(0, 6);
const student = (name: string) => `${name}@students.atmos.example`;
/** An instant as a datetime-local input shows it. */
const at = (n: number) => { const d = new Date(Date.now() + n * 3_600_000); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const form = (page: Page, button: string) => page.locator('form').filter({ has: page.getByRole('button', { name: button, exact: true }) });
const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });
async function fill(page: Page, button: string, values: Record<string, string>) {
  const f = form(page, button);
  for (const [label, value] of Object.entries(values)) await f.getByLabel(label, { exact: true }).fill(value);
  return f;
}

test('the home page shows the fest from its records, and invents nothing', async ({ page, request }, info) => {
  await today(await call(request, student('dosh')));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'ATMOS' })).toBeVisible();
  await expect(page.getByText(/^On now: /)).toBeVisible();
  for (const name of ['Pro-shows', 'Events', 'Getting in']) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(page.locator('main')).not.toContainText('construction');
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath('home.png'), fullPage: true });
  await page.getByRole('link', { name: 'Get tickets' }).click(); // asks for an account first
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('a room is requested, discussed and booked, and equipment goes out and comes back', async ({ browser }, info) => {
  const t = tag();
  const [room, kit, purpose] = [`Practice room ${t}`, `Amplifier ${t}`, `Band practice ${t}`];
  const controlz = await open(browser, student('controlz'));
  await go(controlz, '/dept/controlz/rooms');
  await (await fill(controlz, 'Add room', { Name: room, Capacity: '30' })).getByRole('button').click();
  await expect(row(controlz, room)).toContainText('Free');

  const club = await open(browser, student('club'));
  await club.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Requests' }).click();
  const ask = await fill(club, 'Send request', { Purpose: purpose, People: '12', From: at(48), To: at(50) });
  await ask.getByLabel('Room').selectOption({ label: `${room} (30)` });
  await ask.getByRole('button').click();
  await row(controlz, purpose).getByRole('button', { name: 'Messages' }).click(); // arrives without a reload
  await (await fill(controlz, 'Send message', { Message: 'Please leave the chairs stacked' })).getByRole('button').click();
  await row(controlz, purpose).getByRole('button', { name: 'Approve' }).click();
  await expect(row(club, purpose)).toContainText('confirmed');
  await row(club, purpose).getByRole('button', { name: 'Messages' }).click();
  await expect(club.getByText('Please leave the chairs stacked')).toBeVisible();

  // The same room cannot be given away twice.
  const again = await fill(controlz, 'Assign room', { Purpose: 'Second booking', People: '5', From: at(49), To: at(51) });
  await again.getByLabel('Room').selectOption({ label: room });
  await again.getByRole('button').click();
  await expect(again.getByRole('alert')).toContainText('overlaps');

  await go(controlz, '/dept/controlz/equipment');
  await (await fill(controlz, 'Add item', { Name: kit, Category: 'Sound', 'How many': '3' })).getByRole('button').click();
  await expect(row(controlz, kit)).toBeVisible();
  const want = await fill(club, 'Request equipment', { Quantity: '2', From: at(48), To: at(50) });
  await want.getByLabel('Item').selectOption({ label: `${kit} (3 free now)` });
  await want.getByRole('button').click();
  await row(controlz, kit).getByRole('button', { name: 'Allocate' }).click();
  await row(controlz, kit).getByRole('button', { name: 'Issue' }).click();
  await row(controlz, kit).getByRole('button', { name: 'Returned' }).click();
  await expect(row(controlz, kit).filter({ hasText: 'returned' })).toBeVisible();
  await noOverflow(controlz);
  await controlz.screenshot({ path: info.outputPath('equipment.png'), fullPage: true });
});

test('a pro-show gets places, gates and a guard; a student claims one and is admitted once', async ({ browser, request }, info) => {
  test.slow();
  const t = tag();
  const [title, gateName, guardName, band] = [`Night ${t}`, `Show gate ${t}`, `Guard ${t}`, `Band ${t}`];
  const [admin, dope, doshApi] = await Promise.all([call(request, 'admin@atmos.example'), call(request, student('dope')), call(request, student('dosh'))]);
  await today(doshApi);
  const stage = await admin('POST', '/spaces', { name: `Stage ${t}`, kind: 'auditorium', capacity: 500, place: 'X01' });
  const show = await dope('POST', '/proshows', { title, from: hours(0.5), to: hours(3), spaceId: stage.id, goldEligible: true, needsWallet: false });
  await dope('POST', `/proshows/${show.id}/performers`, { name: band });

  // DoPE decides who may come and how many.
  const dopePage = await open(browser, student('dope'));
  await go(dopePage, '/dept/dope/proshows');
  await row(dopePage, title).getByRole('button', { name: 'Manage' }).click();
  await (await fill(dopePage, 'Save places', { 'Venue limit': '10', 'Gold ticket places': '5', 'Student places': '1' })).getByRole('button').click();
  await expect(row(dopePage, title)).toContainText('0 of 1');
  await row(dopePage, title).getByRole('button', { name: 'Send for approval' }).click();
  await expect(row(dopePage, title)).toContainText('submitted');
  await admin('POST', `/proshows/${show.id}/decision`, { decision: 'approve' });
  const booking = (await admin('GET', '/reservations')).find((r: { space: string }) => r.space === `Stage ${t}`);
  await admin('POST', `/reservations/${booking.id}/decision`, { decision: 'approve' });

  // DOSH sets up the gate and puts a guard on it.
  const guard = await newGuard(request, guardName);
  const dosh = await open(browser, student('dosh'));
  await go(dosh, '/dept/dosh/gates');
  const add = await fill(dosh, 'Add gate', { 'Gate name': gateName });
  await add.getByLabel('student', { exact: true }).check();
  await add.getByLabel('Where on the campus map').selectOption({ label: 'Library' });
  await add.getByRole('button').click();
  await row(dosh, gateName).getByRole('button', { name: 'Open', exact: true }).click();
  const group = await fill(dosh, 'Add group', { 'Group name': 'A' });
  await group.getByLabel('Gate', { exact: true }).selectOption({ label: gateName });
  await group.getByRole('button').click();
  const window = await fill(dosh, 'Add window', { From: at(-1), To: at(2) });
  await window.getByLabel('Gate', { exact: true }).selectOption({ label: gateName });
  await window.getByLabel('For', { exact: true }).selectOption({ label: title });
  await window.getByRole('button').click();
  await expect(row(dosh, gateName).filter({ hasText: title })).toBeVisible();
  await dosh.getByRole('button', { name: 'Assign a guard' }).click();
  const shift = await fill(dosh, 'Assign', { From: at(-1), To: at(2) });
  await shift.getByLabel('Guard', { exact: true }).selectOption({ label: guardName });
  await shift.getByLabel('Gate and group').selectOption({ label: `${gateName}, A` });
  await shift.getByRole('button').click();
  await expect(row(dosh, guardName)).toBeVisible();
  await noOverflow(dosh);
  await dosh.screenshot({ path: info.outputPath('gates.png'), fullPage: true });
  await go(dosh, '/dept/dosh');
  const plan = row(dosh, title).filter({ has: dosh.getByRole('button', { name: 'Mark done' }) });
  await plan.getByRole('button', { name: 'Mark done' }).click();
  await plan.getByRole('button', { name: 'Save and finish' }).click();
  await expect(plan).toHaveCount(0);
  await row(dopePage, title).getByRole('button', { name: 'Publish' }).click();
  await expect(row(dopePage, title)).toContainText('published');

  // The public sees the artist; one student gets the one place, the next is told there is none.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto('/');
  await expect(visitor.getByRole('heading', { name: band })).toBeVisible();
  const fan = await open(browser, await person(request, 'student'));
  await go(fan, `/events/${show.id}`);
  await fan.getByRole('button', { name: 'Claim student pass (1 left)' }).click();
  await expect(fan.getByRole('link', { name: 'Show my pass' })).toBeVisible();
  // The map shows the show at its venue, and which gate to use.
  await fan.getByRole('link', { name: 'Show on map' }).click();
  const venue = fan.getByRole('complementary', { name: 'Library Lawns' });
  await expect(venue).toContainText(title);
  await expect(venue).toContainText(`Enter at ${gateName}`);
  await venue.getByRole('link', { name: title }).click();
  await expect(fan.getByRole('heading', { level: 1, name: title })).toBeVisible();
  const late = await open(browser, await person(request, 'student'));
  await go(late, `/events/${show.id}`);
  await expect(late.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(late.getByRole('button', { name: /Claim/ })).toHaveCount(0);
  const guest = await open(browser, await person(request, 'guest'));
  await go(guest, `/events/${show.id}`);
  await expect(guest.getByText(/Gold/)).toBeVisible();

  const phone = await open(browser, guard.email);
  await expect(phone.getByRole('heading', { level: 1, name: gateName })).toBeVisible();
  await startScanning(phone);
  await go(fan, '/passes');
  await fan.getByRole('listitem').filter({ hasText: title }).getByRole('link', { name: 'Show pass' }).click();
  await expect(code(fan)).toBeVisible();
  await present(phone, await code(fan).screenshot());
  await expect(phone.getByText('Admit', { exact: true })).toBeVisible();
  await phone.getByRole('button', { name: 'Next person' }).click();
  await present(phone, await code(fan).screenshot());
  await expect(phone.getByText('Refuse', { exact: true })).toBeVisible();
  // A campus pass does not open the show.
  await openPass(late);
  await phone.getByRole('button', { name: 'Next person' }).click();
  await present(phone, await code(late).screenshot());
  await expect(phone.getByText('Refuse', { exact: true })).toBeVisible();
});

test('the counter adds cash and SWD money, and SWD never to a guest', async ({ browser, request }, info) => {
  const [studentEmail, guestEmail] = [await person(request, 'student'), await person(request, 'guest')];
  const [pupil, guest, counter] = [await open(browser, studentEmail), await open(browser, guestEmail), await open(browser, await operator(request))];
  for (const p of [pupil, guest]) { await go(p, '/wallet'); await expect(p.getByText('₹0.00')).toBeVisible(); }
  await go(counter, '/dept/dosm/counter');
  await (await fill(counter, 'Open shift', { 'Opening float, in rupees': '100' })).getByRole('button').click();
  await expect(counter.getByRole('button', { name: 'Close shift' })).toBeVisible();
  const take = async (account: string, amount: string, method: string) => {
    const f = await fill(counter, 'Record refill', { 'Student ID or email': account, 'Amount in rupees': amount });
    await f.getByLabel('Paid by').selectOption(method);
    await f.getByRole('button').click();
  };
  await take(guestEmail, '250', 'cash');
  await expect(counter.getByText(/₹250.00 added. Receipt R-/)).toBeVisible();
  await expect(guest.getByText('₹250.00', { exact: true })).toBeVisible();
  await take(studentEmail, '300', 'swd');
  await expect(counter.getByText('mock: no real deduction', { exact: false })).toBeVisible();
  await expect(pupil.getByText('₹300.00', { exact: true })).toBeVisible();
  await take(guestEmail, '300', 'swd');
  await expect(form(counter, 'Record refill').getByRole('alert')).toContainText('students only');
  await (await fill(counter, 'Close shift', { 'Cash counted, in rupees': '350' })).getByRole('button').click();
  await expect(counter.getByText('Expected ₹350.00, counted ₹350.00.', { exact: false })).toBeVisible();
  await expect(guest.getByText('₹250.00', { exact: true })).toBeVisible();
  await noOverflow(counter);
  await counter.screenshot({ path: info.outputPath('counter.png'), fullPage: true });
});

test('a guest is given a room and is told, without invented directions', async ({ browser, request }, info) => {
  const t = tag();
  const email = await person(request, 'guest', `Visitor ${t}`);
  const guest = await open(browser, email);
  await go(guest, '/stay');
  await expect(guest.getByText('No accommodation has been allocated to you.', { exact: false })).toBeVisible();
  const admin = await open(browser, 'admin@atmos.example');
  await go(admin, '/admin/accommodation');
  await (await fill(admin, 'Add room', { 'Building name': `Test house ${t}`, Room: '7', Beds: '1', 'Arrival instructions for the guest (optional)': 'Collect the key at reception' })).getByRole('button').click();
  await expect(row(admin, `Test house ${t}`)).toContainText('0 of 1');
  const allocate = await fill(admin, 'Allocate', { From: at(-1), To: at(20) });
  await allocate.getByLabel('Guest').selectOption({ label: `Visitor ${t} (${email})` });
  await allocate.getByLabel('Room').selectOption({ label: `Test house ${t}, 7` });
  await allocate.getByRole('button').click();

  await expect(guest.getByRole('heading', { name: `Test house ${t}, room 7` })).toBeVisible(); // by itself
  await expect(guest.getByText('Collect the key at reception')).toBeVisible();
  await expect(guest.getByText('this location is not on the campus map', { exact: false })).toBeVisible();
  await noOverflow(guest);
  await guest.screenshot({ path: info.outputPath('stay.png'), fullPage: true });
  await guest.getByRole('link', { name: /^Alerts\s*\d/ }).click();
  await guest.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(guest.getByRole('link', { name: 'Alerts', exact: true })).toBeVisible();
  // Another guest sees nothing of it.
  const other = await open(browser, await person(request, 'guest'));
  await go(other, '/stay');
  await expect(other.getByText('No accommodation has been allocated to you.', { exact: false })).toBeVisible();
  await expect(other.locator('main')).not.toContainText(t);
});

test('an announcement reaches everyone, and a department notice only the department', async ({ browser, request }) => {
  const t = tag();
  const reader = await open(browser, await person(request, 'student'));
  await go(reader, '/bulletin');
  await expect(reader.getByRole('heading', { level: 1, name: 'Bulletin' })).toBeVisible();
  const dosh = await open(browser, student('dosh'));
  await go(dosh, '/dept/dosh/announce');
  const publish = async (headline: string, audience: string) => {
    const f = await fill(dosh, 'Publish', { Headline: headline, Message: 'Details at the gate.' });
    await f.getByLabel('Who sees it').selectOption(audience);
    await f.getByRole('button').click();
    await expect(row(dosh, headline)).toBeVisible();
  };
  await publish(`Staff only ${t}`, 'department');
  await publish(`Shoes on ${t}`, 'public');
  await expect(reader.getByRole('heading', { name: `Shoes on ${t}` })).toBeVisible();
  await expect(reader.getByText(`Staff only ${t}`)).toHaveCount(0);
  await row(dosh, `Shoes on ${t}`).getByRole('button', { name: 'Withdraw' }).click();
  await expect(reader.getByRole('heading', { name: `Shoes on ${t}` })).toHaveCount(0);
});

test('a stall reports its queue and attendees see it, with no waiting time made up', async ({ browser, request }, info) => {
  // Each window size uses its own demo stall, so the two runs do not overwrite each other's report.
  const [account, stall, waiting] = info.project.name === 'desktop' ? ['vendor@atmos.example', 'Demo Chai Stall', '7'] : ['vendor2@atmos.example', null, '9'];
  const vendor = await open(browser, account);
  const name = stall ?? await vendor.getByRole('heading', { level: 1 }).innerText();
  const reader = await open(browser, await person(request, 'guest'));
  await go(reader, '/queues');
  await go(vendor, '/vendor/day');
  const f = form(vendor, 'Report queue');
  await f.getByLabel('Queue').selectOption('high');
  await f.getByLabel(/waiting/i).fill(waiting);
  await f.getByRole('button').click();
  await expect(row(reader, name)).toContainText(`high, ${waiting} waiting`);
  await expect(row(reader, name)).toContainText(/Not enough data|\(estimate\)/);
  await noOverflow(reader);
  await reader.screenshot({ path: info.outputPath('queues.png'), fullPage: true });
});
