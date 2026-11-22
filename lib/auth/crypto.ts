import { randomBytes, scrypt as nodeScrypt, timingSafeEqual, createHash } from 'node:crypto';
function scrypt(password: string, salt: Buffer, length: number, options: object) {
  return new Promise<Buffer>((resolve, reject) => nodeScrypt(password, salt, length, options, (error, derived) => error ? reject(error) : resolve(derived as Buffer)));
}
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

export function assertPassword(password: string) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 200) throw new Error('Password must be 12-200 characters');
}

export async function hashPassword(password: string) {
  assertPassword(password);
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64, SCRYPT_OPTIONS);
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

export async function verifyPassword(password: string, encoded: string) {
  try {
    const [, saltText, digestText] = encoded.split('$');
    if (!saltText || !digestText) return false;
    const salt = Buffer.from(saltText, 'base64url');
    const expected = Buffer.from(digestText, 'base64url');
    const actual = await scrypt(password, salt, expected.length, SCRYPT_OPTIONS);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch { return false; }
}

export function newOpaqueToken() { return randomBytes(32).toString('base64url'); }
export function tokenDigest(token: string) { return createHash('sha256').update(token).digest('hex'); }
