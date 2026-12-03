// Built-in fail2ban (#20). The web app sits behind nginx, so a firewall ban on
// the server would ban the proxy (everyone); the app sees the real visitor's
// address (TRUST_PROXY), so it blocks that one instead.
// LOGIN_BLOCK_AFTER failed sign-ins within LOGIN_BLOCK_MINUTES from one
// address block it for good: every request from it gets 403, also after a
// restart (blocked_ips table). Lift one from the server:
//   docker exec musilient node server/dist/unblock-ip.js <ip>
import type { FastifyInstance } from 'fastify';
import type { DB } from './db.js';

export type IpBlock = { failed: (ip: string, username: string) => void; isBlocked: (ip: string) => boolean };

export function registerIpBlock(app: FastifyInstance, db: DB, opts: { after: number; minutes: number }): IpBlock {
  const blocked = new Set((db.prepare('SELECT ip FROM blocked_ips').all() as { ip: string }[]).map((r) => r.ip));
  const fails = new Map<string, number[]>();
  const windowMs = opts.minutes * 60_000;
  // Before everything else, the rate limiter included: a blocked address gets
  // nothing, not even a hint that it would have been throttled.
  app.addHook('onRequest', async (req, reply) => {
    if (blocked.has(req.ip)) return reply.code(403).send({ error: 'blocked' });
  });
  return {
    isBlocked: (ip) => blocked.has(ip),
    failed(ip, username) {
      app.log.warn(`failed sign-in for "${username.slice(0, 64)}" from ${ip}`);
      if (!(opts.after > 0) || blocked.has(ip)) return;
      const now = Date.now();
      const list = [...(fails.get(ip) || []).filter((t) => now - t < windowMs), now];
      if (fails.size > 10000) fails.clear();
      fails.set(ip, list);
      if (list.length < opts.after) return;
      fails.delete(ip);
      blocked.add(ip);
      db.prepare('INSERT OR IGNORE INTO blocked_ips (ip, blocked, reason) VALUES (?, ?, ?)').run(ip, now, `${list.length} failed sign-ins in ${opts.minutes} min (last: ${username.slice(0, 64)})`);
      app.log.warn(`blocked ${ip} for good after ${list.length} failed sign-ins in ${opts.minutes} minutes`);
    },
  };
}
