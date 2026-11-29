'use strict';
/* Admin password storage: scrypt with a random per-password salt.
 * File format (mode 600):
 *   scrypt$<N>$<r>$<p>$<salt hex>$<hash hex>
 * A legacy plaintext value (the old numeric PIN) is hashed in place on first load,
 * so the file never keeps a readable password.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 };
const MIN_LENGTH = 8;
const MAX_LENGTH = 200;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, PARAMS.keylen, {
    N: PARAMS.N, r: PARAMS.r, p: PARAMS.p
  });
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function isHashed(value) {
  return typeof value === 'string' && value.startsWith('scrypt$');
}

function verifyPassword(password, stored) {
  if (!isHashed(stored)) return false;
  const parts = stored.split('$');
  if (parts.length !== 6) return false;
  const [, n, r, p, saltHex, hashHex] = parts;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  let actual;
  try {
    actual = crypto.scryptSync(String(password), salt, expected.length, {
      N: Number(n), r: Number(r), p: Number(p)
    });
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function readStored(file) {
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

/* Returns true when a password has been configured. Migrates a legacy plaintext PIN. */
function ensureMigrated(file) {
  const stored = readStored(file);
  if (!stored) return false;
  if (isHashed(stored)) return true;
  const hashed = hashPassword(stored);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${hashed}\n`, { mode: 0o600 });
  return true;
}

function isConfigured(file) {
  return ensureMigrated(file);
}

function setPassword(file, password) {
  const value = String(password || '');
  if (value.length < MIN_LENGTH) throw Object.assign(new Error(`Password must be at least ${MIN_LENGTH} characters.`), { status: 400 });
  if (value.length > MAX_LENGTH) throw Object.assign(new Error(`Password must be at most ${MAX_LENGTH} characters.`), { status: 400 });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${hashPassword(value)}\n`, { mode: 0o600 });
}

function checkPassword(file, password) {
  const stored = readStored(file);
  if (!stored) return false;
  return verifyPassword(password, stored);
}

module.exports = {
  MIN_LENGTH, MAX_LENGTH,
  hashPassword, verifyPassword, isHashed, isConfigured, setPassword, checkPassword, ensureMigrated
};
