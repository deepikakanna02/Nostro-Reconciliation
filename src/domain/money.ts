// ISO 4217 decimals for the currencies the platform handles.
const EXPONENT: Record<string, number> = {
  USD: 2, EUR: 2, GBP: 2, CHF: 2, INR: 2, SGD: 2, AUD: 2, CAD: 2, HKD: 2, JPY: 0, KWD: 3,
};
export const CURRENCIES = Object.keys(EXPONENT);

export function exponentOf(currency: string): number {
  const e = EXPONENT[currency];
  if (e === undefined) throw new Error(`unsupported currency ${currency}`);
  return e;
}

/** "-1234.5" USD -> -123450. Works on the digits, so no float is ever involved. */
export function parseMoney(text: string, currency: string): number {
  const exp = exponentOf(currency);
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m) throw new Error(`"${text}" is not an amount`);
  const frac = m[3] ?? '';
  if (frac.length > exp) throw new Error(`"${text}" has too many decimals for ${currency}`);
  const minor = Number(m[2] + frac.padEnd(exp, '0'));
  if (!Number.isSafeInteger(minor)) throw new Error(`"${text}" is too large`);
  return m[1] === '-' && minor !== 0 ? -minor : minor;
}

export function formatMoney(minor: number, currency: string): string {
  const exp = exponentOf(currency);
  const digits = String(Math.abs(minor)).padStart(exp + 1, '0');
  const sign = minor < 0 ? '-' : '';
  return exp === 0 ? sign + digits : `${sign}${digits.slice(0, -exp)}.${digits.slice(-exp)}`;
}
