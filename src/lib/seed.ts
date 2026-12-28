import { pool } from './db.js';
import { hashPassword } from './password.js';

const BANKS: Array<[bank: string, currency: string, feeCapMinor: number]> = [
  ['Hudson Trust, New York', 'USD', 5000], ['Rhein Handelsbank, Frankfurt', 'EUR', 5000],
  ['Thames & Lombard, London', 'GBP', 4000], ['Sakura Clearing, Tokyo', 'JPY', 5000],
  ['Helvetia Privat, Zurich', 'CHF', 5000], ['Konkan National, Mumbai', 'INR', 250000],
  ['Merlion Bank, Singapore', 'SGD', 5000], ['Gulf Settlement, Kuwait', 'KWD', 15000],
];

/** Made-up banks. Account N is always the same, so generated files and the database agree. */
export function seedAccount(n: number) {
  const [bank, currency, feeCap] = BANKS[n % BANKS.length]!;
  return { code: `NOSTRO-${currency}-${String(n + 1).padStart(4, '0')}`, bank, currency, feeCap };
}

export async function seedAccounts(count: number): Promise<void> {
  const a = Array.from({ length: count }, (_, n) => seedAccount(n));
  await pool.query(
    `INSERT INTO accounts (code, bank, currency, fee_tolerance_minor)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::bigint[]) ON CONFLICT (code) DO NOTHING`,
    [a.map((x) => x.code), a.map((x) => x.bank), a.map((x) => x.currency), a.map((x) => x.feeCap)],
  );
}

export async function seedUser(email: string, role: string, password: string): Promise<void> {
  await pool.query('INSERT INTO users (email, password_hash, role) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING', [
    email, await hashPassword(password), role,
  ]);
}
