// Single sign-on with OpenID Connect (Authentik, or any provider): the
// authorization code flow with PKCE, run by the server. The browser goes
// GET /api/auth/oidc/start -> the provider -> GET /api/auth/oidc/callback,
// which finds or makes the Musilient account and hands the browser a
// one-time code (?oidc=<code> on the web app's address). The web app trades
// it for an ordinary Musilient token at POST /api/auth/oidc/finish, so the
// token itself never rides in a URL. After that, nothing differs from a
// password sign-in. Password sign-in stays as it was.
//
// Who gets in: members of `userGroup` (the provider's `groups` claim); anyone
// else is sent back with ?oidc_error=pending ("waiting for approval").
// Which account: the one already linked to the person's provider id (sub);
// else the one with their email, which is linked then (once: a linked
// account never moves); else a new account, named after their username.
// Members of `adminGroup` are made admins; nobody is demoted here.
import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as oidc from 'openid-client';
import { z } from 'zod';
import type { DB } from './db.js';
import { token as newToken, userId } from './ids.js';
import { publicUser, type User } from './auth.js';

export type OidcOptions = {
  issuer: string; clientId: string; clientSecret: string; buttonLabel: string;
  userGroup: string; adminGroup: string;
  // The address the browser reaches Musilient at (PUBLIC_URL). Empty: worked
  // out from the request (the proxy's X-Forwarded-Proto/Host).
  publicUrl: string;
  // Tests only: a provider on plain http.
  allowHttp?: boolean;
  rateMax?: number;
};

export const oidcEnabled = (o: Pick<OidcOptions, 'issuer' | 'clientId' | 'clientSecret'>) => !!(o.issuer && o.clientId && o.clientSecret);

const PENDING_TTL = 10 * 60000; // start -> callback: time to log in at the provider
const HANDOFF_TTL = 2 * 60000; // callback -> finish: the page loading
const MAX_PENDING = 2000;

type Pending = { verifier: string; nonce: string; device: string; kind: string; at: number };
type Handoff = { token: string; user: User; at: number };

// A username for a new account: theirs at the provider, made to fit
// Musilient's rule (2-32 of a-z 0-9 . _ -), and free: name, name-2, name-3...
export function usernameFor(db: DB, claims: { preferred_username?: unknown; email?: unknown; name?: unknown }): string {
  const raw = [claims.preferred_username, typeof claims.email === 'string' ? claims.email.split('@')[0] : '', claims.name]
    .find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  let base = (raw || 'user').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 28);
  if (base.length < 2) base = `user${base}`;
  const taken = (n: string) => !!db.prepare('SELECT 1 FROM users WHERE name = ?').get(n);
  if (!taken(base)) return base;
  for (let i = 2; ; i++) { const n = `${base}-${i}`; if (!taken(n)) return n; }
}

// The provider's "name" claim (Authentik: the user's Name), tidied for
// display: no control characters, spaces collapsed, at most 64 characters.
export function displayNameFrom(...sources: Record<string, unknown>[]): string {
  for (const s of sources) {
    const v = s?.name;
    if (typeof v !== 'string') continue;
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    const clean = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64).trim();
    if (clean) return clean;
  }
  return '';
}

const groupsOf = (...sources: Record<string, unknown>[]): string[] => {
  const out = new Set<string>();
  for (const s of sources) {
    const g = s?.groups;
    if (Array.isArray(g)) for (const x of g) if (typeof x === 'string') out.add(x);
  }
  return [...out];
};

export function registerOidc(app: FastifyInstance, db: DB, opts: OidcOptions) {
  const enabled = oidcEnabled(opts);
  // What the sign-in page needs to know: whether to show the button.
  app.get('/api/auth/oidc', async () => (enabled ? { enabled: true, label: opts.buttonLabel } : { enabled: false }));
  if (!enabled) return;

  // The provider's settings, fetched once (again after a failure, so a
  // provider that was down at start does not need a restart).
  let discovered: Promise<oidc.Configuration> | null = null;
  const configuration = () => {
    discovered ??= oidc.discovery(new URL(opts.issuer), opts.clientId, opts.clientSecret, undefined, opts.allowHttp ? { execute: [oidc.allowInsecureRequests] } : undefined)
      .catch((e) => { discovered = null; throw e; });
    return discovered;
  };

  const pending = new Map<string, Pending>();
  const handoffs = new Map<string, Handoff>();
  const sweep = () => {
    const now = Date.now();
    for (const [k, v] of pending) if (now - v.at > PENDING_TTL) pending.delete(k);
    for (const [k, v] of handoffs) if (now - v.at > HANDOFF_TTL) handoffs.delete(k);
  };

  const base = (req: FastifyRequest) => opts.publicUrl || `${req.protocol}://${req.host}`;
  const redirectUri = (req: FastifyRequest) => `${base(req)}/api/auth/oidc/callback`;
  const back = (req: FastifyRequest, q: string) => `${base(req)}/?${q}`;
  // Phone sign-in (the native apps) bounces back to the app's own scheme, not the web
  // page: the app exchanges the one-time code for a token itself.
  const backTo = (req: FastifyRequest, kind: string | undefined, q: string) =>
    kind === 'phone' ? `musilient://oidc/callback?${q}` : back(req, q);
  const limit = { config: { rateLimit: { max: opts.rateMax ?? 10, timeWindow: '1 minute' } } };

  const Start = z.object({ device: z.string().max(80).default('web'), kind: z.enum(['web', 'desktop', 'phone']).default('web') });
  app.get('/api/auth/oidc/start', limit, async (req, reply) => {
    const q = Start.safeParse(req.query ?? {});
    if (!q.success) return reply.code(400).send({ error: 'bad request' });
    let cfg: oidc.Configuration;
    try { cfg = await configuration(); } catch (e) {
      app.log.warn(`single sign-on: the provider at ${opts.issuer} did not answer: ${(e as Error).message}`);
      return reply.redirect(backTo(req, q.data.kind, 'oidc_error=unavailable'));
    }
    sweep();
    if (pending.size >= MAX_PENDING) return reply.code(429).send({ error: 'too many sign-ins in progress, try again in a minute' });
    const state = oidc.randomState(), nonce = oidc.randomNonce(), verifier = oidc.randomPKCECodeVerifier();
    pending.set(state, { verifier, nonce, device: q.data.device || 'web', kind: q.data.kind, at: Date.now() });
    const url = oidc.buildAuthorizationUrl(cfg, {
      redirect_uri: redirectUri(req), scope: 'openid profile email', state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
    });
    return reply.redirect(url.href);
  });

  app.get('/api/auth/oidc/callback', limit, async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const state = typeof q.state === 'string' ? q.state : '';
    const p = pending.get(state);
    pending.delete(state);
    if (!p || Date.now() - p.at > PENDING_TTL) return reply.redirect(backTo(req, p?.kind, 'oidc_error=expired'));
    if (typeof q.error === 'string') { // the person said no at the provider, or the provider refused them
      app.log.info(`single sign-on: the provider answered ${q.error}`);
      return reply.redirect(backTo(req, p?.kind, q.error === 'access_denied' ? 'oidc_error=pending' : 'oidc_error=failed'));
    }
    let claims: Record<string, unknown>, info: Record<string, unknown> = {};
    try {
      const cfg = await configuration();
      const current = new URL(redirectUri(req));
      for (const [k, v] of Object.entries(q)) if (typeof v === 'string') current.searchParams.set(k, v);
      const tokens = await oidc.authorizationCodeGrant(cfg, current, { pkceCodeVerifier: p.verifier, expectedState: state, expectedNonce: p.nonce, idTokenExpected: true });
      claims = (tokens.claims() ?? {}) as Record<string, unknown>;
      // Groups and email are in the ID token with Authentik's default
      // mappings; the userinfo answer covers providers that only put them there.
      try { info = (await oidc.fetchUserInfo(cfg, tokens.access_token, String(claims.sub))) as Record<string, unknown>; } catch { /* the ID token is enough */ }
    } catch (e) {
      app.log.warn(`single sign-on failed: ${(e as Error).message}`);
      return reply.redirect(backTo(req, p.kind, 'oidc_error=failed'));
    }
    const sub = String(claims.sub || '');
    const email = String(claims.email || info.email || '').trim().toLowerCase();
    const groups = groupsOf(claims, info);
    if (!sub) return reply.redirect(backTo(req, p.kind, 'oidc_error=failed'));
    if (opts.userGroup && !groups.includes(opts.userGroup)) {
      app.log.info(`single sign-on: ${email || sub} is not in ${opts.userGroup} (yet)`);
      return reply.redirect(backTo(req, p.kind, 'oidc_error=pending'));
    }
    const admin = !!opts.adminGroup && groups.includes(opts.adminGroup);
    const name = usernameFor(db, { ...info, ...claims });
    const display = displayNameFrom(claims, info);
    // Accounts made here have no usable password: single sign-on only.
    const hash = await argon2.hash(crypto.randomBytes(32).toString('hex'), { type: argon2.argon2id });
    const found = db.transaction((): { u: User; how: string; token: string } => {
      let u = db.prepare('SELECT id, name, display_name, role, must_change_pw FROM users WHERE oidc_sub = ?').get(sub) as User | undefined;
      let how = 'signed in';
      if (!u && email) {
        u = db.prepare('SELECT id, name, display_name, role, must_change_pw FROM users WHERE email = ? COLLATE NOCASE AND oidc_sub IS NULL ORDER BY created LIMIT 1').get(email) as User | undefined;
        if (u) { db.prepare('UPDATE users SET oidc_sub = ? WHERE id = ?').run(sub, u.id); how = 'linked by email'; }
      }
      if (!u) {
        const id = userId(), free = db.prepare('SELECT 1 FROM users WHERE name = ?').get(name) ? usernameFor(db, { preferred_username: name }) : name;
        db.prepare('INSERT INTO users (id, name, pass_hash, role, must_change_pw, created, email, oidc_sub) VALUES (?, ?, ?, ?, 0, ?, ?, ?)')
          .run(id, free, hash, admin ? 'admin' : 'user', Date.now(), email || null, sub);
        u = { id, name: free, display_name: null, role: admin ? 'admin' : 'user', must_change_pw: 0 };
        how = 'new account';
      }
      if (admin && u.role !== 'admin') { db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(u.id); u = { ...u, role: 'admin' }; }
      // The provider owns the name: a rename there shows here at the next sign-in.
      if (display && display !== u.display_name) { db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(display, u.id); u = { ...u, display_name: display }; }
      if (email) db.prepare('UPDATE users SET email = ? WHERE id = ? AND (email IS NULL OR email = \'\')').run(email, u.id);
      // Signed in at the provider is signed in. An account still on a
      // password it must change (the default admin/admin, or a temporary one
      // from an admin) loses that password: clearing only the flag would
      // leave it working with nothing forcing the change.
      if (u.must_change_pw) { db.prepare('UPDATE users SET pass_hash = ?, must_change_pw = 0 WHERE id = ?').run(hash, u.id); u = { ...u, must_change_pw: 0 }; }
      const t = newToken();
      db.prepare('INSERT INTO tokens (token, user_id, device, kind, created, last_seen) VALUES (?, ?, ?, ?, ?, ?)').run(t, u.id, p.device, p.kind, Date.now(), Date.now());
      db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(Date.now(), u.id);
      return { u, how, token: t };
    })();
    app.log.info(`single sign-on: ${found.u.name} (${found.how})`);
    const code = crypto.randomBytes(24).toString('base64url');
    sweep();
    handoffs.set(code, { token: found.token, user: found.u, at: Date.now() });
    return reply.redirect(backTo(req, p.kind, `oidc=${code}`));
  });

  const Finish = z.object({ code: z.string().min(1).max(100) });
  app.post('/api/auth/oidc/finish', limit, async (req, reply) => {
    const body = Finish.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'bad request' });
    const h = handoffs.get(body.data.code);
    handoffs.delete(body.data.code);
    if (!h || Date.now() - h.at > HANDOFF_TTL) return reply.code(400).send({ error: 'that sign-in has expired, try again' });
    return { token: h.token, user: publicUser(h.user) };
  });
}

// The first admin's email from ADMIN_EMAIL, so its owner's first single
// sign-on links to it. It only fills an empty email: once one is set (here,
// or in Settings › Account email) the setting no longer touches it, and a
// linked account is left alone.
export function seedAdminEmail(db: DB, adminName: string, email: string) {
  if (!email) return;
  db.prepare("UPDATE users SET email = ? WHERE name = ? AND oidc_sub IS NULL AND (email IS NULL OR email = '')").run(email, adminName);
}
