// One-time import of an .m3u / .m3u8 playlist file into one account's
// playlists (#19). After the import the playlist lives in Musilient like any
// other: the file is not watched, and importing the same name again is
// refused, so edits made in the app are never overwritten.
//
// Each entry is found by its path in the library first. When that path is
// not a track (the same audio is stored once, under another path), the
// file's audio id is worked out and looked up instead.
import fs from 'node:fs';
import path from 'node:path';
import type { DB } from './db.js';
import { playlistId } from './ids.js';
import { folderId, MAX_DEPTH } from './libraryLayout.js';

export const PLAYLIST_MAX = 10000;

// Lines that name a file, resolved against the playlist's own folder.
// Accepts UTF-8 with or without a BOM, CRLF, comments (#...), Windows
// backslashes and file:// URLs.
export function parseM3u(text: string, listFile: string): string[] {
  const dir = path.dirname(listFile);
  return text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      let p = l.replace(/\\/g, '/');
      if (p.startsWith('file://')) p = decodeURIComponent(p.slice('file://'.length));
      return path.isAbsolute(p) ? path.normalize(p) : path.resolve(dir, p);
    });
}

export type ImportResult = { playlistId?: string; name: string; added: number; missing: string[]; refused?: string; folder?: string; replaced?: boolean };

// "Years/2016" -> the folder's id in the account's library, creating any
// level that is missing (first in its parent, like a folder made in the app).
// An existing folder with the same name at the same level is reused.
export function ensureFolderPath(db: DB, userId: string, folderPath: string): string {
  const names = folderPath.split('/').map((n) => n.trim()).filter(Boolean);
  if (!names.length) throw new Error('empty folder path');
  if (names.length > MAX_DEPTH) throw new Error(`folders go ${MAX_DEPTH} levels deep at most`);
  let parent: string | null = null;
  for (const name of names) {
    const found = db.prepare(`SELECT f.id FROM library_folders f JOIN library_order o ON o.user_id = f.user_id AND o.item_id = f.id
      WHERE f.user_id = ? AND f.name = ? AND o.folder_id IS ? ORDER BY f.created LIMIT 1`).get(userId, name, parent) as { id: string } | undefined;
    if (found) { parent = found.id; continue; }
    const id = folderId(), now = Date.now();
    db.prepare('INSERT INTO library_folders (id, user_id, name, created, updated) VALUES (?, ?, ?, ?, ?)').run(id, userId, name, now, now);
    placeFirst(db, userId, id, parent);
    parent = id;
  }
  return parent!;
}

function placeFirst(db: DB, userId: string, itemId: string, folder: string | null) {
  const first = (db.prepare('SELECT MIN(pos) m FROM library_order WHERE user_id = ? AND folder_id IS ?').get(userId, folder) as { m: number | null }).m;
  db.prepare('INSERT INTO library_order (user_id, item_id, folder_id, pos) VALUES (?, ?, ?, ?)').run(userId, itemId, folder, (first ?? 0) - 1);
}

// idOf: audio id of a file (audioContentId in production), used only for
// entries whose path is not a track.
// replace: the playlist with this name must already exist; its songs become
// the file's, in the file's order (same playlist id, folder and created date;
// songs it already had keep their added date). Refused if any entry is not in
// the library, so a replace never quietly drops a song.
export async function importM3u(db: DB, userId: string, listFile: string, opts: { name?: string; folder?: string; dryRun?: boolean; replace?: boolean; idOf: (file: string) => Promise<string> }): Promise<ImportResult> {
  const name = (opts.name || path.basename(listFile).replace(/\.m3u8?$/i, '')).trim().slice(0, 120);
  const existing = db.prepare('SELECT id FROM playlists WHERE user_id = ? AND name = ?').get(userId, name) as { id: string } | undefined;
  if (existing && !opts.replace) {
    return { name, added: 0, missing: [], refused: `a playlist called "${name}" already exists for this account: nothing imported` };
  }
  if (!existing && opts.replace) return { name, added: 0, missing: [], refused: `no playlist called "${name}" for this account: nothing to replace` };
  const entries = parseM3u(fs.readFileSync(listFile, 'utf8'), listFile);
  const byPath = db.prepare('SELECT id FROM tracks WHERE path = ?');
  const byId = db.prepare('SELECT id FROM tracks WHERE id = ?');
  const ids: string[] = []; const missing: string[] = [];
  for (const file of entries) {
    let id = (byPath.get(file) as { id: string } | undefined)?.id;
    if (!id && fs.existsSync(file)) {
      try { const a = await opts.idOf(file); if (byId.get(a)) id = a; } catch { /* not decodable: reported as missing */ }
    }
    if (id) ids.push(id); else missing.push(file);
  }
  if (ids.length > PLAYLIST_MAX) return { name, added: 0, missing, refused: `a playlist holds at most ${PLAYLIST_MAX} songs (this file has ${ids.length})` };
  if (opts.folder && opts.folder.split('/').filter((n) => n.trim()).length > MAX_DEPTH) return { name, added: 0, missing, refused: `folders go ${MAX_DEPTH} levels deep at most` };
  if (existing && missing.length) return { name, added: 0, missing, refused: `${missing.length} entries are not in the library: nothing replaced` };
  if (opts.dryRun) return { name, added: ids.length, missing, folder: opts.folder, replaced: Boolean(existing) };
  const now = Date.now();
  const add = db.prepare('INSERT INTO playlist_tracks (playlist_id, pos, track_id, added) VALUES (?, ?, ?, ?)');
  if (existing) {
    const was = new Map((db.prepare('SELECT track_id, added FROM playlist_tracks WHERE playlist_id = ?').all(existing.id) as { track_id: string; added: number }[]).map((r) => [r.track_id, r.added]));
    db.transaction(() => {
      db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(existing.id);
      ids.forEach((t, i) => add.run(existing.id, i, t, was.get(t) ?? now));
      db.prepare('UPDATE playlists SET updated = ? WHERE id = ?').run(now, existing.id);
    })();
    return { playlistId: existing.id, name, added: ids.length, missing, replaced: true };
  }
  const id = playlistId();
  db.transaction(() => {
    db.prepare('INSERT INTO playlists (id, user_id, name, created, updated) VALUES (?, ?, ?, ?, ?)').run(id, userId, name, now, now);
    ids.forEach((t, i) => add.run(id, i, t, now));
    if (opts.folder) placeFirst(db, userId, id, ensureFolderPath(db, userId, opts.folder));
  })();
  return { playlistId: id, name, added: ids.length, missing, folder: opts.folder };
}
