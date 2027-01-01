import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';

const POLICY = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

/** Serves the built site. Its pages live behind a #, so they never collide with API paths. */
export function website(): Router {
  const router = Router(), dir = path.resolve(config.WEB_DIR);
  if (!existsSync(dir)) return router;
  router.use(express.static(dir, {
    setHeaders(res, file) {
      // Names under assets/ change with their content, so they can be cached for good.
      const age = file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : file.endsWith('.html') ? 'no-cache' : 'public, max-age=86400';
      res.setHeader('Cache-Control', age);
      if (file.endsWith('.html')) res.setHeader('Content-Security-Policy', POLICY);
    },
  }));
  // A missing picture is a 404, not a request to sign in.
  router.use(['/art', '/assets'], (_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'No such file')));
  return router;
}
