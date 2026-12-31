import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { call, code, gate, go, noOverflow, open, openPass, PASSWORD, person, present, today, closeWindows } from './gate.ts';

test.afterEach(closeWindows);

test('a guest buys a ticket, opens the pass, and a guard admits it once', async ({ browser, request }, info) => {
  await (await call(request, 'dope@students.atmos.example'))('PATCH', '/ticket-types/silver', { pricePaise: 50_000, quantity: 100_000, onSale: true, refundCutoffHours: 48 });
  const guard = await gate(browser, request);
  const email = await person(request, 'guest');
  const guest = await open(browser, email);
  await go(guest, '/tickets');
  await guest.getByRole('button', { name: 'Buy Silver' }).click();
  await noOverflow(guest);
  await guest.screenshot({ path: info.outputPath('tickets.png'), fullPage: true });
  await guest.getByRole('button', { name: 'Pay ₹500.00 (mock)' }).click();
  await expect(guest.getByRole('link', { name: 'See passes' })).toBeVisible();
  await openPass(guest);
  await noOverflow(guest);
  await guest.screenshot({ path: info.outputPath('pass.png'), fullPage: true });

  await present(guard, await code(guest).screenshot());
  await expect(guard.getByText('Admit', { exact: true })).toBeVisible();
  await expect(guard.getByText('Silver', { exact: true })).toBeVisible();
  await expect(guard.getByText('ZQ', { exact: true })).toBeVisible();
  const screen = await guard.locator('main').innerText();
  for (const secret of ['Zebulon', 'Quixote', email]) expect(screen).not.toContain(secret);
  await noOverflow(guard);
  await guard.screenshot({ path: info.outputPath('admit.png'), fullPage: true });

  await guard.getByRole('button', { name: 'Next person' }).click();
  await present(guard, await code(guest).screenshot());
  await expect(guard.getByText('Refuse', { exact: true })).toBeVisible();
  await expect(guard.getByText('All entries on this pass are used.')).toBeVisible();
  await guard.screenshot({ path: info.outputPath('refuse.png'), fullPage: true });
  // The guest's own screen follows.
  await go(guest, '/passes');
  await expect(guest.getByText('Used', { exact: false }).first()).toBeVisible();
});

test('the code keeps changing, even without a connection, and a pass lives on one phone', async ({ browser, request }) => {
  await today(await call(request, 'dosh@students.atmos.example'));
  const email = await person(request, 'student');
  const first = await open(browser, email);
  await openPass(first);
  const picture = () => first.evaluate(() => document.querySelector('[aria-label="Entry pass code"] path')!.getAttribute('d'));
  const before = await picture();
  await first.context().setOffline(true);
  await expect.poll(picture, { timeout: 20_000 }).not.toBe(before);
  await first.context().setOffline(false);

  const second = await open(browser, email);
  await go(second, '/passes');
  await second.getByRole('link', { name: 'Show pass' }).first().click();
  await expect(second.getByText('This pass is open on another phone.')).toBeVisible();
  await second.getByRole('button', { name: 'Use this phone instead' }).click();
  await expect(code(second)).toBeVisible();
  await expect(first.getByText('This pass is open on another phone.')).toBeVisible({ timeout: 15_000 });
  await expect(code(first)).toHaveCount(0);
});

test('an invited artist opens the link, signs up and gets passes; accommodation is told', async ({ browser, request }, info) => {
  await today(await call(request, 'dosh@students.atmos.example'));
  const admin = await open(browser, 'admin@atmos.example');
  await go(admin, '/admin/invitations');
  const email = `${randomUUID()}@artist.example`;
  const name = `Artist ${randomUUID().slice(0, 5)}`;
  await admin.getByLabel('Name', { exact: true }).fill(name);
  await admin.getByLabel('Email').fill(email);
  await admin.getByLabel('Invited as').selectOption('artist');
  await admin.getByRole('group', { name: 'Campus entry on' }).getByRole('checkbox').first().check();
  await admin.getByLabel('Needs accommodation').check();
  await admin.getByRole('button', { name: 'Create invitation' }).click();
  const link = await admin.getByText(/\/invite\/[\w-]+$/).innerText();
  await noOverflow(admin);
  await admin.screenshot({ path: info.outputPath('invitations.png'), fullPage: true });

  const guest = await (await browser.newContext()).newPage();
  await guest.goto(link);
  await expect(guest.getByText('Sign in to open your invitation.')).toBeVisible();
  await guest.getByRole('link', { name: 'Create an account' }).click();
  await guest.getByLabel('Full name').fill(name);
  await guest.getByLabel('Email').fill(email);
  await guest.getByLabel('Password').fill(PASSWORD);
  await guest.getByRole('button', { name: 'Create account' }).click();
  await expect(guest.getByRole('heading', { level: 1, name: `Welcome, ${name}` })).toBeVisible();
  await guest.getByRole('button', { name: 'Accept invitation' }).click();
  await guest.getByRole('link', { name: 'See my passes' }).click();
  await expect(guest.getByText('Artist.', { exact: false }).first()).toBeVisible();
  await go(guest, '/stay');
  await expect(guest.getByText('Your accommodation is being arranged.')).toBeVisible();
  await go(admin, '/admin/accommodation');
  await expect(admin.getByRole('cell', { name }).first()).toBeVisible();
});

test('a school books together, one person joins by link, and each has their own pass', async ({ browser, request }, info) => {
  await today(await call(request, 'dosh@students.atmos.example'));
  await (await call(request, 'dope@students.atmos.example'))('PATCH', '/ticket-types/silver', { pricePaise: 50_000, quantity: 100_000, onSale: true, refundCutoffHours: 48 });
  const leader = await open(browser, await person(request, 'guest', 'Leela Teacher'));
  await go(leader, '/tickets');
  await leader.getByLabel('Group or school name').fill('Test School');
  await leader.getByLabel('Type').selectOption('school');
  await leader.getByRole('button', { name: 'Create group' }).click();
  await expect(leader.getByRole('heading', { level: 1, name: 'Test School' })).toBeVisible();
  await leader.getByLabel('Names, one on each line').fill('Asha Rao\nBela Sen');
  await leader.getByRole('button', { name: 'Add to group' }).click();
  const link = await leader.getByText(/\/join\/[\w-]+$/).innerText();

  const member = await open(browser, await person(request, 'guest', 'Chetan Das'));
  await go(member, new URL(link).pathname);
  await member.getByRole('button', { name: 'Ask to join' }).click();
  await expect(member.getByText('You have asked to join.')).toBeVisible();
  await leader.getByRole('button', { name: 'Approve' }).click();
  await leader.getByRole('button', { name: 'Choose all 3' }).click();
  await noOverflow(leader);
  await leader.screenshot({ path: info.outputPath('group.png'), fullPage: true });
  await leader.getByRole('button', { name: 'Buy Silver for 3 (₹1500.00)' }).click();
  await leader.getByRole('button', { name: 'Pay ₹1500.00 (mock)' }).click();
  await expect(leader.getByRole('cell', { name: 'Silver, Chetan Das' })).toBeVisible();
  await go(leader, '/passes');
  await expect(leader.getByText('Campus entry, Asha Rao').first()).toBeVisible();
  await expect(leader.getByText('Campus entry, Bela Sen').first()).toBeVisible();
  await expect(leader.getByText('Chetan Das')).toHaveCount(0);
  await openPass(member);
  await expect(member.getByText(/Booking S-/)).toBeVisible();
});
