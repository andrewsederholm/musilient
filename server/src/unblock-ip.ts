// Lift a sign-in block (#20, ipblock.ts). Restart the container afterwards:
// the running server keeps its list in memory.
//   docker exec musilient node server/dist/unblock-ip.js <ip>
//   docker exec musilient node server/dist/unblock-ip.js --list
import { config } from './config.js';
import { openDb } from './db.js';

const arg = process.argv[2];
if (!arg) { console.error('usage: node server/dist/unblock-ip.js <ip> | --list'); process.exit(2); }
const db = openDb(config.dataDir);
if (arg === '--list') {
  const rows = db.prepare('SELECT ip, blocked, reason FROM blocked_ips ORDER BY blocked').all() as { ip: string; blocked: number; reason: string }[];
  if (!rows.length) console.log('no blocked addresses');
  for (const r of rows) console.log(`${r.ip}\t${new Date(r.blocked).toISOString()}\t${r.reason}`);
} else {
  const n = db.prepare('DELETE FROM blocked_ips WHERE ip = ?').run(arg).changes;
  console.log(n ? `${arg} is unblocked. Restart the container (docker restart musilient) for it to take effect.` : `${arg} was not blocked`);
}
db.close();
