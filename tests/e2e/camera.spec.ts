import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { encode } from 'uqr';

/** A short video of a stall's printed code, which Chrome plays as if it were the camera. */
const video = 'test-results/camera/stall.y4m';
function film(text: string) {
  const { data, size } = encode(text, { ecc: 'M', border: 4 });
  const [w, h, scale] = [640, 480, Math.floor(400 / size)];
  const luma = Buffer.alloc(w * h, 200);
  const [left, top] = [(w - size * scale) >> 1, (h - size * scale) >> 1];
  for (let y = 0; y < size * scale; y++) for (let x = 0; x < size * scale; x++) luma[(top + y) * w + left + x] = data[Math.floor(y / scale)]![Math.floor(x / scale)] ? 20 : 235;
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, Buffer.alloc((w * h) / 2, 128)]);
  mkdirSync('test-results/camera', { recursive: true });
  writeFileSync(video, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F10:1 Ip A1:1 C420jpeg\n`), ...Array<Buffer>(10).fill(frame)]));
}
test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${process.cwd()}/${video}`] } });
test.beforeAll(() => film('http://localhost:4300/pay/s/DEMO-DOSA'));

test('the camera reads a stall’s code and opens its menu', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('guest@atmos.example');
  await page.getByLabel('Password').fill('Atmos-demo-2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Pay', exact: true }).click();
  await page.getByRole('button', { name: 'Scan with camera' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Demo Dosa Stall' })).toBeVisible();
});
