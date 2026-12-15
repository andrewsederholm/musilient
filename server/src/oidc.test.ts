// Single sign-on end to end against a stand-in provider (discovery, JWKS,
// token and userinfo endpoints, RS256 ID tokens, PKCE checked), so the real
// openid-client does the whole dance: start -> provider -> callback -> finish.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildServer } from './app.js';
import { openDb } from './db.js';
import { displayNameFrom, seedAdminEmail, usernameFor } from './oidc.js';

const CLIENT_ID = 'musilient-test', CLIENT_SECRET = 'test-secret-123';
const PUBLIC = 'http://musilient.test';
type Person = { sub: string; email?: string; preferred_username?: string; groups?: string[]; name?: string };

// ---- the stand-in provider
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
let issuer = '';
const codes = new Map<string, { person: Person; nonce: string; challenge: string; redirect: string }>();
const sign = (claims: Record<string, unknown>) => {
  const head = b64(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })), body = b64(JSON.stringify(claims));
  return `${head}.${body}.${b64(crypto.sign('sha256', Buffer.from(`${head}.${body}`), privateKey))}`;
};
const provider = http.createServer(async (req, res) => {
  const url = new URL(req.url!, issuer);
  const json = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
  if (url.pathname === '/.well-known/openid-configuration') return json(200, {
    issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`,
    jwks_uri: `${issuer}/jwks`, response_types_supported: ['code'], subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
  });
  if (url.pathname === '/jwks') return json(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] });
  if (url.pathname === '/token') {
    let raw = ''; for await (const c of req) raw += c;
    const form = new URLSearchParams(raw);
    const basic = String(req.headers.authorization || '').replace(/^Basic /, '');
    const [id, secret] = basic ? Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent) : [form.get('client_id'), form.get('client_secret')];
    if (id !== CLIENT_ID || secret !== CLIENT_SECRET) return json(401, { error: 'invalid_client' });
    const c = codes.get(form.get('code') || ''); codes.delete(form.get('code') || '');
    if (!c) return json(400, { error: 'invalid_grant' });
    if (b64(crypto.createHash('sha256').update(form.get('code_verifier') || '').digest()) !== c.challenge) return json(400, { error: 'invalid_grant', error_description: 'pkce' });
    if (form.get('redirect_uri') !== c.redirect) return json(400, { error: 'invalid_grant', error_description: 'redirect_uri' });
    const now = Math.floor(Date.now() / 1000);
    const at = `at-${c.person.sub}`;
    return json(200, { access_token: at, token_type: 'Bearer', expires_in: 300, id_token: sign({ iss: issuer, aud: CLIENT_ID, sub: c.person.sub, iat: now, exp: now + 300, nonce: c.nonce, email: c.person.email, preferred_username: c.person.preferred_username, groups: c.person.groups, name: c.person.name }) });
  }
  if (url.pathname === '/userinfo') {
    const sub = String(req.headers.authorization || '').replace(/^Bearer at-/, '');
    return json(200, { sub });
  }
  res.writeHead(404); res.end();
});

// ---- Musilient
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'musilient-oidc-'));
const db = openDb(DATA);
let app: Awaited<ReturnType<typeof buildServer>>;
let off: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  app = await buildServer({ db, oidc: { issuer, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, publicUrl: PUBLIC, allowHttp: true, rateMax: 10000 } });
  off = await buildServer({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'musilient-oidc-off-')) });
});
afterAll(async () => { await app.close(); await off.close(); db.close(); provider.close(); });

// One whole sign-in as `person`: what the browser is sent back to, and (when
// it was a code) what /finish answers.
async function signIn(person: Person) {
  const start = await app.inject({ method: 'GET', url: '/api/auth/oidc/start?device=Test%20browser&kind=web' });
  expect(start.statusCode).toBe(302);
  const to = new URL(String(start.headers.location));
  expect(to.origin + to.pathname).toBe(`${issuer}/authorize`);
  expect(to.searchParams.get('code_challenge_method')).toBe('S256');
  const redirect = to.searchParams.get('redirect_uri')!;
  expect(redirect).toBe(`${PUBLIC}/api/auth/oidc/callback`);
  // At the provider: logged in; it sends the browser back with a code.
  const code = crypto.randomBytes(8).toString('hex');
  codes.set(code, { person, nonce: to.searchParams.get('nonce')!, challenge: to.searchParams.get('code_challenge')!, redirect });
  const cb = await app.inject({ method: 'GET', url: `/api/auth/oidc/callback?code=${code}&state=${encodeURIComponent(to.searchParams.get('state')!)}` });
  expect(cb.statusCode).toBe(302);
  const back = new URL(String(cb.headers.location));
  expect(back.origin).toBe(PUBLIC);
  const handoff = back.searchParams.get('oidc');
  if (!handoff) return { error: back.searchParams.get('oidc_error'), handoff: null, body: null as any };
  const fin = await app.inject({ method: 'POST', url: '/api/auth/oidc/finish', payload: { code: handoff } });
  return { error: null, handoff, status: fin.statusCode, body: fin.json() };
}
const me = (token: string) => app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });
const users = () => (db.prepare('SELECT COUNT(*) n FROM users').get() as any).n as number;

describe('single sign-on (OIDC)', () => {
  it('is off, and says so, until issuer, client id and secret are set', async () => {
    expect((await off.inject({ method: 'GET', url: '/api/auth/oidc' })).json()).toEqual({ enabled: false });
    expect((await off.inject({ method: 'GET', url: '/api/auth/oidc/start' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/auth/oidc' })).json()).toEqual({ enabled: true, label: 'Sign in with Authentik' });
  });

  it('keeps out anyone not in musilient-users: "waiting for approval", no account made', async () => {
    const before = users();
    const r = await signIn({ sub: 'stranger', email: 'stranger@example.com', preferred_username: 'stranger', groups: ['other'] });
    expect(r.error).toBe('pending');
    expect(users()).toBe(before);
  });

  it("links the admin's first sign-on by email (ADMIN_EMAIL), no forced password change", async () => {
    seedAdminEmail(db, 'admin', 'owner@example.com');
    const before = users();
    const r = await signIn({ sub: 'authentik-owner', email: 'Owner@Example.com', preferred_username: 'andrew', groups: ['musilient-users'] });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ name: 'admin', role: 'admin', mustChangePassword: false });
    expect(users()).toBe(before);
    expect((await me(r.body.token)).json()).toMatchObject({ name: 'admin', role: 'admin' });
    // The device shows up like any sign-in.
    const devs = (await app.inject({ method: 'GET', url: '/api/auth/devices', headers: { authorization: `Bearer ${r.body.token}` } })).json().devices;
    expect(devs.some((d: any) => d.device === 'Test browser' && d.current)).toBe(true);
    // It was still on admin/admin: that password is gone, not merely unflagged.
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin' } })).statusCode).toBe(401);
    // Again: the same account, now by its provider id.
    const again = await signIn({ sub: 'authentik-owner', email: 'owner@example.com', groups: ['musilient-users'] });
    expect(again.body.user.id).toBe(r.body.user.id);
  });

  it('makes a new account for a new person, named after their username, and finds it next time', async () => {
    const before = users();
    const r = await signIn({ sub: 'authentik-sam', email: 'sam@example.com', preferred_username: 'Sam Smith', groups: ['musilient-users'] });
    expect(r.body.user).toMatchObject({ name: 'sam-smith', role: 'user', mustChangePassword: false });
    expect(users()).toBe(before + 1);
    const again = await signIn({ sub: 'authentik-sam', email: 'sam@example.com', preferred_username: 'Sam Smith', groups: ['musilient-users'] });
    expect(again.body.user.id).toBe(r.body.user.id);
    expect(users()).toBe(before + 1);
    // No password works on an account made this way.
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'sam-smith', password: 'anything at all' } })).statusCode).toBe(401);
  });

  it("shows the provider's name, keeps the username, and follows a rename", async () => {
    const who = { sub: 'authentik-andrew', email: 'andrew@example.com', preferred_username: 'andrewsederholm', groups: ['musilient-users'] };
    const r = await signIn({ ...who, name: 'Andrew Sederholm' });
    expect(r.body.user).toMatchObject({ name: 'andrewsederholm', displayName: 'Andrew Sederholm' });
    expect((await me(r.body.token)).json()).toMatchObject({ name: 'andrewsederholm', displayName: 'Andrew Sederholm' });
    const renamed = await signIn({ ...who, name: 'Andy S.' });
    expect(renamed.body.user).toMatchObject({ id: r.body.user.id, name: 'andrewsederholm', displayName: 'Andy S.' });
    // No name from the provider: the last one stays.
    const none = await signIn(who);
    expect(none.body.user.displayName).toBe('Andy S.');
    const list = await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: `Bearer ${(await signIn({ sub: 'authentik-boss2', email: 'boss2@example.com', preferred_username: 'boss2', groups: ['musilient-users', 'musilient-admins'] })).body.token}` } });
    expect(list.json().users.find((u: any) => u.name === 'andrewsederholm').display_name).toBe('Andy S.');
  });

  it('never moves a linked account: the same email from someone else gets their own', async () => {
    const r = await signIn({ sub: 'authentik-impostor', email: 'owner@example.com', preferred_username: 'admin', groups: ['musilient-users'] });
    expect(r.body.user).toMatchObject({ name: 'admin-2', role: 'user' });
  });

  it('makes members of musilient-admins admins', async () => {
    const r = await signIn({ sub: 'authentik-kim', email: 'kim@example.com', preferred_username: 'kim', groups: ['musilient-users', 'musilient-admins'] });
    expect(r.body.user).toMatchObject({ name: 'kim', role: 'admin' });
  });

  it('turns away once removed from the group, even when linked', async () => {
    const r = await signIn({ sub: 'authentik-sam', email: 'sam@example.com', groups: [] });
    expect(r.error).toBe('pending');
  });

  it('uses each code once, and refuses unknown states', async () => {
    const r = await signIn({ sub: 'authentik-lee', email: 'lee@example.com', preferred_username: 'lee', groups: ['musilient-users'] });
    expect(r.status).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/auth/oidc/finish', payload: { code: r.handoff } })).statusCode).toBe(400);
    const cb = await app.inject({ method: 'GET', url: '/api/auth/oidc/callback?code=x&state=made-up' });
    expect(new URL(String(cb.headers.location)).searchParams.get('oidc_error')).toBe('expired');
  });

  it('sends the browser back with "failed" when the provider refuses the code', async () => {
    const start = await app.inject({ method: 'GET', url: '/api/auth/oidc/start' });
    const state = new URL(String(start.headers.location)).searchParams.get('state')!;
    const cb = await app.inject({ method: 'GET', url: `/api/auth/oidc/callback?code=never-issued&state=${encodeURIComponent(state)}` });
    expect(new URL(String(cb.headers.location)).searchParams.get('oidc_error')).toBe('failed');
  });

  it('bounces a phone sign-in back to the app scheme, not the web page', async () => {
    const start = await app.inject({ method: 'GET', url: '/api/auth/oidc/start?device=Pixel&kind=phone' });
    expect(start.statusCode).toBe(302);
    const to = new URL(String(start.headers.location));
    expect(to.origin + to.pathname).toBe(`${issuer}/authorize`);
    const code = crypto.randomBytes(8).toString('hex');
    codes.set(code, { person: { sub: 'authentik-phone', email: 'phone@example.com', preferred_username: 'phone', groups: ['musilient-users'] }, nonce: to.searchParams.get('nonce')!, challenge: to.searchParams.get('code_challenge')!, redirect: to.searchParams.get('redirect_uri')! });
    const cb = await app.inject({ method: 'GET', url: `/api/auth/oidc/callback?code=${code}&state=${encodeURIComponent(to.searchParams.get('state')!)}` });
    expect(cb.statusCode).toBe(302);
    const back = String(cb.headers.location);
    expect(back.startsWith('musilient://oidc/callback?')).toBe(true);
    const handoff = new URL(back).searchParams.get('oidc');
    expect(handoff).toBeTruthy();
    const fin = await app.inject({ method: 'POST', url: '/api/auth/oidc/finish', payload: { code: handoff } });
    expect(fin.statusCode).toBe(200);
    expect(fin.json().user.name).toBe('phone');
  });
});

describe('display names', () => {
  it('tidies the name claim and falls back to userinfo', () => {
    expect(displayNameFrom({ name: '  Andrew \n Sederholm\u0007 ' })).toBe('Andrew Sederholm');
    expect(displayNameFrom({ name: '   ' }, { name: 'From Userinfo' })).toBe('From Userinfo');
    expect(displayNameFrom({}, {})).toBe('');
    expect(displayNameFrom({ name: 'x'.repeat(100) }).length).toBe(64);
  });
});

describe('usernames for new accounts', () => {
  it('fits the rule and steps past taken names', () => {
    const d = openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'musilient-names-')));
    expect(usernameFor(d, { preferred_username: 'Zoë O’Brien' })).toBe('zoe-o-brien');
    expect(usernameFor(d, { email: 'x@example.com' })).toBe('userx');
    expect(usernameFor(d, {})).toBe('user');
    d.prepare("INSERT INTO users (id, name, pass_hash, created) VALUES ('u1', 'pat', 'x', 0)").run();
    expect(usernameFor(d, { preferred_username: 'PAT' })).toBe('pat-2');
    d.close();
  });
});
