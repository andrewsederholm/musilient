// Turn an .m3u / .m3u8 file into a playlist for one account (#19), once.
//   docker exec musilient node server/dist/import-m3u.js <username> <file.m3u8> [--name "Name"] [--folder "Years/2016"] [--dry-run]
// --folder puts the playlist in that folder of Your Library (made if missing).
// The songs must already be in the library (scanned). Entries that aren't are
// listed and skipped. A playlist with the same name is never touched.
import { config } from './config.js';
import { openDb } from './db.js';
import { audioContentId } from './ids.js';
import { importM3u } from './m3uImport.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const ni = args.indexOf('--name');
const name = ni >= 0 ? args[ni + 1] : undefined;
const fi = args.indexOf('--folder');
const folder = fi >= 0 ? args[fi + 1] : undefined;
const [user, file] = args.filter((a, i) => !a.startsWith('--') && !(ni >= 0 && i === ni + 1) && !(fi >= 0 && i === fi + 1));
if (!user || !file) { console.error('usage: node server/dist/import-m3u.js <username> <file.m3u8> [--name "Name"] [--folder "Years/2016"] [--dry-run]'); process.exit(2); }

const db = openDb(config.dataDir);
const u = db.prepare('SELECT id, name FROM users WHERE name = ?').get(user) as { id: string; name: string } | undefined;
if (!u) { console.error(`no account called ${user}`); process.exit(1); }
const r = await importM3u(db, u.id, file, { name, folder, dryRun, idOf: audioContentId });
db.close();
if (r.refused) { console.error(r.refused); process.exit(1); }
for (const m of r.missing) console.log(`not in the library: ${m}`);
console.log(`${dryRun ? 'would add' : 'added'} ${r.added} songs to "${r.name}" for ${u.name}${r.folder ? ` in folder "${r.folder}"` : ''}${r.missing.length ? `, ${r.missing.length} not found` : ''}${dryRun ? ' (dry run: nothing changed)' : ''}`);
