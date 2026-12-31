import { encode } from 'uqr';
import jsqr from 'jsqr';
import { describe, expect, it } from 'vitest';
import { approvalKey, payPath } from './payCode.ts';

const origin = 'https://fest.example';
const token = 'a'.repeat(43);
describe('scanned codes', () => {
  it('accepts only this site’s payment codes', () => {
    expect(payPath(`${origin}/pay/s/DEMO-CHAI`, origin)).toBe('/pay/s/DEMO-CHAI');
    expect(payPath(`${origin}/pay/o/${token}`, origin)).toBe(`/pay/o/${token}`);
  });
  it.each(['', 'hello', 'javascript:alert(1)', `https://evil.example/pay/o/${token}`, `${origin}/admin`, `${origin}/pay/o/short`,
    `${origin}/pay/s/../../admin`, `https://fest.example@evil.example/pay/s/A`, `${origin}/pay/s/A/B`])('refuses %s', (text) => expect(payPath(text, origin)).toBeNull());
  it('reads back what the stall’s screen shows', () => {
    const text = `${origin}/pay/o/${token}`;
    const { data, size } = encode(text, { ecc: 'M', border: 4 });
    const scale = 4;
    const side = size * scale;
    const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) if (data[Math.floor(y / scale)]![Math.floor(x / scale)]) pixels.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
    const read = (typeof jsqr === 'function' ? jsqr : (jsqr as { default: typeof jsqr }).default)(pixels, side, side);
    expect(read?.data).toBe(text);
  });
  it('keeps one approval ID per order', () => {
    expect(approvalKey('x')).toBe(approvalKey('x'));
    expect(approvalKey('y')).not.toBe(approvalKey('x'));
  });
});
