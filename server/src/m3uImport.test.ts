import { describe, it, expect } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { openDb } from './db.js';
import { parseM3u, importM3u } from './m3uImport.js';

const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `musilient-m3u-${tag}-`));

function setup() {
  const root = tmp('lib');
  const db = openDb(path.join(root, 'data'));
  db.prepare("INSERT INTO users (id, name, pass_hash, role, created) VALUES ('u1', 'andrew', 'x', 'user', 0)").run();
  db.prepare("INSERT INTO albums (id, name, artist_id, artist, dir, track_count, added_at, sort_name) VALUES ('al', 'A', 'ar', 'X', '/m', 1, 0, 'a')").run();
  const lib = path.join(root, 'allmusic'), lists = path.join(root, 'playlists');
  fs.mkdirSync(path.join(lib, 'B', 'Band'), { recursive: true }); fs.mkdirSync(lists);
  const song = (id: string, rel: string, inDb = true) => {
    const p = path.join(lib, rel); fs.writeFileSync(p, id);
    if (inDb) db.prepare(`INSERT INTO tracks (id, path, mtime, size, title, artist, artists, artist_ids, album_id, album, album_artist, added_at)
      VALUES (?, ?, 0, 1, ?, 'X', '["X"]', '["ar"]', 'al', 'A', 'X', 0)`).run(id, p, id);
    return p;
  };
  return { db, root, lib, lists, song };
}

describe('parseM3u', () => {
  it('resolves relative entries against the list folder, skips comments, handles BOM, CRLF and backslashes', () => {
    const list = '/nas/playlists/x.m3u8';
    const text = '﻿#EXTM3U\r\n#EXTINF:154,Bella Ruby - Shattered\r\n../allmusic/B/Bella Ruby/01 - Shattered.mp3\r\n\r\n..\\allmusic\\C\\Coletta\\03 - Blossom.mp3\r\n/abs/song.mp3\r\nfile:///abs/with%20space.mp3\r\n';
    expect(parseM3u(text, list)).toEqual([
      '/nas/allmusic/B/Bella Ruby/01 - Shattered.mp3',
      '/nas/allmusic/C/Coletta/03 - Blossom.mp3',
      '/abs/song.mp3',
      '/abs/with space.mp3',
    ]);
  });
});

describe('importM3u', () => {
  it('makes a playlist in file order for the account, by path', async () => {
    const { db, lists, song } = setup();
    song('t1', 'B/Band/01 - One.mp3'); song('t2', 'B/Band/02 - Two.mp3');
    const list = path.join(lists, 'soundcloud.m3u8');
    fs.writeFileSync(list, '#EXTM3U\n../allmusic/B/Band/02 - Two.mp3\n../allmusic/B/Band/01 - One.mp3\n');
    const r = await importM3u(db, 'u1', list, { idOf: async () => { throw new Error('not needed'); } });
    expect(r).toMatchObject({ name: 'soundcloud', added: 2, missing: [] });
    const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(r.playlistId) as any;
    expect(pl).toMatchObject({ user_id: 'u1', name: 'soundcloud' });
    expect((db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY pos').all(r.playlistId) as any[]).map((x) => x.track_id)).toEqual(['t2', 't1']);
  });

  it('finds a song stored under another path by its audio id, and lists what is not in the library', async () => {
    const { db, lists, song } = setup();
    song('t1', 'B/Band/01 - One.mp3');
    const copy = song('ignored', 'B/Band/01 - One (copy).mp3', false); // same audio, not a track row of its own
    const list = path.join(lists, 'mix.m3u');
    fs.writeFileSync(list, `${copy}\n../allmusic/B/Band/nope.mp3\n`);
    const r = await importM3u(db, 'u1', list, { idOf: async (f) => (f === copy ? 't1' : 'zz') });
    expect(r.added).toBe(1);
    expect(r.missing).toEqual([path.join(path.dirname(list), '../allmusic/B/Band/nope.mp3')].map((p) => path.normalize(p)));
  });

  it('never touches an existing playlist with the same name, and a dry run writes nothing', async () => {
    const { db, lists, song } = setup();
    song('t1', 'B/Band/01 - One.mp3');
    const list = path.join(lists, 'soundcloud.m3u8');
    fs.writeFileSync(list, '../allmusic/B/Band/01 - One.mp3\n');
    const idOf = async () => 'x';
    const dry = await importM3u(db, 'u1', list, { idOf, dryRun: true });
    expect(dry.added).toBe(1); expect(dry.playlistId).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) n FROM playlists').get()).toEqual({ n: 0 });
    await importM3u(db, 'u1', list, { idOf });
    const again = await importM3u(db, 'u1', list, { idOf });
    expect(again.refused).toMatch(/already exists/);
    expect(db.prepare('SELECT COUNT(*) n FROM playlists').get()).toEqual({ n: 1 });
  });
});

describe('importM3u --folder', () => {
  it('puts the playlist in Years/2016, making the folders once and reusing them after', async () => {
    const { db, lists, song } = setup();
    song('t1', 'B/Band/01 - One.mp3');
    const a = path.join(lists, 'Top Songs 2016.m3u8'), b = path.join(lists, 'Other 2016.m3u8');
    fs.writeFileSync(a, '../allmusic/B/Band/01 - One.mp3\n'); fs.writeFileSync(b, '../allmusic/B/Band/01 - One.mp3\n');
    const ra = await importM3u(db, 'u1', a, { folder: 'Years/2016', idOf: async () => 'x' });
    const rb = await importM3u(db, 'u1', b, { folder: 'Years/2016', idOf: async () => 'x' });
    const { readLayout } = await import('./libraryLayout.js');
    const lay = readLayout(db, 'u1');
    expect(lay.folders.map((f) => f.name).sort()).toEqual(['2016', 'Years']);
    const years = lay.folders.find((f) => f.name === 'Years')!, y2016 = lay.folders.find((f) => f.name === '2016')!;
    expect(lay.order).toEqual([years.id]);
    expect(years.items).toEqual([y2016.id]);
    expect(y2016.items).toEqual([rb.playlistId, ra.playlistId]); // newest first, like the app
  });

  it('refuses deeper than the folder limit without importing anything', async () => {
    const { db, lists, song } = setup();
    song('t1', 'B/Band/01 - One.mp3');
    const a = path.join(lists, 'deep.m3u8'); fs.writeFileSync(a, '../allmusic/B/Band/01 - One.mp3\n');
    const r = await importM3u(db, 'u1', a, { folder: 'a/b/c/d/e/f', idOf: async () => 'x' });
    expect(r.refused).toMatch(/levels deep/);
    expect(db.prepare('SELECT COUNT(*) n FROM playlists').get()).toEqual({ n: 0 });
  });

  it('--replace: puts the songs of the file into the existing playlist in order, keeping its id and the old added dates', async () => {
    const { db, lists, song } = setup();
    song('t1', 'B/Band/01 - One.mp3'); song('t2', 'B/Band/02 - Two.mp3'); song('t3', 'B/Band/03 - Three.mp3');
    const list = path.join(lists, 'mix.m3u8');
    fs.writeFileSync(list, '../allmusic/B/Band/01 - One.mp3\n../allmusic/B/Band/03 - Three.mp3\n');
    const first = await importM3u(db, 'u1', list, { idOf: async () => 'zz' });
    db.prepare('UPDATE playlist_tracks SET added = 111 WHERE playlist_id = ?').run(first.playlistId);
    fs.writeFileSync(list, '../allmusic/B/Band/01 - One.mp3\n../allmusic/B/Band/02 - Two.mp3\n../allmusic/B/Band/03 - Three.mp3\n');
    expect((await importM3u(db, 'u1', list, { idOf: async () => 'zz' })).refused).toMatch(/already exists/);
    const dry = await importM3u(db, 'u1', list, { replace: true, dryRun: true, idOf: async () => 'zz' });
    expect(dry).toMatchObject({ added: 3, replaced: true });
    expect((db.prepare('SELECT COUNT(*) n FROM playlist_tracks WHERE playlist_id = ?').get(first.playlistId) as any).n).toBe(2);
    const r = await importM3u(db, 'u1', list, { replace: true, idOf: async () => 'zz' });
    expect(r).toMatchObject({ playlistId: first.playlistId, added: 3, replaced: true });
    const rows = db.prepare('SELECT track_id, added FROM playlist_tracks WHERE playlist_id = ? ORDER BY pos').all(first.playlistId) as any[];
    expect(rows.map((x) => x.track_id)).toEqual(['t1', 't2', 't3']);
    expect(rows[0].added).toBe(111); expect(rows[2].added).toBe(111); expect(rows[1].added).toBeGreaterThan(111);
    expect((db.prepare('SELECT COUNT(*) n FROM playlists').get() as any).n).toBe(1);
  });

  it('--replace refuses when the playlist is missing or an entry is not in the library, and changes nothing', async () => {
    const { db, lists, song } = setup();
    song('t1', 'B/Band/01 - One.mp3');
    const list = path.join(lists, 'mix.m3u8');
    fs.writeFileSync(list, '../allmusic/B/Band/01 - One.mp3\n');
    expect((await importM3u(db, 'u1', list, { replace: true, idOf: async () => 'zz' })).refused).toMatch(/no playlist called "mix"/);
    const first = await importM3u(db, 'u1', list, { idOf: async () => 'zz' });
    fs.writeFileSync(list, '../allmusic/B/Band/01 - One.mp3\n../allmusic/B/Band/nope.mp3\n');
    const r = await importM3u(db, 'u1', list, { replace: true, idOf: async () => 'zz' });
    expect(r.refused).toMatch(/1 entries are not in the library: nothing replaced/);
    expect((db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ?').all(first.playlistId) as any[]).map((x) => x.track_id)).toEqual(['t1']);
  });
});
