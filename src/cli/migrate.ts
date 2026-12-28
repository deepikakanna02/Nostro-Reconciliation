import { pool } from '../lib/db.js';
import { migrate } from '../lib/migrate.js';

const applied = await migrate();
console.log(applied.length ? `Applied ${applied.join(', ')}` : 'Database is up to date');
await pool.end();
