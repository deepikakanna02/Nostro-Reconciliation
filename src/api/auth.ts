import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';

export const ROLES = ['analyst', 'approver', 'admin'] as const;
export type Role = (typeof ROLES)[number];
export interface AuthUser { id: number; email: string; role: Role }

declare global {
  namespace Express {
    interface Request { user?: AuthUser }
  }
}

const claims = z.object({ sub: z.string(), email: z.string(), role: z.enum(ROLES) });

export function signToken(user: AuthUser): string {
  return jwt.sign({ email: user.email, role: user.role }, config.JWT_SECRET, {
    subject: String(user.id), expiresIn: config.JWT_TTL_SECONDS, algorithm: 'HS256', issuer: 'nostro',
  });
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first');
  try {
    // Pinning the algorithm stops a token from choosing its own.
    const c = claims.parse(jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'], issuer: 'nostro' }));
    req.user = { id: Number(c.sub), email: c.email, role: c.role };
  } catch {
    throw new AppError(401, 'UNAUTHENTICATED', 'Token is invalid or has expired');
  }
  next();
}

export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction): void => {
  if (!req.user || !roles.includes(req.user.role)) {
    throw new AppError(403, 'FORBIDDEN', `Needs role: ${roles.join(' or ')}`);
  }
  next();
};
