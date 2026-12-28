import { seedAccount } from './accounts.js';
import { pool } from './db.js';
import { hashPassword } from './password.js';

export async function seedAccounts(count: number): Promise<void> {
  const a = Array.from({ length: count }, (_, n) => seedAccount(n));
  await pool.query(
    `INSERT INTO accounts (code, bank, currency, fee_tolerance_minor, high_value_minor)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::bigint[], $5::bigint[]) ON CONFLICT (code) DO NOTHING`,
    [a.map((x) => x.code), a.map((x) => x.bank), a.map((x) => x.currency), a.map((x) => x.feeCap), a.map((x) => x.highValue)],
  );
}

export async function seedUser(email: string, role: string, password: string): Promise<void> {
  await pool.query('INSERT INTO users (email, password_hash, role) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING', [
    email, await hashPassword(password), role,
  ]);
}
