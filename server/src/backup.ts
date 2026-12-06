// Nightly database backup (#21). Every playlist, like, play and account
// lives only in the database, so once a night it is copied, while the
// server keeps running, to BACKUP_DIR (default <data>/backups) as
// musilient-YYYY-MM-DD-HHMM.db.gz (gzipped: a fraction of the size, which
// matters on a small VM disk), and only the newest few are kept.
//
// SQLite's online backup copies a consistent snapshot even mid-write, so
// nothing has to stop. Each copy is checked (quick_check) before it counts,
// and written under a temporary name first, so a crash mid-copy never
// leaves a half file that looks like a backup. Restoring is plain: stop the
// server, gunzip a copy to musilient.db (and delete musilient.db-wal and
// -shm), start it.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import type { DB } from './db.js';
import type { TaskDef } from './tasks.js';

const NAME = /^musilient-\d{4}-\d{2}-\d{2}-\d{4}\.db\.gz$/;

const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

// The finished backups in dir, newest first (the names sort by time).
export function listBackups(dir: string): string[] {
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => NAME.test(n)).sort().reverse();
}

export async function backupDb(db: DB, dir: string, o: { keep: number; now?: Date; log?: (m: string) => void }) {
  fs.mkdirSync(dir, { recursive: true });
  const name = `musilient-${stamp(o.now ?? new Date())}.db.gz`;
  const file = path.join(dir, name);
  const tmp = path.join(dir, `${name.slice(0, -3)}.partial`); // the plain copy
  const gz = `${file}.partial`;
  const scratch = [tmp, `${tmp}-wal`, `${tmp}-shm`, gz];
  for (const f of scratch) fs.rmSync(f, { force: true });
  try {
    await db.backup(tmp);
    // The copy inherits WAL mode; switch it to a plain journal so each
    // backup is one self-contained file with no -wal/-shm beside it.
    const copy = new Database(tmp, { fileMustExist: true });
    try {
      copy.pragma('journal_mode = DELETE');
      const ok = (copy.pragma('quick_check', { simple: true }) as string);
      if (ok !== 'ok') throw new Error(`the copy failed its check: ${ok}`);
    } finally { copy.close(); }
    await pipeline(fs.createReadStream(tmp), zlib.createGzip({ level: 6 }), fs.createWriteStream(gz));
    fs.renameSync(gz, file);
    fs.rmSync(tmp, { force: true });
  } catch (e) {
    for (const f of scratch) fs.rmSync(f, { force: true });
    throw e;
  }
  const size = fs.statSync(file).size;
  // Prune only after a good copy exists: a failing night never eats the old ones.
  const keep = Math.max(1, Math.floor(o.keep));
  const removed: string[] = [];
  for (const old of listBackups(dir).slice(keep)) {
    fs.rmSync(path.join(dir, old), { force: true });
    removed.push(old);
  }
  if (removed.length) o.log?.(`removed ${removed.join(', ')}`);
  return { file, size, kept: Math.min(keep, listBackups(dir).length), removed: removed.length };
}

const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

export function backupTask(db: DB, dir: string): TaskDef {
  return {
    id: 'backup', name: 'Back up the database', schedule: { mode: 'daily', at: '02:30' },
    // Alongside: a long library scan must never push the night's backup back.
    alongside: true,
    description: `Copy the database (accounts, playlists, likes, history) to ${dir} while the server runs, and keep the newest few`,
    settings: [{ key: 'keep', label: 'Backups to keep', type: 'number', min: 1, max: 90, default: 10 }],
    info: () => {
      const all = listBackups(dir);
      return all.length ? `${all.length} kept, newest ${all[0].slice(10, -6)}` : 'no backups yet';
    },
    run: async (ctx) => {
      ctx.step('Copying the database');
      const r = await backupDb(db, dir, { keep: ctx.setting<number>('keep'), log: ctx.log });
      return `${path.basename(r.file)} (${mb(r.size)}), ${r.kept} kept${r.removed ? `, ${r.removed} old removed` : ''}`;
    },
  };
}
