import jwt from 'jsonwebtoken';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { api, PASSWORD, setupUsers, upload, USD } from './helpers.js';

let u: Awaited<ReturnType<typeof setupUsers>>;
beforeAll(async () => { u = await setupUsers(); });

describe('auth', () => {
  it('signs in and says who you are', async () => {
    const res = await api().get('/auth/me').set(u.analyst).expect(200);
    expect(res.body).toMatchObject({ email: 'ana@t.example', role: 'analyst' });
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await api().post('/auth/login').send({ email: 'ana@t.example', password: 'nope' }).expect(401);
    const unknown = await api().post('/auth/login').send({ email: 'who@t.example', password: PASSWORD }).expect(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it.each(['/accounts', '/files', '/auth/me', '/users'])('needs a token for %s', async (path) => {
    await api().get(path).expect(401);
  });

  it('rejects tokens that are forged, unsigned or expired', async () => {
    const claims = { email: 'x@t.example', role: 'admin' };
    const opts = { subject: '1', issuer: 'nostro' } as const;
    for (const t of [
      jwt.sign(claims, 'another-secret', opts),
      jwt.sign(claims, '', { ...opts, algorithm: 'none' }),
      jwt.sign(claims, config.JWT_SECRET, { ...opts, expiresIn: -10 }),
    ]) await api().get('/users').set('Authorization', `Bearer ${t}`).expect(401);
  });

  it('keeps each role to its own routes', async () => {
    await api().get('/users').set(u.analyst).expect(403);
    await api().post('/accounts').set(u.approver).send({}).expect(403);
    await upload(u.approver, 'ledger', [`${USD},2026-12-01,R1,1.00,USD`]).expect(403);
  });

  it('lets an admin add a user who can then sign in', async () => {
    const body = { email: 'New@T.example', password: 'long-enough-1', role: 'analyst' };
    const res = await api().post('/users').set(u.admin).send(body).expect(201);
    expect(JSON.stringify(res.body)).not.toContain('hash');
    await api().post('/users').set(u.admin).send(body).expect(409);
    await api().post('/auth/login').send({ email: 'new@t.example', password: body.password }).expect(200);
  });
});
