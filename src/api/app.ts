import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { config } from '../config.js';
import { pool } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { httpDuration, registry } from '../lib/metrics.js';
import { requireAuth } from './auth.js';
import { accountRoutes } from './routes-accounts.js';
import { authRoutes } from './routes-auth.js';
import { breakRoutes } from './routes-breaks.js';
import { fileRoutes } from './routes-files.js';
import { opsRoutes } from './routes-ops.js';
import { rateLimit } from './rate-limit.js';
import { website } from './website.js';

function observe(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  const id = randomUUID();
  res.setHeader('X-Request-Id', id);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.on('finish', () => {
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    // The route pattern, not the URL, so ids don't create a new metric series each.
    const route = (req.route as { path?: string } | undefined)?.path ?? 'unmatched';
    httpDuration.observe({ method: req.method, route, status: res.statusCode }, seconds);
    logger.debug({ id, method: req.method, route, status: res.statusCode, ms: Math.round(seconds * 1000), user: req.user?.id }, 'request');
  });
  next();
}

export function buildApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use(observe);

  app.get('/health/live', (_req, res) => { res.json({ status: 'ok' }); });
  app.get('/health/ready', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'database unavailable' });
    }
  });
  app.get('/metrics', async (_req, res) => { res.type(registry.contentType).send(await registry.metrics()); });

  app.use(website());

  app.use(express.json({ limit: '100kb' }));
  app.post('/auth/login', rateLimit('login', config.LOGIN_LIMIT_PER_MINUTE, (req) => req.ip ?? 'unknown'));
  app.use(authRoutes);
  app.use(requireAuth);
  app.use(rateLimit('user', config.RATE_LIMIT_PER_MINUTE, (req) => String(req.user!.id)));
  app.use(accountRoutes, fileRoutes, breakRoutes, opsRoutes);

  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'No such route')));
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) { res.destroy(); return; }
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      res.status(400).json({ error: { code: 'INVALID', message: `${issue?.path.join('.') || 'input'}: ${issue?.message}` } });
      return;
    }
    if (err instanceof AppError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: { code: 'BAD_REQUEST', message: 'The request could not be read' } });
      return;
    }
    logger.error({ err, path: req.path }, 'unhandled error');
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
  });
  return app;
}
