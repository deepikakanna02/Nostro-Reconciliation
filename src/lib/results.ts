import type { FoundBreak, FoundMatch } from '../domain/evaluate.js';
import { pool } from './db.js';

/** What the system concluded, read back from the database for scoring. */
export async function readResults(): Promise<{ breaks: FoundBreak[]; matches: FoundMatch[] }> {
  const breaks = await pool.query<FoundBreak>(
    'SELECT a.code AS account, b.reference, b.type FROM breaks b JOIN accounts a ON a.id = b.account_id',
  );
  const matches = await pool.query<FoundMatch>(
    `SELECT a.code AS account, l.reference, m.rule FROM matches m JOIN accounts a ON a.id = m.account_id
     JOIN match_items i ON i.match_id = m.id AND i.side = 'L' JOIN ledger_entries l ON l.id = i.item_id WHERE m.rule <> 'EXACT'`,
  );
  return { breaks: breaks.rows, matches: matches.rows };
}
