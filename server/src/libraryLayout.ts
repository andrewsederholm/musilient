// Your Library's own arrangement, per account, the same on every device:
// the order people drag their playlists, saved albums and followed artists
// into, and folders holding some of them. Folders go inside folders, up to
// MAX_DEPTH levels (a folder at the top is level 1).
//
// The order is a list of ids (a folder takes a place in it like anything
// else); each folder has its own list, which can hold folders too. What the
// library holds is not kept here: an id here that is no longer saved is
// skipped by the app, and something saved with no place here shows at the
// top (new things first, like Spotify). Deleting a folder puts what it held
// where the folder was, one level up; nothing in it is ever removed.
//
// Apps from before nesting know one level only, so when they save they
// would undo it: a save without `nested: true` (writeLayout's `nested`) may
// reorder things but leaves every folder in the folder it is in.
//
// Every change tells the account's other clients over the session socket
// ({ type: 'prefs', prefs: { _libraryLayout } }), which read it again.
// x-musilient-rev is the writer's own mark for its change, sent back with the
// ping so that client knows the change is the one it already shows.
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DB } from './db.js';
import { storeArtwork } from './artwork.js';

export const folderId = () => `fd_${crypto.randomBytes(12).toString('hex')}`;
const isFolder = (id: string) => id.startsWith('fd_');
const ID = /^[\w-]{1,64}$/;
const MAX = 20000;
export const MAX_DEPTH = 5;

export type Layout = { order: string[]; folders: { id: string; name: string; cover?: string; items: string[] }[] };

export function readLayout(db: DB, uid: string): Layout {
  const folders = db.prepare('SELECT id, name, cover_hash FROM library_folders WHERE user_id = ? ORDER BY created').all(uid) as { id: string; name: string; cover_hash: string | null }[];
  const rows = db.prepare('SELECT item_id, folder_id FROM library_order WHERE user_id = ? ORDER BY pos, item_id').all(uid) as { item_id: string; folder_id: string | null }[];
  const known = new Set(folders.map((f) => f.id));
  const inside = new Map(folders.map((f) => [f.id, [] as string[]]));
  // Where each folder sits; one in a loop or too deep is shown at the top
  // instead (writeLayout never stores either, this is only a safety net).
  const parent = new Map<string, string>();
  for (const r of rows) if (isFolder(r.item_id) && known.has(r.item_id) && r.folder_id && known.has(r.folder_id)) parent.set(r.item_id, r.folder_id);
  const sane = (id: string) => { let d = 1; for (let p = parent.get(id); p; p = parent.get(p)) { if (p === id || ++d > MAX_DEPTH) return false; } return true; };
  const order: string[] = [];
  for (const r of rows) {
    if (isFolder(r.item_id) && !known.has(r.item_id)) continue;
    if (r.folder_id && inside.has(r.folder_id) && (!isFolder(r.item_id) || sane(r.item_id))) inside.get(r.folder_id)!.push(r.item_id);
    else order.push(r.item_id);
  }
  // A folder always has a place: a new one goes first.
  const placed = new Set([...order, ...[...inside.values()].flat()]);
  for (const f of [...folders].reverse()) if (!placed.has(f.id)) order.unshift(f.id);
  // cover: only for a folder with a picture (its hash, so a client knows when it changed).
  return { order, folders: folders.map((f) => ({ id: f.id, name: f.name, ...(f.cover_hash ? { cover: f.cover_hash } : {}), items: inside.get(f.id)! })) };
}

// The whole arrangement at once, as the app has it after a drag. What does
// not fit is put right rather than refused: an id twice keeps its first
// place; a folder inside itself (a loop) keeps the first place reached from
// the top; a folder deeper than MAX_DEPTH goes right after the folder it
// would have been in (one level up); a folder deleted on another device
// meanwhile leaves its things where it was.
// nested: false is an app from before nesting (see the top): every folder
// that is inside a folder stays there, only the order around it changes.
export function writeLayout(db: DB, uid: string, order: string[], inFolders: Record<string, string[]>, nested = true) {
  const mine = new Set((db.prepare('SELECT id FROM library_folders WHERE user_id = ?').all(uid) as { id: string }[]).map((r) => r.id));
  const lists = new Map<string, string[]>(Object.entries(inFolders).map(([fid, ids]) => [fid, [...ids]]));
  let top = [...order];
  if (!nested) {
    const home = new Map<string, { in: string; at: number }>();
    for (const f of readLayout(db, uid).folders) f.items.forEach((id, at) => { if (isFolder(id)) home.set(id, { in: f.id, at }); });
    // A top-level folder the old app put in a folder is taken out (it then
    // goes first at the top, like a new one), as one-level apps expect.
    for (const [fid, ids] of lists) lists.set(fid, ids.filter((id) => !isFolder(id) || !mine.has(id) || home.get(id)?.in === fid));
    top = top.filter((id) => !isFolder(id) || !home.has(id));
    for (const [id, h] of home) {
      if (!mine.has(h.in)) continue;
      const l = lists.get(h.in) ?? []; lists.set(h.in, l);
      if (!l.includes(id)) l.splice(Math.min(h.at, l.length), 0, id);
    }
  }

  const seen = new Set<string>(), gone = new Set<string>();
  const rows: [string, string | null, number][] = [];
  // One list at `depth` (0: the top). Returns the folders too deep to go in
  // it, for the caller to put right after this list's folder.
  const place = (ids: string[], into: string | null, depth: number): string[] => {
    const out: string[] = [], spill: string[] = [];
    const add = (id: string) => {
      if (seen.has(id)) return;
      if (isFolder(id) && !mine.has(id)) {
        // Deleted meanwhile: what it held takes its place.
        if (gone.has(id)) return; gone.add(id);
        for (const x of lists.get(id) || []) add(x);
        return;
      }
      if (isFolder(id) && depth + 1 > MAX_DEPTH) { spill.push(id); return; }
      seen.add(id); out.push(id);
      if (isFolder(id)) for (const b of place(lists.get(id) || [], id, depth + 1)) add(b);
    };
    for (const id of ids) add(id);
    out.forEach((id, i) => rows.push([id, into, i]));
    return spill;
  };
  // Folders not reached from the top (not sent, or only in a loop) go first,
  // like a new one; things in deleted folders not reached go last.
  const reached = new Set<string>();
  const walk = (ids: string[]) => { for (const id of ids) if (isFolder(id) && !reached.has(id)) { reached.add(id); walk(lists.get(id) || []); } };
  walk(top);
  // Start from the ones no folder holds, so what they hold stays inside them.
  const held = new Set([...lists].filter(([fid]) => mine.has(fid)).flatMap(([, ids]) => ids));
  const loose = [...mine].filter((f) => !reached.has(f) && !held.has(f));
  walk(loose);
  for (const f of mine) if (!reached.has(f)) { loose.push(f); walk([f]); } // only in a loop
  const orphans = [...lists.keys()].filter((fid) => !mine.has(fid) && !reached.has(fid));
  place([...loose, ...top, ...orphans], null, 0);
  db.transaction(() => {
    db.prepare('DELETE FROM library_order WHERE user_id = ?').run(uid);
    const ins = db.prepare('INSERT INTO library_order (user_id, item_id, folder_id, pos) VALUES (?, ?, ?, ?)');
    for (const [id, fid, i] of rows) ins.run(uid, id, fid, i);
  })();
}

// How deep a folder is: 1 at the top, 2 inside a top-level folder, and so on.
export function folderDepth(l: Layout, id: string): number {
  const parent = new Map<string, string>();
  for (const f of l.folders) for (const x of f.items) if (isFolder(x)) parent.set(x, f.id);
  let d = 1; for (let p = parent.get(id); p && d <= MAX_DEPTH; p = parent.get(p)) d++;
  return d;
}

export function registerLibraryLayout(app: FastifyInstance, db: DB, cacheDir?: string) {
  const auth = { preHandler: (app as any).requireUser };
  const uid = (req: any) => req.user.id as string;
  const told = (req: any) => {
    const rev = String(req.headers['x-musilient-rev'] || '').slice(0, 64) || String(Date.now());
    (app as any).sessionLibraryLayout?.(uid(req), rev);
  };
  const ownFolder = (req: any, id: string) => db.prepare('SELECT * FROM library_folders WHERE id = ? AND user_id = ?').get(id, uid(req)) as any;
  const Ids = z.array(z.string().regex(ID)).max(MAX);
  const Name = z.object({ name: z.string().trim().min(1).max(120) });

  app.get('/api/library/layout', auth, async (req) => readLayout(db, uid(req)));
  app.put('/api/library/layout', auth, async (req, reply) => {
    const b = z.object({ order: Ids, folders: z.record(z.string().regex(ID), Ids).default({}), nested: z.boolean().optional() }).safeParse(req.body);
    if (!b.success) return reply.code(400).send({ error: 'order required' });
    if (b.data.order.length + Object.values(b.data.folders).reduce((n, l) => n + l.length, 0) > MAX) return reply.code(400).send({ error: 'too many' });
    writeLayout(db, uid(req), b.data.order, b.data.folders, b.data.nested === true);
    told(req);
    return readLayout(db, uid(req));
  });
  // A new folder goes first in the library, empty; with `parent`, first in
  // that folder (refused when that would be deeper than MAX_DEPTH).
  app.post('/api/library/folders', auth, async (req, reply) => {
    const b = Name.extend({ parent: z.string().regex(ID).optional() }).safeParse(req.body); if (!b.success) return reply.code(400).send({ error: 'name required' });
    const parent = b.data.parent ?? null;
    if (parent) {
      if (!ownFolder(req, parent)) return reply.code(404).send({ error: 'no such folder' });
      if (folderDepth(readLayout(db, uid(req)), parent) >= MAX_DEPTH) return reply.code(400).send({ error: `folders go ${MAX_DEPTH} levels deep at most` });
    }
    const id = folderId(), now = Date.now();
    db.transaction(() => {
      db.prepare('INSERT INTO library_folders (id, user_id, name, created, updated) VALUES (?, ?, ?, ?, ?)').run(id, uid(req), b.data.name, now, now);
      const first = (db.prepare('SELECT MIN(pos) m FROM library_order WHERE user_id = ? AND folder_id IS ?').get(uid(req), parent) as any).m as number | null;
      db.prepare('INSERT INTO library_order (user_id, item_id, folder_id, pos) VALUES (?, ?, ?, ?)').run(uid(req), id, parent, (first ?? 0) - 1);
    })();
    told(req);
    return { id, name: b.data.name };
  });
  app.patch('/api/library/folders/:id', auth, async (req, reply) => {
    const f = ownFolder(req, (req.params as any).id); if (!f) return reply.code(404).send({ error: 'no such folder' });
    const b = Name.safeParse(req.body); if (!b.success) return reply.code(400).send({ error: 'name required' });
    db.prepare('UPDATE library_folders SET name = ?, updated = ? WHERE id = ?').run(b.data.name, Date.now(), f.id);
    told(req);
    return { ok: true };
  });
  // A folder's own picture (JPEG/PNG/WebP), stored like a playlist cover.
  app.post('/api/library/folders/:id/cover', auth, async (req, reply) => {
    const f = ownFolder(req, (req.params as any).id); if (!f) return reply.code(404).send({ error: 'no such folder' });
    if (!cacheDir) return reply.code(503).send({ error: 'no art store' });
    const chunks: Buffer[] = []; let n = 0;
    try { for await (const c of req.raw) { n += c.length; if (n > 12 * 1024 * 1024) throw new Error('too large'); chunks.push(c as Buffer); } } catch { return reply.code(413).send({ error: 'too large' }); }
    try {
      const { hash } = await storeArtwork(cacheDir, Buffer.concat(chunks));
      db.prepare('UPDATE library_folders SET cover_hash = ?, updated = ? WHERE id = ?').run(hash, Date.now(), f.id);
      told(req);
      return { ok: true, cover: hash };
    } catch { return reply.code(400).send({ error: 'not an image' }); }
  });
  // What the folder held takes the folder's place, in the folder's order:
  // one level up, in the folder that held it (or the top).
  app.delete('/api/library/folders/:id', auth, async (req, reply) => {
    const f = ownFolder(req, (req.params as any).id); if (!f) return reply.code(404).send({ error: 'no such folder' });
    const before = readLayout(db, uid(req));
    const items = before.folders.find((x) => x.id === f.id)?.items ?? [];
    const swap = (ids: string[]) => ids.flatMap((id) => (id === f.id ? items : [id]));
    const order = swap(before.order);
    const folders = Object.fromEntries(before.folders.filter((x) => x.id !== f.id).map((x) => [x.id, swap(x.items)]));
    db.transaction(() => {
      db.prepare('DELETE FROM library_folders WHERE id = ?').run(f.id);
      writeLayout(db, uid(req), order, folders);
    })();
    told(req);
    return { ok: true, items };
  });
}
