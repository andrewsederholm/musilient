// Turn an .m3u / .m3u8 file into a playlist for one account (#19), once.
//   docker exec musilient node server/dist/import-m3u.js <username> <file.m3u8> [--name "Name"] [--folder "Years/2016"] [--replace] [--dry-run]
// --folder puts the playlist in that folder of Your Library (made if missing).
// --replace: the playlist already exists; its songs become the file's (all
// entries must be in the library, else nothing changes).
// The songs must already be in the library (scanned). Entries that aren't are
// listed and skipped. Without --replace a playlist with the same name is never touched.
import { config } from './config.js';
import { openDb } from './db.js';
import { audioContentId } from './ids.js';
import { importM3u } from './m3uImport.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const replace = args.includes('--replace');
const ni = args.indexOf('--name');
const name = ni >= 0 ? args[ni + 1] : undefined;
const fi = args.indexOf('--folder');
const folder = fi >= 0 ? args[fi + 1] : undefined;
const [user, file] = args.filter((a, i) => !a.startsWith('--') && !(ni >= 0 && i === ni + 1) && !(fi >= 0 && i === fi + 1));
if (!user || !file) { console.error('usage: node server/dist/import-m3u.js <username> <file.m3u8> [--name "Name"] [--folder "Years/2016"] [--replace] [--dry-run]'); process.exit(2); }

const db = openDb(config.dataDir);
const u = db.prepare('SELECT id, name FROM users WHERE name = ?').get(user) as { id: string; name: string } | undefined;
if (!u) { console.error(`no account called ${user}`); process.exit(1); }
const r = await importM3u(db, u.id, file, { name, folder, dryRun, replace, idOf: audioContentId });
db.close();
if (r.refused) { console.error(r.refused); process.exit(1); }
for (const m of r.missing) console.log(`not in the library: ${m}`);
const verb = r.replaced ? (dryRun ? 'would replace the songs of' : 'replaced the songs of') : (dryRun ? 'would add songs to' : 'added songs to');
console.log(`${verb} "${r.name}" (${r.added} songs) for ${u.name}${r.folder ? ` in folder "${r.folder}"` : ''}${r.missing.length ? `, ${r.missing.length} not found` : ''}${dryRun ? ' (dry run: nothing changed)' : ''}`);
