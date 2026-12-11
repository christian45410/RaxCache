'use strict';

// Admin sign-in sessions.
const { randomUUID, createHash } = require('node:crypto');
const { parseCookies } = require('./util');
const { ADMIN_PASSWORD_ENV, adminConfigured, hashPassword, live } = require('./config');

const adminSessions = new Map();

function isAdmin(req) {
  if (!adminConfigured()) return false;
  const token = parseCookies(req.headers.cookie).raxcache_admin;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return false;
  const expires = adminSessions.get(token);
  if (!expires || expires < Date.now()) { adminSessions.delete(token); return false; }
  return true;
}

function passwordMatches(input) {
  const crypto = require('node:crypto');
  if (live.credentials?.hash) {
    const actual = Buffer.from(hashPassword(String(input), live.credentials.salt).hash, 'hex');
    return crypto.timingSafeEqual(actual, Buffer.from(live.credentials.hash, 'hex'));
  }
  if (!ADMIN_PASSWORD_ENV) return false;
  const a = createHash('sha256').update(String(input)).digest();
  const b = createHash('sha256').update(ADMIN_PASSWORD_ENV).digest();
  return crypto.timingSafeEqual(a, b);
}

function startSession(res) {
  const token = require('node:crypto').randomBytes(32).toString('hex');
  adminSessions.set(token, Date.now() + 12 * 60 * 60 * 1000);
  res.setHeader('Set-Cookie', `raxcache_admin=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${live.PUBLIC_URL.startsWith('https:') ? '; Secure' : ''}`);
  return token;
}

module.exports = { adminSessions, isAdmin, passwordMatches, startSession };
