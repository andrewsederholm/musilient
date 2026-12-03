// Accounts: argon2id passwords, opaque device tokens, two roles. The first
// admin comes from the environment (default admin/admin, forced to change on
// first login). Admins invite users by link and promote/demote them.
import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DB } from './db.js';
import { token as newToken, userId } from './ids.js';
import { config } from './config.js';
import type { IpBlock } from './ipblock.js';
import { hashRecovery, looksLikeRecovery, newRecoveryCodes, newSecret, otpauthUri, verifyCode } from './totp.js';

export type User = { id: string; name: string; display_name?: string | null; role: 'admin' | 'user'; must_change_pw: number; tokenKind?: string };
declare module 'fastify' { interface FastifyRequest { user?: User; tokenId?: string } }

const INVITE_TTL = 7 * 86400000;

// A temporary password an admin reads out or types into a message: three
// groups of four from letters and digits nobody confuses (no 0/o, 1/l/i),
// about 60 bits. Only good until the user picks their own.
const READABLE = 'abcdefghjkmnpqrstuvwxyz23456789';
export const tempPassword = () => Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => READABLE[crypto.randomInt(READABLE.length)]).join('')).join('-');

// Verified against when the username does not exist, so a login attempt costs
// one argon2 either way and response time does not reveal which names exist.
const DUMMY_HASH = argon2.hash('musilient-timing-dummy', { type: argon2.argon2id });

export async function ensureAdmin(db: DB, name: string, pass: string) {
  const n = (db.prepare('SELECT COUNT(*) n FROM users').get() as any).n;
  if (n > 0) return;
  const hash = await argon2.hash(pass, { type: argon2.argon2id });
  const weak = pass === 'admin';
  db.prepare('INSERT INTO users (id, name, pass_hash, role, must_change_pw, created) VALUES (?, ?, ?, ?, ?, ?)').run(userId(), name, hash, 'admin', weak ? 1 : 0, Date.now());
}

export function userByToken(db: DB, tok: string): User | undefined {
  const row = db.prepare('SELECT u.id, u.name, u.display_name, u.role, u.must_change_pw, t.kind AS tokenKind, t.last_seen AS seen FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token = ?').get(tok) as (User & { seen?: number }) | undefined;
  // Once a minute per token: a phone streaming HLS makes 50+ requests a track.
  if (row && Date.now() - (row.seen || 0) > 60000) db.prepare('UPDATE tokens SET last_seen = ? WHERE token = ?').run(Date.now(), tok);
  if (row) delete row.seen;
  return row;
}

// Bearer, or ?token= on a GET (media URLs: <audio>, <img> and speakers cannot
// send headers). A token in the URL of a POST/PUT/DELETE is never honoured:
// one copied out of a stream link must not be able to change the password.
export function tokenFromRequest(req: FastifyRequest): string | null {
  const h = String(req.headers.authorization || '');
  if (h.startsWith('Bearer ')) return h.slice(7);
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  const q = (req.query as any) || {};
  return typeof q.token === 'string' && q.token ? q.token : null;
}
// What a speaker token may reach: the stream it was handed and the covers.
// It rides in cleartext to Cast and BluOS (which show their stream URL to
// anyone on the LAN), so it must be worth nothing anywhere else.
const SPEAKER_SCOPE = /^\/api\/(stream|image|art)\//;

export const publicUser = (u: User) => ({ id: u.id, name: u.name, displayName: u.display_name || null, role: u.role, mustChangePassword: !!u.must_change_pw });

// Two-step sign-in off: from Settings, or by the server-side reset
// (reset-2fa.ts) when the authenticator and the recovery codes are gone.
export function turnOffTwoFactor(db: DB, uid: string) {
  db.transaction(() => {
    db.prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_step = NULL WHERE id = ?').run(uid);
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(uid);
  })();
}

export function registerAuth(app: FastifyInstance, db: DB, ipBlock?: IpBlock) {
  // Every request: resolve the token if there is one.
  app.addHook('onRequest', async (req) => {
    const t = tokenFromRequest(req);
    if (!t) return;
    const u = userByToken(db, t);
    if (!u) return;
    if (u.tokenKind === 'speaker' && !SPEAKER_SCOPE.test(req.url.split('?')[0])) return; // out of scope: as if unsigned
    req.user = u; req.tokenId = t;
  });
  // Sessions over the socket are told when their token goes (session.ts).
  const revoke = (tokens: string[]) => { for (const t of tokens) (app as any).sessionRevoke?.(t); };
  // While a password change is forced, the account can only change it, see
  // itself and log out — everything else is refused server-side, not just
  // hidden by the UI.
  const PW_EXEMPT = ['/api/auth/password', '/api/auth/me', '/api/auth/logout'];
  const pwBlocked = (req: FastifyRequest) => !!req.user?.must_change_pw && !PW_EXEMPT.includes(req.url.split('?')[0]);
  app.decorate('requireUser', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    if (pwBlocked(req)) return reply.code(403).send({ error: 'password change required' });
  });
  app.decorate('requireAdmin', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' });
    if (pwBlocked(req)) return reply.code(403).send({ error: 'password change required' });
    if (req.user.role !== 'admin') return reply.code(403).send({ error: 'admin only' });
  });

  const Login = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(256), device: z.string().max(80).default('web'), kind: z.enum(['web', 'desktop', 'phone', 'service']).default('web'), code: z.string().max(40).optional() });
  // Besides the per-address limit (which a forged X-Forwarded-For can dodge
  // when no proxy fronts the server): wrong passwords per account, per minute.
  const misses = new Map<string, number[]>();
  const tooMany = (name: string) => { const now = Date.now(); const l = (misses.get(name) || []).filter((t) => now - t < 60000); misses.set(name, l); return l.length >= config.loginRateMax; };
  const miss = (name: string) => { if (misses.size > 10000) misses.clear(); misses.set(name, [...(misses.get(name) || []), Date.now()]); };
  app.post('/api/auth/login', { config: { rateLimit: { max: config.loginRateMax, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = Login.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad request', issues: body.error.issues });
    const name = body.data.username.toLowerCase();
    if (tooMany(name)) return reply.code(429).send({ error: 'too many attempts, try again in a minute' });
    const u = db.prepare('SELECT id, name, display_name, role, must_change_pw, pass_hash, totp_secret FROM users WHERE name = ?').get(body.data.username) as (User & { pass_hash: string; totp_secret: string | null }) | undefined;
    if (!(await argon2.verify(u ? u.pass_hash : await DUMMY_HASH, body.data.password)) || !u) { miss(name); ipBlock?.failed(req.ip, name); return reply.code(401).send({ error: 'wrong username or password' }); }
    // Two-step sign-in: the right password alone is not enough. Clients
    // without a code field (the phone apps, Home Assistant) stop here.
    if (u.totp_secret) {
      if (!body.data.code) return reply.code(401).send({ error: 'enter the code from your authenticator app', twoFactor: true });
      if (!secondStep(u.id, u.totp_secret, body.data.code)) { miss(name); ipBlock?.failed(req.ip, name); return reply.code(401).send({ error: 'wrong code', twoFactor: true }); }
    }
    misses.delete(name);
    const t = newToken();
    db.prepare('INSERT INTO tokens (token, user_id, device, kind, created, last_seen) VALUES (?, ?, ?, ?, ?, ?)').run(t, u.id, body.data.device, body.data.kind, Date.now(), Date.now());
    db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(Date.now(), u.id);
    return { token: t, user: publicUser(u) };
  });
  // An authenticator code (each works once) or an unused recovery code (used up here).
  function secondStep(uid: string, secret: string, code: string): boolean {
    if (looksLikeRecovery(code)) return db.prepare('DELETE FROM recovery_codes WHERE user_id = ? AND hash = ?').run(uid, hashRecovery(code)).changes === 1;
    const last = (db.prepare('SELECT totp_step FROM users WHERE id = ?').get(uid) as any)?.totp_step ?? -1;
    const step = verifyCode(secret, code, last);
    if (step === null) return false;
    // Two sign-ins racing with the same code: only one moves the step on.
    return db.prepare('UPDATE users SET totp_step = ? WHERE id = ? AND (totp_step IS NULL OR totp_step < ?)').run(step, uid, step).changes === 1;
  }
  const freshRecovery = (uid: string) => {
    const codes = newRecoveryCodes();
    db.transaction(() => {
      db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(uid);
      for (const c of codes) db.prepare('INSERT INTO recovery_codes (user_id, hash) VALUES (?, ?)').run(uid, hashRecovery(c));
    })();
    return codes;
  };
  const passwordOk = async (uid: string, password: unknown) => {
    const row = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(uid) as any;
    return typeof password === 'string' && !!password && !!row && (await argon2.verify(row.pass_hash, password));
  };
  // Settings › Two-step sign-in. Turning it on, off, or making new recovery
  // codes asks for the password again (and, once on, a code): a session left
  // open on someone else's screen must not be able to change it. A wrong one
  // is 403, not 401: to the web app a 401 means the session is gone.
  const limited = { preHandler: (app as any).requireUser, config: { rateLimit: { max: config.loginRateMax, timeWindow: '1 minute' } } };
  const twoFactorStatus = (uid: string) => {
    const r = db.prepare('SELECT totp_secret, oidc_sub FROM users WHERE id = ?').get(uid) as any;
    const left = (db.prepare('SELECT COUNT(*) n FROM recovery_codes WHERE user_id = ?').get(uid) as any).n as number;
    return { enabled: !!r?.totp_secret, recoveryLeft: r?.totp_secret ? left : 0, sso: !!r?.oidc_sub };
  };
  app.get('/api/auth/2fa', { preHandler: (app as any).requireUser }, async (req) => twoFactorStatus(req.user!.id));
  const Setup = z.object({ password: z.string().min(1).max(256) });
  app.post('/api/auth/2fa/setup', limited, async (req, reply) => {
    const body = Setup.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'enter your password' });
    if (twoFactorStatus(req.user!.id).enabled) return reply.code(409).send({ error: 'two-step sign-in is already on' });
    if (!(await passwordOk(req.user!.id, body.data.password))) return reply.code(403).send({ error: 'wrong password' });
    const secret = newSecret();
    db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?').run(secret, req.user!.id);
    return { secret, uri: otpauthUri(secret, req.user!.name) };
  });
  const Code = z.object({ code: z.string().min(1).max(40) });
  app.post('/api/auth/2fa/enable', limited, async (req, reply) => {
    const body = Code.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'enter the code from your authenticator app' });
    const r = db.prepare('SELECT totp_secret, totp_pending FROM users WHERE id = ?').get(req.user!.id) as any;
    if (r.totp_secret) return reply.code(409).send({ error: 'two-step sign-in is already on' });
    if (!r.totp_pending) return reply.code(400).send({ error: 'start the setup again' });
    const step = verifyCode(r.totp_pending, body.data.code);
    if (step === null) return reply.code(403).send({ error: 'wrong code. Check the time on your phone and try the newest code' });
    db.prepare('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_step = ? WHERE id = ?').run(step, req.user!.id);
    return { ok: true, recoveryCodes: freshRecovery(req.user!.id) };
  });
  const Confirm = z.object({ password: z.string().min(1).max(256), code: z.string().min(1).max(40) });
  const confirmed = async (req: FastifyRequest, reply: FastifyReply) => {
    const body = Confirm.safeParse(req.body);
    if (!body.success) { reply.code(400).send({ error: 'enter your password and a code' }); return false; }
    const r = db.prepare('SELECT totp_secret FROM users WHERE id = ?').get(req.user!.id) as any;
    if (!r.totp_secret) { reply.code(409).send({ error: 'two-step sign-in is off' }); return false; }
    if (!(await passwordOk(req.user!.id, body.data.password))) { reply.code(403).send({ error: 'wrong password' }); return false; }
    if (!secondStep(req.user!.id, r.totp_secret, body.data.code)) { reply.code(403).send({ error: 'wrong code' }); return false; }
    return true;
  };
  app.post('/api/auth/2fa/recovery', limited, async (req, reply) => {
    if (!(await confirmed(req, reply))) return reply;
    return { ok: true, recoveryCodes: freshRecovery(req.user!.id) };
  });
  app.post('/api/auth/2fa/disable', limited, async (req, reply) => {
    if (!(await confirmed(req, reply))) return reply;
    turnOffTwoFactor(db, req.user!.id);
    return { ok: true };
  });

  // Settings › Account email: what links an account to its owner's first
  // single sign-on (oidc.ts). Admins only, for their own password account:
  // an email decides whose sign-on lands in an account, so nobody else may
  // pick one. A linked account's email comes from the provider.
  app.get('/api/auth/email', { preHandler: (app as any).requireAdmin }, async (req) => {
    const r = db.prepare('SELECT email, oidc_sub FROM users WHERE id = ?').get(req.user!.id) as any;
    return { email: r?.email || '', sso: !!r?.oidc_sub };
  });
  const Email = z.object({ password: z.string().min(1).max(256), email: z.union([z.literal(''), z.string().trim().toLowerCase().email().max(254)]) });
  app.post('/api/auth/email', { preHandler: (app as any).requireAdmin, config: { rateLimit: { max: config.loginRateMax, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = Email.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'enter a valid email address' });
    const r = db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(req.user!.id) as any;
    if (r?.oidc_sub) return reply.code(409).send({ error: 'this account uses single sign-on: its email comes from there' });
    if (!(await passwordOk(req.user!.id, body.data.password))) return reply.code(403).send({ error: 'wrong password' });
    const email = body.data.email;
    if (email && db.prepare('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE AND id != ?').get(email, req.user!.id)) return reply.code(409).send({ error: 'another account already has that email' });
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email || null, req.user!.id);
    return { email };
  });

  app.post('/api/auth/logout', { preHandler: (app as any).requireUser }, async (req) => { db.prepare('DELETE FROM tokens WHERE token = ?').run(req.tokenId); revoke([req.tokenId!]); return { ok: true }; });
  app.get('/api/auth/me', { preHandler: (app as any).requireUser }, async (req) => publicUser(req.user!));

  const Password = z.object({ current: z.string().optional(), password: z.string().min(8).max(256) });
  app.post('/api/auth/password', { preHandler: (app as any).requireUser }, async (req, reply) => {
    const body = Password.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'password must be at least 8 characters' });
    const row = db.prepare('SELECT pass_hash, must_change_pw FROM users WHERE id = ?').get(req.user!.id) as any;
    if (!row.must_change_pw && !(body.data.current && (await argon2.verify(row.pass_hash, body.data.current)))) return reply.code(401).send({ error: 'current password is wrong' });
    db.prepare('UPDATE users SET pass_hash = ?, must_change_pw = 0 WHERE id = ?').run(await argon2.hash(body.data.password, { type: argon2.argon2id }), req.user!.id);
    // Other sessions of this account are logged out; this one stays. The
    // speakers' own token stays too: it opens nothing but streams.
    const gone = (db.prepare("SELECT token FROM tokens WHERE user_id = ? AND token != ? AND kind != 'speaker'").all(req.user!.id, req.tokenId) as any[]).map((r) => r.token as string);
    db.prepare("DELETE FROM tokens WHERE user_id = ? AND token != ? AND kind != 'speaker'").run(req.user!.id, req.tokenId);
    revoke(gone);
    return { ok: true };
  });
  app.get('/api/auth/devices', { preHandler: (app as any).requireUser }, async (req) => ({
    devices: (db.prepare('SELECT token, device, kind, created, last_seen FROM tokens WHERE user_id = ? ORDER BY last_seen DESC').all(req.user!.id) as any[]).map((t) => ({ id: t.token.slice(0, 8), device: t.device, kind: t.kind, created: t.created, lastSeen: t.last_seen, current: t.token === req.tokenId })),
  }));
  app.delete('/api/auth/devices/:id', { preHandler: (app as any).requireUser }, async (req) => {
    const id = (req.params as any).id as string;
    const gone = (db.prepare('SELECT token FROM tokens WHERE user_id = ? AND substr(token, 1, 8) = ?').all(req.user!.id, id) as any[]).map((r) => r.token as string);
    db.prepare('DELETE FROM tokens WHERE user_id = ? AND substr(token, 1, 8) = ?').run(req.user!.id, id);
    revoke(gone);
    return { ok: true };
  });

  // --- admin: users, roles, invites ---
  // Last seen: the newest use of any of the person's own sign-ins. Home
  // Assistant (household/service) and the server's speaker token touch theirs
  // on their own, so they never count.
  app.get('/api/users', { preHandler: (app as any).requireAdmin }, async () => ({ users: db.prepare(`SELECT id, name, display_name, role, must_change_pw, created,
      MAX(COALESCE(last_seen, 0), COALESCE((SELECT MAX(t.last_seen) FROM tokens t WHERE t.user_id = users.id AND t.kind NOT IN ('household', 'service', 'speaker')), 0)) AS last_seen
    FROM users ORDER BY name`).all().map((u: any) => ({ ...u, last_seen: u.last_seen || null })) }));
  const Role = z.object({ role: z.enum(['admin', 'user']) });
  app.post('/api/users/:id/role', { preHandler: (app as any).requireAdmin }, async (req, reply) => {
    const body = Role.safeParse(req.body); if (!body.success) return reply.code(400).send({ error: 'role must be admin or user' });
    const id = (req.params as any).id as string;
    if (id === req.user!.id && body.data.role !== 'admin') return reply.code(400).send({ error: 'you cannot demote yourself' });
    const r = db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.data.role, id);
    if (!r.changes) return reply.code(404).send({ error: 'no such user' });
    return { ok: true };
  });
  app.delete('/api/users/:id', { preHandler: (app as any).requireAdmin }, async (req, reply) => {
    const id = (req.params as any).id as string;
    if (id === req.user!.id) return reply.code(400).send({ error: 'you cannot delete yourself' });
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) return reply.code(404).send({ error: 'no such user' });
    const gone = (db.prepare('SELECT token FROM tokens WHERE user_id = ?').all(id) as any[]).map((r) => r.token as string);
    // Their live session first (sockets, speakers, pending saves), so nothing
    // of it is written back once the rows are gone.
    (app as any).sessionForget?.(id);
    // Everything of theirs goes with them (nothing cascades but tokens, and
    // playlist rows with their playlists). Every table with a user_id
    // (db.ts), and their kv rows. A song's lyric sync job and a problem
    // report sent to the admin stay, without the account: the job is the
    // song's, the report already carries the name it was sent under.
    const r = db.transaction(() => {
      const r = db.prepare('DELETE FROM users WHERE id = ?').run(id);
      if (!r.changes) return r;
      for (const t of ['likes', 'album_likes', 'artist_follows', 'playlists', 'plays', 'prefs', 'play_events', 'daily_mixes', 'radios', 'spotify_pending', 'my_requests']) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(id);
      for (const t of ['lyric_jobs', 'reports']) db.prepare(`UPDATE ${t} SET user_id = NULL WHERE user_id = ?`).run(id);
      db.prepare('DELETE FROM kv WHERE k IN (?, ?, ?)').run(`session:${id}`, `session:${id}:queue`, `explore:${id}`);
      return r;
    })();
    if (!r.changes) return reply.code(404).send({ error: 'no such user' });
    revoke(gone);
    return { ok: true };
  });
  // Someone forgot their password: an admin gives them a temporary one (their
  // own, or one made here and shown once), signs them out everywhere, and they
  // choose a new one at their next sign-in (must_change_pw). Not for your own
  // account: that is the normal change-password, which asks for the current
  // one. Roles are untouched. The speakers' tokens stay, as with a change:
  // they open nothing but streams.
  const Reset = z.object({ password: z.string().min(8).max(256).optional() });
  app.post('/api/users/:id/password', { preHandler: (app as any).requireAdmin, config: { rateLimit: { max: config.loginRateMax, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = Reset.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'password must be at least 8 characters' });
    const id = (req.params as any).id as string;
    if (id === req.user!.id) return reply.code(400).send({ error: 'change your own password in Settings' });
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) return reply.code(404).send({ error: 'no such user' });
    const password = body.data.password ?? tempPassword();
    const hash = await argon2.hash(password, { type: argon2.argon2id });
    const gone = db.transaction(() => {
      db.prepare('UPDATE users SET pass_hash = ?, must_change_pw = 1 WHERE id = ?').run(hash, id);
      const g = (db.prepare("SELECT token FROM tokens WHERE user_id = ? AND kind != 'speaker'").all(id) as any[]).map((r) => r.token as string);
      db.prepare("DELETE FROM tokens WHERE user_id = ? AND kind != 'speaker'").run(id);
      return g;
    })();
    revoke(gone);
    app.log.info(`password reset for ${id} by ${req.user!.id}`);
    return { password };
  });
  // A household controller signed in as an admin (Home Assistant) follows every
  // account's session: it gets a sign-in per account, listed in that account's
  // devices as "<device> (household)" so its owner can see and revoke it. One
  // per account and device; asking again returns the same one.
  const Household = z.object({ device: z.string().min(1).max(60).default('Home Assistant') });
  app.post('/api/users/:id/household-token', { preHandler: (app as any).requireAdmin }, async (req, reply) => {
    const body = Household.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'device must be 1-60 characters' });
    const id = (req.params as any).id as string;
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) return reply.code(404).send({ error: 'no such user' });
    const device = `${body.data.device} (household)`;
    const have = db.prepare("SELECT token FROM tokens WHERE user_id = ? AND device = ? AND kind = 'household'").get(id, device) as { token: string } | undefined;
    if (have) return { token: have.token };
    const t = newToken();
    db.prepare("INSERT INTO tokens (token, user_id, device, kind, created, last_seen) VALUES (?, ?, ?, 'household', ?, ?)").run(t, id, device, Date.now(), Date.now());
    return { token: t };
  });
  app.post('/api/invites', { preHandler: (app as any).requireAdmin }, async () => {
    const code = newToken();
    db.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run(`invite:${code}`, String(Date.now() + INVITE_TTL));
    return { code, expires: Date.now() + INVITE_TTL };
  });
  const Register = z.object({ invite: z.string().min(1), username: z.string().regex(/^[a-z0-9_.-]{2,32}$/i, 'letters, digits, . _ - only'), password: z.string().min(8).max(256) });
  app.post('/api/auth/register', { config: { rateLimit: { max: config.loginRateMax, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = Register.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0]?.message || 'bad request' });
    const inviteOk = () => { const inv = db.prepare('SELECT v FROM kv WHERE k = ?').get(`invite:${body.data.invite}`) as any; return !!inv && Number(inv.v) >= Date.now(); };
    const nameTaken = () => !!db.prepare('SELECT 1 FROM users WHERE name = ?').get(body.data.username);
    if (!inviteOk()) return reply.code(400).send({ error: 'invite is invalid or expired' });
    if (nameTaken()) return reply.code(409).send({ error: 'that name is taken' });
    const hash = await argon2.hash(body.data.password, { type: argon2.argon2id });
    // Checked again after the hash (another registration may have used the
    // invite or taken the name meanwhile), and the invite used up in the same
    // transaction as the account is made: one invite, one account.
    const id = userId();
    const t = newToken();
    const made = db.transaction((): 'ok' | 'invite' | 'name' => {
      if (!inviteOk()) return 'invite';
      if (nameTaken()) return 'name';
      db.prepare('INSERT INTO users (id, name, pass_hash, role, must_change_pw, created) VALUES (?, ?, ?, ?, 0, ?)').run(id, body.data.username, hash, 'user', Date.now());
      db.prepare('DELETE FROM kv WHERE k = ?').run(`invite:${body.data.invite}`);
      db.prepare('INSERT INTO tokens (token, user_id, device, kind, created, last_seen) VALUES (?, ?, ?, ?, ?, ?)').run(t, id, 'web', 'web', Date.now(), Date.now());
      return 'ok';
    })();
    if (made === 'invite') return reply.code(400).send({ error: 'invite is invalid or expired' });
    if (made === 'name') return reply.code(409).send({ error: 'that name is taken' });
    return { token: t, user: { id, name: body.data.username, role: 'user', mustChangePassword: false } };
  });
}
