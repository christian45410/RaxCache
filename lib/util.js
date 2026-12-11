'use strict';

// Small helpers shared by every module: JSON responses and files, escaping, rate limits.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');

function publicError(error) {
  if (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'EBUSY') {
    return `Cache access denied or files are locked (${error.code}). Check cache permissions and sync or antivirus software; see server logs.`;
  }
  return error.code ? `Cache operation failed (${error.code}). See server logs.` : error.message;
}

async function renameSnapshot(from, to, rename = fs.rename, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
      await wait(100 * 2 ** attempt);
    }
  }
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}

async function bodyJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8192) throw new Error('Request is too large.');
  }
  try { return JSON.parse(body); } catch { throw new Error('Invalid JSON request.'); }
}

function attachmentName(name) {
  const fallback = /^[A-Za-z0-9_.-]{1,200}$/.test(name) && !/^\.+$/.test(name) ? name : 'download';
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

// ---------------------------------------------------------------------------
// Snapshot browsing helpers (branches/tags, search, raw files, compare, submodules)
// ---------------------------------------------------------------------------

function httpError(status, message, extra = {}) {
  return Object.assign(new Error(message), { httpStatus: status, ...extra });
}

async function readJsonFile(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function writeJsonFile(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try { await fs.writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx' }); await fs.rename(temp, file); }
  finally { await fs.rm(temp, { force: true }); }
}

function parseCookies(header = '') {
  const cookies = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0) cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return cookies;
}

function rateLimit(map, key, max, windowMs) {
  const now = Date.now();
  for (const [k, record] of map) if (now >= record.reset) map.delete(k);
  let record = map.get(key);
  if (!record) {
    if (map.size >= 10000) return false;
    record = { count: 0, reset: now + windowMs };
    map.set(key, record);
  }
  if (record.count >= max) return false;
  record.count++;
  return true;
}

function xmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
}

function escapeHtmlServer(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

module.exports = { attachmentName, bodyJson, escapeHtmlServer, httpError, parseCookies, publicError, rateLimit, readJsonFile, renameSnapshot, sendJson, writeJsonFile, xmlEscape };
