/** Shared by the entry and offline tests. */
import { randomUUID } from 'node:crypto';
import { type APIRequestContext, type Browser, expect, type Page } from '@playwright/test';

export const PASSWORD = 'Atmos-demo-2026!';
export const API = '/api/v1';
export const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();

/** Finished tests must not leave open windows behind: each one goes on reloading at every change. */
export const closeWindows = async ({ browser }: { browser: Browser }) => { await Promise.all(browser.contexts().map((c) => c.close())); };

export async function call(request: APIRequestContext, email: string, password = PASSWORD) {
  const { accessToken } = await (await request.post(`${API}/auth/login`, { data: { email, password } })).json();
  return async (method: string, path: string, data?: object) => {
    const r = await request.fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${accessToken}` }, ...(data && { data }) });
    if (!r.ok()) throw new Error(`${method} ${path}: ${r.status()} ${await r.text()}`);
    return r.status() === 204 ? null : r.json();
  };
}
export async function signIn(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}
export async function open(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await signIn(page, email);
  return page;
}
export async function go(page: Page, path: string) {
  await page.evaluate((to) => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, path);
}
export const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

export async function person(request: APIRequestContext, kind: 'student' | 'guest', fullName = 'Zebulon Quixote') {
  const email = `${randomUUID()}@${kind === 'student' ? 'students.atmos.example' : 'visitor.example'}`;
  const r = await request.post(`${API}/auth/register/${kind}`, { data: { email, password: PASSWORD, fullName, ...(kind === 'student' && { studentId: `T${randomUUID().slice(0, 8)}` }) } });
  expect(r.ok()).toBe(true);
  return email;
}

/** A fest day covering now. Shared by tests running at the same time, so whoever is first makes it. */
export async function today(dosh: Awaited<ReturnType<typeof call>>) {
  const find = async () => ((await dosh('GET', '/fest-days')) as { id: string; from: string; to: string }[]).find((d) => new Date(d.from) < new Date() && new Date(d.to) > new Date());
  return await find() ?? await dosh('POST', '/fest-days', { label: 'Test day', from: hours(-3), to: hours(5) }).catch(async () => (await find())!) as { id: string };
}
export async function newGuard(request: APIRequestContext, fullName: string) {
  const email = `${randomUUID()}@atmos.example`;
  const made = await (await call(request, 'admin@atmos.example'))('POST', '/admin/guards', { email, fullName });
  await (await call(request, email, made.temporaryPassword))('POST', '/me/password', { currentPassword: made.temporaryPassword, newPassword: PASSWORD });
  return { id: made.id as string, email };
}
/** Their own refill operator. One operator has one cash shift, so tests running side by side must not share one. */
export async function operator(request: APIRequestContext) {
  const email = await person(request, 'student', 'Counter Operator');
  const admin = await call(request, 'admin@atmos.example');
  const [user] = await admin('GET', `/admin/users?role=student&q=${email}`);
  const dosm = (await admin('GET', '/admin/departments')).departments.find((d: { key: string }) => d.key === 'dosm');
  await admin('POST', '/admin/memberships', { kind: 'department', targetId: dosm.id, userId: user.id, permissions: ['wallet.lookup', 'refills.cash', 'refills.swd'] });
  return email;
}
/** A gate open for campus entry now, with its own guard signed in and on shift. */
export async function gate(browser: Browser, request: APIRequestContext) {
  const dosh = await call(request, 'dosh@students.atmos.example');
  const day = await today(dosh);
  const name = `Test gate ${randomUUID().slice(0, 5)}`;
  const { id } = await dosh('POST', '/gates', { name, categories: ['student', 'silver', 'gold', 'performer', 'artist', 'vip', 'visitor'] });
  await dosh('PATCH', `/gates/${id}`, { status: 'open' });
  const group = await dosh('POST', `/gates/${id}/scanner-groups`, { name: 'A' });
  await dosh('POST', '/entry-windows', { gateId: id, festDayId: day.id, from: hours(-1), to: hours(3) });
  const { id: guardId, email } = await newGuard(request, 'Test Guard');
  await dosh('POST', '/guard-assignments', { guardId, scannerGroupId: group.id, from: hours(-1), to: hours(3) });
  const page = await open(browser, email);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByText('Admitting now: campus entry.')).toBeVisible();
  await startScanning(page);
  return page;
}
/** The guard's one-time set-up of their phone. */
export async function startScanning(page: Page) {
  await page.getByLabel('Name for this phone').fill('Test phone');
  await page.getByRole('button', { name: 'Use this phone to scan' }).click();
  await expect(page.getByRole('button', { name: 'Scan with camera' })).toBeVisible();
  await expect(page.getByText(/Works offline until/)).toBeVisible();
}
export const code = (page: Page) => page.getByRole('img', { name: 'Entry pass code' });
export async function openPass(page: Page) {
  await go(page, '/passes');
  await page.getByRole('link', { name: 'Show pass' }).first().click();
  await expect(code(page)).toBeVisible();
}
export const present = async (guard: Page, picture: Buffer) => guard.getByLabel('Choose a photo of the code').setInputFiles({ name: 'pass.png', mimeType: 'image/png', buffer: picture });
