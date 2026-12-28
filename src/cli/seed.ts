import { pool } from '../lib/db.js';
import { seedAccounts, seedUser } from '../lib/seed.js';

const admin = process.env.SEED_ADMIN_PASSWORD;
const demo = process.env.SEED_DEMO_PASSWORD;
if (!admin || !demo) throw new Error('Set SEED_ADMIN_PASSWORD and SEED_DEMO_PASSWORD');

await seedAccounts(Number(process.env.SEED_ACCOUNTS ?? 40));
await seedUser('admin@nostro.example', 'admin', admin);
await seedUser('analyst@nostro.example', 'analyst', demo);
await seedUser('approver@nostro.example', 'approver', demo);
console.log('Seeded accounts and users');
await pool.end();
