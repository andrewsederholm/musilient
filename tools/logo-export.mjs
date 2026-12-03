#!/usr/bin/env node
// Every icon slot from web/public/favicon.svg (the logo's source of truth).
// sharp (librsvg) draws the SVG; no browser needed. The favicon switches its
// black parts to light grey in dark mode with a CSS media query; librsvg
// ignores that, so the dark variant is made here by swapping the colour.
//
//   node tools/logo-export.mjs           every slot
//   node tools/logo-export.mjs splash    only the iOS launch screens (web/public/splash)
//
// App icons sit on the app's page colour (#121212) with the dark variant of
// the logo, like the musilient.com favicon: phones and launchers want an
// opaque square, and the black parts would vanish on a dark background.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import sharp from 'sharp';

const R = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const SVG = fs.readFileSync(`${R}/web/public/favicon.svg`, 'utf8').replace(/<style>[\s\S]*?<\/style>/, '');
const BLACK = '#191817', LIGHT = '#ECECEC', PAGE = '#121212';
const DARK = SVG.replaceAll(BLACK, LIGHT);
// Android's monochrome layer (themed icons): the shape in white.
const MONO = SVG.replace(/stroke="#[0-9A-Fa-f]{6}"/g, 'stroke="#FFFFFF"');

const render = (svg, size) => sharp(Buffer.from(svg), { density: Math.max(72, (72 * size) / 1130 * 1.5) })
  .resize(size, size).png().toBuffer();
const ensure = (f) => fs.mkdirSync(path.dirname(f), { recursive: true });
const save = async (img, f) => { ensure(f); await sharp(img).png({ compressionLevel: 9 }).toFile(f); };
// No alpha channel at all: iOS rejects app icons that have one.
const saveOpaque = async (img, f) => { ensure(f); await sharp(img).flatten({ background: PAGE }).removeAlpha().png({ compressionLevel: 9 }).toFile(f); };

// The logo `frac` of a `size` square, centred on `bg` (transparent if null),
// with rounded corners `radius` (fraction of size) if given.
async function tile(svg, size, frac, bg, radius = 0) {
  const d = Math.round(size * frac);
  const logo = await render(svg, d);
  const base = sharp({ create: { width: size, height: size, channels: 4, background: bg || { r: 0, g: 0, b: 0, alpha: 0 } } });
  let out = await base.composite([{ input: logo, left: Math.round((size - d) / 2), top: Math.round((size - d) / 2) }]).png().toBuffer();
  if (radius) {
    const r = size * radius;
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="#fff"/></svg>`);
    out = await sharp(out).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  }
  return out;
}

// A multi-size .ico (PNG-compressed entries, which every current browser reads).
async function ico(svg, f, sizes = [16, 32, 48, 64]) {
  const pngs = await Promise.all(sizes.map((s) => tile(svg, s, 0.86, PAGE, 0.2)));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let off = head.length;
  sizes.forEach((s, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(s >= 256 ? 0 : s, e); head.writeUInt8(s >= 256 ? 0 : s, e + 1);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(off, e + 12);
    off += pngs[i].length;
  });
  ensure(f); fs.writeFileSync(f, Buffer.concat([head, ...pngs]));
}

// iOS launch screens (apple-touch-startup-image, linked from web/index.html):
// the logo, 96pt wide, centred on the app's page colour, one per screen
// size and orientation. iOS shows a blank frame for a size it has no image for.
const SCREENS = [ // points w x h, scale
  [440, 956, 3], [420, 912, 3], [402, 874, 3], [430, 932, 3], [393, 852, 3], [428, 926, 3], [390, 844, 3],
  [414, 896, 3], [414, 896, 2], [375, 812, 3], [414, 736, 3], [375, 667, 2], [320, 568, 2],
  [1032, 1376, 2], [1024, 1366, 2], [834, 1210, 2], [834, 1194, 2], [820, 1180, 2], [834, 1112, 2],
  [810, 1080, 2], [768, 1024, 2], [744, 1133, 2],
];
async function splash() {
  const logos = {};
  for (const [w, h, s] of SCREENS) {
    const d = 96 * s;
    logos[d] ??= await render(DARK, d);
    for (const [pw, ph] of [[w * s, h * s], [h * s, w * s]]) {
      const f = `${R}/web/public/splash/${pw}x${ph}.png`; ensure(f);
      await sharp({ create: { width: pw, height: ph, channels: 3, background: PAGE } })
        .composite([{ input: logos[d], left: Math.round((pw - d) / 2), top: Math.round((ph - d) / 2) }])
        .png({ compressionLevel: 9 }).toFile(f);
    }
  }
}

if (process.argv[2] === 'splash') { await splash(); console.log('splash exported'); process.exit(0); }

const W = `${R}/web/public`, M = `${R}/mobile/assets`;
const DRAW = `${R}/android/app/src/main/res/drawable-nodpi`;
// Web / PWA
await save(await tile(DARK, 192, 0.82, PAGE, 0.22), `${W}/icon-192.png`);
await save(await tile(DARK, 512, 0.82, PAGE, 0.22), `${W}/icon-512.png`);
await save(await tile(DARK, 512, 0.62, PAGE), `${W}/icon-maskable-512.png`);   // safe zone: centre 80%
await saveOpaque(await tile(DARK, 180, 0.78, PAGE), `${W}/apple-touch-icon.png`);     // iOS rounds it itself
await ico(DARK, `${W}/favicon.ico`);
// Desktop (Electron) and the Expo app
await save(await tile(DARK, 1024, 0.82, PAGE, 0.22), `${R}/desktop/build/icon.png`);
await saveOpaque(await tile(DARK, 1024, 0.78, PAGE), `${M}/icon.png`);
await save(await tile(DARK, 48, 0.86, PAGE, 0.2), `${M}/favicon.png`);
await save(await tile(DARK, 1024, 0.45, { r: 0, g: 0, b: 0, alpha: 1 }), `${M}/splash-icon.png`);
// Android adaptive icon (Expo assets and the native app's copy): page colour
// behind, the logo inside the 66/108 safe zone in front, a white silhouette
// for themed icons.
const bg = await sharp({ create: { width: 512, height: 512, channels: 4, background: PAGE } }).png().toBuffer();
const fg = await tile(DARK, 512, 0.58, null), mono = await tile(MONO, 432, 0.58, null);
for (const [dir, pre] of [[M, 'android-icon-'], [DRAW, 'ic_launcher_']]) {
  await save(bg, `${dir}/${pre}background.png`);
  await save(fg, `${dir}/${pre}foreground.png`);
  await save(mono, `${dir}/${pre}monochrome.png`);
}
// Android TV: the logo for the home-row banner (tv/.../drawable/banner.xml).
await save(await render(DARK, 384), `${R}/tv/app/src/main/res/drawable-nodpi/banner_logo.png`);
// iOS: the one app icon (opaque; iOS rounds the corners).
await saveOpaque(await tile(DARK, 1024, 0.78, PAGE), `${R}/ios/Musilient/Resources/Assets.xcassets/AppIcon.appiconset/icon.png`);
await splash();
console.log('exported');
