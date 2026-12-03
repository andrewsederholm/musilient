// Two-step sign-in for password accounts: time-based one-time codes (TOTP,
// RFC 6238: SHA-1, 6 digits, 30 seconds, what every authenticator app does)
// and one-time recovery codes. Built on node:crypto, no library.
import crypto from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

// 20 random bytes (160 bits, the RFC's recommendation) as base32, no padding.
export function newSecret(): string {
  const bytes = crypto.randomBytes(20);
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function decode(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0; const out: number[] = [];
  for (const c of clean) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('not base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function codeAt(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

export const stepNow = (now = Date.now()) => Math.floor(now / 1000 / STEP);

// The time step the code belongs to (one step either side allowed for clock
// drift), or null. A step at or before `lastStep` is refused: a code works once.
export function verifyCode(secret: string, code: string, lastStep = -1, now = Date.now()): number | null {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const s = stepNow(now);
  for (const step of [s, s - 1, s + 1]) {
    if (step <= lastStep) continue;
    const want = codeAt(secret, step);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return step;
  }
  return null;
}

// What an authenticator app scans (as a QR code) or opens.
export const otpauthUri = (secret: string, account: string, issuer = 'Musilient') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;

// Recovery codes: ten of "xxxxx-xxxxx" from letters and digits nobody
// confuses. Stored as SHA-256 (they are random and long enough that a slow
// hash adds nothing); shown once.
const READABLE = 'abcdefghjkmnpqrstuvwxyz23456789';
export const newRecoveryCodes = (n = 10) => Array.from({ length: n }, () =>
  Array.from({ length: 2 }, () => Array.from({ length: 5 }, () => READABLE[crypto.randomInt(READABLE.length)]).join('')).join('-'));
export const hashRecovery = (code: string) => crypto.createHash('sha256').update(code.toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');
export const looksLikeRecovery = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '').length === 10;
