import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { config } from '../src/config.js';

const before = { ...config };
afterEach(() => { Object.assign(config, before); });

describe('website', () => {
  it('serves the page without a token, and still guards the API', async () => {
    config.WEB_DIR = mkdtempSync(path.join(tmpdir(), 'web-'));
    writeFileSync(path.join(config.WEB_DIR, 'index.html'), '<title>Nostro</title>');
    const app = buildApp();
    const page = await request(app).get('/').expect(200);
    expect(page.text).toContain('Nostro');
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");
    await request(app).get('/breaks').expect(401);
    await request(app).get('/art/none.webp').expect(404);
    await request(app).get('/../package.json').expect(401);
  });

  it('only reveals the demo password when one is configured', async () => {
    config.DEMO_PASSWORD = null;
    expect((await request(buildApp()).get('/auth/demo').expect(200)).body).toEqual({ password: null });
    config.DEMO_PASSWORD = 'shown-to-all';
    expect((await request(buildApp()).get('/auth/demo').expect(200)).body).toEqual({ password: 'shown-to-all' });
  });
});
