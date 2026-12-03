import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
// More sign-ins in a minute than the per-address limit allows; set before config.ts loads.
vi.hoisted(() => { process.env.LOGIN_RATE_MAX = '1000'; process.env.LOGIN_BLOCK_AFTER = '0'; });
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildServer } from './app.js';
import { openDb } from './db.js';
import { codeAt, newSecret, otpauthUri, stepNow, verifyCode } from './totp.js';

describe('TOTP codes (RFC 6238)', () => {
  // The RFC's SHA-1 test vectors: the ASCII secret "12345678901234567890" in
  // base32, last six digits of the eight-digit answers.
  const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  it('matches the RFC test vectors', () => {
    expect(codeAt(RFC, Math.floor(59 / 30))).toBe('287082');
    expect(codeAt(RFC, Math.floor(1111111109 / 30))).toBe('081804');
    expect(codeAt(RFC, Math.floor(1234567890 / 30))).toBe('005924');
    expect(codeAt(RFC, Math.floor(2000000000 / 30))).toBe('279037');
  });
  it('takes one step of drift either side, never an old step, never junk', () => {
    const s = newSecret(), now = Date.now(), step = stepNow(now);
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(verifyCode(s, codeAt(s, step), -1, now)).toBe(step);
    expect(verifyCode(s, codeAt(s, step - 1), -1, now)).toBe(step - 1);
    expect(verifyCode(s, codeAt(s, step + 1), -1, now)).toBe(step + 1);
    expect(verifyCode(s, codeAt(s, step - 2), -1, now)).toBeNull();
    expect(verifyCode(s, codeAt(s, step), step, now)).toBeNull();
    expect(verifyCode(s, 'abcdef', -1, now)).toBeNull();
  });
  it('builds the link an authenticator app scans', () => {
    expect(otpauthUri('ABC', 'admin')).toBe('otpauth://totp/Musilient:admin?secret=ABC&issuer=Musilient&algorithm=SHA1&digits=6&period=30');
  });
});

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'musilient-2fa-'));
let app: Awaited<ReturnType<typeof buildServer>>;
beforeAll(async () => { app = await buildServer({ dataDir: DATA }); });
afterAll(async () => { await app.close(); });

const PW = 'admin password here';
const login = (payload: object) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: PW, device: 'test', ...payload } });
const as = (tok: string) => ({ authorization: `Bearer ${tok}` });
const post = (tok: string, url: string, payload: object) => app.inject({ method: 'POST', url, headers: as(tok), payload });

describe('two-step sign-in', () => {
  let tok = '', secret = '', recovery: string[] = [];
  beforeAll(async () => {
    tok = (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin', device: 'test' } })).json().token;
    await post(tok, '/api/auth/password', { password: PW });
  });

  it('is off to start with, and setup wants the password', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/auth/2fa', headers: as(tok) })).json()).toEqual({ enabled: false, recoveryLeft: 0, sso: false });
    expect((await post(tok, '/api/auth/2fa/setup', { password: 'nope' })).statusCode).toBe(403);
    expect((await login({})).statusCode).toBe(200);
  });

  it('turns on only with a right code from the new secret, and hands out ten recovery codes', async () => {
    const s = await post(tok, '/api/auth/2fa/setup', { password: PW });
    expect(s.statusCode).toBe(200);
    secret = s.json().secret;
    expect(s.json().uri).toContain(`secret=${secret}`);
    expect((await post(tok, '/api/auth/2fa/enable', { code: '000000' === codeAt(secret, stepNow()) ? '111111' : '000000' })).statusCode).toBe(403);
    const on = await post(tok, '/api/auth/2fa/enable', { code: codeAt(secret, stepNow() - 1) });
    expect(on.statusCode).toBe(200);
    recovery = on.json().recoveryCodes;
    expect(recovery).toHaveLength(10);
    expect(recovery[0]).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect((await app.inject({ method: 'GET', url: '/api/auth/2fa', headers: as(tok) })).json()).toMatchObject({ enabled: true, recoveryLeft: 10 });
    expect((await post(tok, '/api/auth/2fa/setup', { password: PW })).statusCode).toBe(409);
  });

  it('asks for a code after the right password, and refuses a wrong one', async () => {
    const r = await login({});
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ twoFactor: true });
    expect(r.json().token).toBeUndefined();
    expect((await login({ code: '12345' })).json()).toMatchObject({ error: 'wrong code', twoFactor: true });
    // A wrong password still says only that, code or not.
    expect((await login({ password: 'wrong', code: codeAt(secret, stepNow()) })).json().error).toBe('wrong username or password');
  });

  it('lets a fresh code in once: the same code again is refused', async () => {
    const code = codeAt(secret, stepNow());
    const ok = await login({ code });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().token).toBeTruthy();
    expect((await login({ code })).statusCode).toBe(401);
  });

  it('takes each recovery code once, in any case and spacing', async () => {
    expect((await login({ code: ` ${recovery[0].toUpperCase()} ` })).statusCode).toBe(200);
    expect((await login({ code: recovery[0] })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/auth/2fa', headers: as(tok) })).json().recoveryLeft).toBe(9);
  });

  it('makes new recovery codes (password and code), and the old ones stop working', async () => {
    expect((await post(tok, '/api/auth/2fa/recovery', { password: PW, code: '000000' })).statusCode).toBe(403);
    const r = await post(tok, '/api/auth/2fa/recovery', { password: PW, code: recovery[1] });
    expect(r.statusCode).toBe(200);
    const fresh: string[] = r.json().recoveryCodes;
    expect(fresh).toHaveLength(10);
    expect((await login({ code: recovery[2] })).statusCode).toBe(401);
    recovery = fresh;
  });

  it('turns off with the password and a code; then the password alone works again', async () => {
    expect((await post(tok, '/api/auth/2fa/disable', { password: 'wrong', code: recovery[0] })).statusCode).toBe(403);
    expect((await post(tok, '/api/auth/2fa/disable', { password: PW, code: recovery[0] })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/auth/2fa', headers: as(tok) })).json()).toMatchObject({ enabled: false, recoveryLeft: 0 });
    expect((await login({})).statusCode).toBe(200);
  });

  it('can be turned off from the server when everything is lost', async () => {
    const s = (await post(tok, '/api/auth/2fa/setup', { password: PW })).json().secret;
    expect((await post(tok, '/api/auth/2fa/enable', { code: codeAt(s, stepNow()) })).statusCode).toBe(200);
    expect((await login({})).statusCode).toBe(401);
    // The compiled script would be run by `docker exec`; here, the same code through tsx.
    const out = execFileSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./reset-2fa.ts', import.meta.url)), 'admin'], { env: { ...process.env, CONFIG_DIR: DATA }, encoding: 'utf8' });
    expect(out).toContain('two-step sign-in is off for admin');
    expect((await login({})).statusCode).toBe(200);
    const db = openDb(DATA);
    expect((db.prepare("SELECT COUNT(*) n FROM recovery_codes").get() as any).n).toBe(0);
    db.close();
  });
});
