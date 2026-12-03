import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildServer } from './app.js';
import { openDb } from './db.js';

// #20: built-in fail2ban. Each test server gets its own data dir.
const dirs: string[] = [];
const fresh = async (after = 5) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'musilient-ipblock-')); dirs.push(d); return { d, app: await buildServer({ dataDir: d, loginBlockAfter: after }) }; };
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const login = (app: any, ip: string, password: string, username = 'admin') =>
  app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: ip, payload: { username, password } });
const health = (app: any, ip: string) => app.inject({ method: 'GET', url: '/healthz', remoteAddress: ip });

describe('blocking an address after failed sign-ins', () => {
  it('blocks the fifth failure for good, only that address, and keeps it after a restart', async () => {
    const { d, app } = await fresh();
    for (let i = 0; i < 4; i++) expect((await login(app, '203.0.113.7', 'nope')).statusCode).toBe(401);
    expect((await health(app, '203.0.113.7')).statusCode).toBe(200);
    // Unknown usernames count too.
    expect((await login(app, '203.0.113.7', 'nope', 'ghost')).statusCode).toBe(401);
    expect((await health(app, '203.0.113.7')).statusCode).toBe(403);
    expect((await login(app, '203.0.113.7', process.env.ADMIN_PASS || 'admin')).statusCode).toBe(403);
    // Someone else is not affected.
    expect((await health(app, '198.51.100.2')).statusCode).toBe(200);
    await app.close();
    const again = await buildServer({ dataDir: d, loginBlockAfter: 5 });
    expect((await health(again, '203.0.113.7')).statusCode).toBe(403);
    await again.close();
    const db = openDb(d);
    expect((db.prepare('SELECT reason FROM blocked_ips WHERE ip = ?').get('203.0.113.7') as any).reason).toMatch(/5 failed sign-ins in 10 min/);
    db.close();
  });

  it('does nothing when turned off (LOGIN_BLOCK_AFTER=0)', async () => {
    const { app } = await fresh(0);
    for (let i = 0; i < 8; i++) await login(app, '203.0.113.9', 'nope');
    expect((await health(app, '203.0.113.9')).statusCode).toBe(200);
    await app.close();
  });

  it('unblock-ip lifts a block', async () => {
    const { d, app } = await fresh();
    for (let i = 0; i < 5; i++) await login(app, '203.0.113.8', 'nope');
    await app.close();
    const run = (arg: string) => execFileSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./unblock-ip.ts', import.meta.url)), arg], { env: { ...process.env, CONFIG_DIR: d }, encoding: 'utf8' });
    expect(run('--list')).toContain('203.0.113.8');
    expect(run('203.0.113.8')).toContain('is unblocked');
    const again = await buildServer({ dataDir: d, loginBlockAfter: 5 });
    expect((await health(again, '203.0.113.8')).statusCode).toBe(200);
    await again.close();
  });
});
