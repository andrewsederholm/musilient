import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
vi.hoisted(() => { process.env.LOGIN_RATE_MAX = '1000'; });
import { buildServer } from './app.js';
import { openDb } from './db.js';
import { seedAdminEmail } from './oidc.js';

// Settings › Account email: admins only, their own password account, with the password.
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'musilient-email-'));
let app: Awaited<ReturnType<typeof buildServer>>;
beforeAll(async () => { app = await buildServer({ dataDir: DATA }); });
afterAll(async () => { await app.close(); });

const PW = 'admin password here';
const as = (tok: string) => ({ authorization: `Bearer ${tok}` });
const setEmail = (tok: string, payload: object) => app.inject({ method: 'POST', url: '/api/auth/email', headers: as(tok), payload });
const getEmail = (tok: string) => app.inject({ method: 'GET', url: '/api/auth/email', headers: as(tok) });

describe('account email', () => {
  let admin = '', user = '';
  beforeAll(async () => {
    admin = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin' } })).json().token;
    await app.inject({ method: 'POST', url: '/api/auth/password', headers: as(admin), payload: { password: PW } });
    const invite = (await app.inject({ method: 'POST', url: '/api/invites', headers: as(admin) })).json().code;
    await app.inject({ method: 'POST', url: '/api/auth/register', payload: { invite, username: 'bob', password: 'bob password 1' } });
    user = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'bob', password: 'bob password 1' } })).json().token;
  });

  it('is for admins only', async () => {
    expect((await getEmail(user)).statusCode).toBe(403);
    expect((await setEmail(user, { password: 'bob password 1', email: 'bob@example.com' })).statusCode).toBe(403);
  });

  it('changes with the password, tidied, and refuses junk', async () => {
    expect((await getEmail(admin)).json()).toEqual({ email: '', sso: false });
    expect((await setEmail(admin, { password: 'wrong', email: 'me@example.com' })).statusCode).toBe(403);
    expect((await setEmail(admin, { password: PW, email: 'not an email' })).statusCode).toBe(400);
    const r = await setEmail(admin, { password: PW, email: '  Me@Example.com ' });
    expect(r.statusCode).toBe(200);
    expect((await getEmail(admin)).json()).toEqual({ email: 'me@example.com', sso: false });
  });

  it('never gives two accounts the same email', async () => {
    const db = openDb(DATA);
    db.prepare("UPDATE users SET email = 'bob@example.com' WHERE name = 'bob'").run();
    db.close();
    expect((await setEmail(admin, { password: PW, email: 'BOB@example.com' })).statusCode).toBe(409);
  });

  it('ADMIN_EMAIL only fills an empty email: one set in Settings stays', async () => {
    const db = openDb(DATA);
    seedAdminEmail(db, 'admin', 'placeholder@example.com');
    expect((db.prepare("SELECT email FROM users WHERE name = 'admin'").get() as any).email).toBe('me@example.com');
    db.close();
    expect((await setEmail(admin, { password: PW, email: '' })).statusCode).toBe(200);
    const db2 = openDb(DATA);
    seedAdminEmail(db2, 'admin', 'placeholder@example.com');
    expect((db2.prepare("SELECT email FROM users WHERE name = 'admin'").get() as any).email).toBe('placeholder@example.com');
    db2.close();
  });

  it('leaves a single sign-on account alone', async () => {
    const db = openDb(DATA);
    db.prepare("UPDATE users SET oidc_sub = 'authentik-admin' WHERE name = 'admin'").run();
    db.close();
    expect((await getEmail(admin)).json().sso).toBe(true);
    expect((await setEmail(admin, { password: PW, email: 'new@example.com' })).statusCode).toBe(409);
  });
});
