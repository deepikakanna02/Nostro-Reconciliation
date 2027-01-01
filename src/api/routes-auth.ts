import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { pool, withTx } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { requireAuth, requireRole, ROLES, signToken, type Role } from './auth.js';

export const authRoutes = Router();
const email = z.email().transform((v) => v.toLowerCase());

// Checked when the email is unknown, so both failures take the same time.
const decoyHash = hashPassword('decoy');

authRoutes.post('/auth/login', async (req, res) => {
  const body = z.object({ email, password: z.string().min(1).max(200) }).parse(req.body);
  const { rows } = await pool.query<{ id: number; email: string; role: Role; password_hash: string }>(
    'SELECT id, email, role, password_hash FROM users WHERE email = $1 AND active', [body.email],
  );
  const user = rows[0];
  const ok = await verifyPassword(body.password, user?.password_hash ?? (await decoyHash));
  if (!user || !ok) throw new AppError(401, 'BAD_CREDENTIALS', 'Email or password is wrong');
  await audit(pool, { actorId: user.id, action: 'LOGIN', entity: 'user', entityId: user.id });
  res.json({ token: signToken(user), user: { id: user.id, email: user.email, role: user.role } });
});

authRoutes.get('/auth/demo', (_req, res) => { res.json({ password: config.DEMO_PASSWORD }); });

authRoutes.get('/auth/me', requireAuth, (req, res) => { res.json(req.user); });

authRoutes.get('/users', requireAuth, requireRole('admin'), async (_req, res) => {
  const { rows } = await pool.query('SELECT id, email, role, active, created_at FROM users ORDER BY id');
  res.json({ items: rows });
});

authRoutes.post('/users', requireAuth, requireRole('admin'), async (req, res) => {
  const body = z.object({ email, password: z.string().min(10).max(200), role: z.enum(ROLES) }).parse(req.body);
  const hash = await hashPassword(body.password);
  const user = await withTx(async (db) => {
    const { rows } = await db.query(
      'INSERT INTO users (email, password_hash, role) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING id, email, role',
      [body.email, hash, body.role],
    );
    if (!rows[0]) throw new AppError(409, 'EMAIL_TAKEN', 'A user with this email exists');
    await audit(db, { actorId: req.user!.id, action: 'USER_CREATED', entity: 'user', entityId: rows[0].id, details: { role: body.role } });
    return rows[0];
  });
  res.status(201).json(user);
});
