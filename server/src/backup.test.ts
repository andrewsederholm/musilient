import { describe, it, expect } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import zlib from 'node:zlib';
import { openDb } from './db.js';
import { backupDb, backupTask, listBackups } from './backup.js';
import { registerTasks } from './tasks.js';

const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `musilient-${tag}-`));
const at = (day: number, hhmm = '0230') => new Date(2026, 11, day, Number(hhmm.slice(0, 2)), Number(hhmm.slice(2)));

describe('nightly database backup', () => {
  it('writes a checked, openable copy that holds what the live database held', async () => {
    const data = tmp('bk'); const db = openDb(data);
    db.prepare("INSERT INTO kv (k, v) VALUES ('probe', 'hello')").run();
    const dir = path.join(data, 'backups');
    const r = await backupDb(db, dir, { keep: 10, now: at(6) });
    expect(path.basename(r.file)).toBe('musilient-2026-12-06-0230.db.gz');
    expect(r.size).toBeGreaterThan(0);
    const plain = path.join(tmp('bkopen'), 'restored.db');
    fs.writeFileSync(plain, zlib.gunzipSync(fs.readFileSync(r.file)));
    const copy = new Database(plain, { readonly: true });
    expect((copy.prepare("SELECT v FROM kv WHERE k = 'probe'").get() as any).v).toBe('hello');
    copy.close();
    expect(fs.readdirSync(dir)).toEqual(['musilient-2026-12-06-0230.db.gz']); // no .partial / -wal / -shm left behind
    db.close();
  });

  it('keeps only the newest N and never touches files that are not its own', async () => {
    const data = tmp('bkkeep'); const db = openDb(data);
    const dir = path.join(data, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'keep-me.txt'), 'x');
    for (let d = 1; d <= 5; d++) await backupDb(db, dir, { keep: 3, now: at(d) });
    expect(listBackups(dir)).toEqual(['musilient-2026-12-05-0230.db.gz', 'musilient-2026-12-04-0230.db.gz', 'musilient-2026-12-03-0230.db.gz']);
    expect(fs.existsSync(path.join(dir, 'keep-me.txt'))).toBe(true);
    db.close();
  });

  it('a failed copy leaves the old backups and no partial file', async () => {
    const data = tmp('bkfail'); const db = openDb(data);
    const dir = path.join(data, 'backups');
    await backupDb(db, dir, { keep: 1, now: at(1) });
    const broken = { backup: async () => { throw new Error('disk full'); } } as any;
    await expect(backupDb(broken, dir, { keep: 1, now: at(2) })).rejects.toThrow('disk full');
    expect(fs.readdirSync(dir)).toEqual(['musilient-2026-12-01-0230.db.gz']);
    db.close();
  });

  it('is a daily 02:30 task that runs from the dashboard and uses the keep setting', async () => {
    const data = tmp('bktask'); const db = openDb(data);
    const dir = path.join(data, 'backups');
    const def = backupTask(db, dir);
    expect(def.schedule).toEqual({ mode: 'daily', at: '02:30' });
    expect(def.settings?.find((s) => s.key === 'keep')?.default).toBe(10);
    expect(def.info!()).toBe('no backups yet');
    const app = Fastify(); app.decorate('requireAdmin', async () => {});
    registerTasks(app, db, [def]);
    expect((await app.inject({ method: 'POST', url: '/api/admin/tasks/backup/run' })).json()).toEqual({ started: true });
    for (let i = 0; i < 50 && !(await app.inject({ url: '/api/admin/tasks' })).json().tasks[0].last; i++) await new Promise((r) => setTimeout(r, 20));
    const t = (await app.inject({ url: '/api/admin/tasks' })).json().tasks[0];
    expect(t.last).toMatchObject({ ok: true });
    expect(t.last.summary).toMatch(/^musilient-\d{4}-\d{2}-\d{2}-\d{4}\.db\.gz \(\d+\.\d MB\), 1 kept$/);
    expect(listBackups(dir)).toHaveLength(1);
    expect(def.info!()).toMatch(/^1 kept, newest \d{4}-\d{2}-\d{2}-\d{4}$/);
    await app.close(); db.close();
  });
});
