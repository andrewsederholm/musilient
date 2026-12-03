// Last resort when the authenticator app and the recovery codes are both
// gone: turns two-step sign-in off for one account, from the server.
//   docker exec musilient node server/dist/reset-2fa.js <username>
// The password stays; the account signs in with it alone until two-step
// sign-in is set up again in Settings.
import { config } from './config.js';
import { openDb } from './db.js';
import { turnOffTwoFactor } from './auth.js';

const name = process.argv[2];
if (!name) { console.error('usage: node server/dist/reset-2fa.js <username>'); process.exit(2); }
const db = openDb(config.dataDir);
const u = db.prepare('SELECT id, name, totp_secret FROM users WHERE name = ?').get(name) as { id: string; name: string; totp_secret: string | null } | undefined;
if (!u) { console.error(`no account called ${name}`); process.exit(1); }
if (!u.totp_secret) { console.log(`two-step sign-in was already off for ${u.name}`); process.exit(0); }
turnOffTwoFactor(db, u.id);
db.close();
console.log(`two-step sign-in is off for ${u.name}. Sign in with the password, then set it up again in Settings.`);
