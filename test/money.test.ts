import { describe, expect, it } from 'vitest';
import { formatMoney, parseMoney } from '../src/domain/money.js';

describe('money', () => {
  it.each([
    ['0.10', 'USD', 10], ['-1234.5', 'USD', -123450], ['+7', 'EUR', 700], ['1500', 'JPY', 1500],
    ['1.234', 'KWD', 1234], ['-0.00', 'USD', 0], ['90071992547409.91', 'USD', 9007199254740991],
  ])('parses %s %s', (text, ccy, minor) => { expect(parseMoney(text, ccy)).toBe(minor); });

  it.each([['1.005', 'USD'], ['1.5', 'JPY'], ['1e5', 'USD'], ['1,000', 'USD'], ['', 'USD'], ['NaN', 'USD'], ['1', 'XXX'], ['90071992547409.92', 'USD']])(
    'rejects %s %s', (text, ccy) => { expect(() => parseMoney(text, ccy)).toThrow(); });

  it('adds up where floats would not', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(parseMoney('0.10', 'USD') + parseMoney('0.20', 'USD')).toBe(parseMoney('0.30', 'USD'));
  });

  it.each([[-123450, 'USD', '-1234.50'], [5, 'USD', '0.05'], [1500, 'JPY', '1500'], [7, 'KWD', '0.007']])(
    'formats %s %s', (minor, ccy, text) => {
      expect(formatMoney(minor, ccy)).toBe(text);
      expect(parseMoney(text, ccy)).toBe(minor);
    });
});
