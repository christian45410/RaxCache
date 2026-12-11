'use strict';

// Settings (saved in the admin panel, environment variables or defaults), admin password storage and fixed limits.
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { writeJsonFile } = require('./util');

const ROOT = path.join(__dirname, '..');
// Values that change at runtime (saved settings, password, setup link) live on this object.
const live = { credentials: null };
const CACHE = path.resolve(process.env.REPO_CACHE_DIR || path.join(ROOT, 'cache'));
const MIB = 1024 * 1024;
const MAX_REPO_KIB = 1024 * 1024;
const MAX_ACTIVE_JOBS = 2;
const MAX_REQUESTS_PER_HOUR = 30;
const MAX_PREVIEW = 1024 * 1024;
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.bmp': 'image/bmp' };
// Notebooks often embed images, so they may be larger than other previewed files.
const previewLimit = relative => (/\.ipynb$/i.test(relative) ? 10 * MIB : MAX_PREVIEW);
const RESERVED_PATHS = new Set(['', 'api', 'git', 'raw', 'repo', 'explore', 'legal', 'vendor', 'app.js', 'styles.css', 'logo.png', 'robots.txt', 'sitemap.xml']);

// ---------------------------------------------------------------------------
// Settings. Each value comes from, in order: the admin panel (saved in
// <cache>/.admin/config.json), an environment variable of the same name, or the default.
// Settings saved in the admin panel apply immediately without a restart.
// ---------------------------------------------------------------------------
const SETTINGS = [
  { key: 'MAX_REPOSITORIES', group: 'archive', label: 'Maximum repositories', type: 'int', min: 1, default: 100, help: 'How many repositories the archive accepts. Existing archives stay readable if you lower it.' },
  { key: 'MAX_ASSETS', group: 'archive', label: 'Maximum release assets', type: 'int', min: 1, default: 30, help: 'Uploaded files cached across the latest three releases (newest first). Source ZIPs do not count.' },
  { key: 'MAX_FILE_SIZE_MB', group: 'archive', label: 'Largest release file', type: 'int', min: 1, max: Math.floor(Number.MAX_SAFE_INTEGER / MIB), unit: 'MiB', default: 250, help: 'Maximum size of one release download or source ZIP.' },
  { key: 'MAX_RELEASE_SIZE_MB', group: 'archive', label: 'Release downloads per snapshot', type: 'int', min: 1, max: Math.floor(Number.MAX_SAFE_INTEGER / MIB), unit: 'MiB', default: 2048, help: 'Maximum combined size of all release downloads in one snapshot.' },
  { key: 'GITHUB_TOKEN', group: 'github', label: 'GitHub token', type: 'secret', default: '', help: 'Optional. Raises the GitHub API limit from 60 to 5,000 requests an hour. A fine-grained token with no permissions is enough. Sent only to api.github.com.' },
  { key: 'GITHUB_API_TIMEOUT_SECONDS', group: 'github', label: 'API timeout', type: 'int', min: 1, max: 4294967, unit: 'seconds', default: 120, help: 'Deadline for each GitHub API request.' },
  { key: 'GITHUB_DOWNLOAD_TIMEOUT_SECONDS', group: 'github', label: 'Download timeout', type: 'int', min: 1, max: 4294967, unit: 'seconds', default: 3600, help: 'Deadline for each release download. Raise it for large files on slow connections.' },
  { key: 'MAX_SNAPSHOTS', group: 'storage', label: 'Saved snapshots per repository', type: 'int', min: 0, default: 0, help: 'Older snapshots kept for each repository. 0 keeps all of them.' },
  { key: 'DEDUPE_SNAPSHOTS', group: 'storage', label: 'Share unchanged files', type: 'bool', default: true, help: 'Store files that did not change between snapshots once, using hard links. Turn off if the disk does not support hard links.' },
  { key: 'MAX_RELEASES', group: 'archive', label: 'Releases per snapshot', type: 'int', min: 1, max: 100, default: 3, help: 'How many of the newest releases each snapshot keeps. Admins can override this per repository.' },
  { key: 'MAX_TOTAL_DISK_GB', group: 'storage', label: 'Total disk limit', type: 'int', min: 0, unit: 'GB', default: 0, help: 'New snapshots are refused once the whole archive would use more than this. 0 means no limit.' },
  { key: 'CACHE_WIKIS', group: 'archive', label: 'Cache wikis', type: 'bool', default: true, help: 'Save each repository\'s GitHub wiki with its snapshots. Admins can override this per repository.' },
  { key: 'CACHE_ISSUES', group: 'archive', label: 'Cache issues and pull requests', type: 'bool', default: true, help: 'Save issues, pull requests and their comments. Uses many GitHub API requests, so add a GitHub token first. Admins can override this per repository.' },
  { key: 'MAX_ISSUES', group: 'archive', label: 'Issues per snapshot', type: 'int', min: 1, max: 10000, default: 1000, help: 'Most recently updated issues and pull requests to keep.' },
  { key: 'MAX_ISSUE_COMMENTS', group: 'archive', label: 'Issue comments per snapshot', type: 'int', min: 0, max: 50000, default: 5000, help: 'Comments to keep across those issues, oldest first.' },
  { key: 'WEBHOOK_URL', group: 'notifications', label: 'Webhook address', type: 'secret-url', default: '', help: 'Discord or Slack webhook, or any address that accepts JSON. Gets a message when a repository disappears from GitHub, comes back, moves, gets a new snapshot, or someone sends a removal request.' },
  { key: 'NOTIFY_SNAPSHOTS', group: 'notifications', label: 'Notify about new snapshots', type: 'bool', default: true, help: 'Also send a message for every new snapshot, not only for removals and requests.' },
  { key: 'PUBLIC_URL', group: 'site', label: 'Public address', type: 'url', default: '', help: 'Your site address, such as https://archive.example.com. Used for the sitemap, link previews and secure sign-in cookies.' },
  { key: 'ADMIN_PATH', group: 'security', label: 'Admin page address', type: 'path', default: '', help: 'Private address of this admin page. It is never linked from the site. Changing it moves this page.' }
];
const SETTING_KEYS = new Map(SETTINGS.map(setting => [setting.key, setting]));
const fsSync = require('node:fs');
const ADMIN_FILES = () => path.join(CACHE, '.admin');

function validateSetting(setting, raw) {
  const { key } = setting;
  if (setting.type === 'int') {
    const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
    const max = setting.max ?? Number.MAX_SAFE_INTEGER;
    if (String(raw).trim() === '' || !Number.isSafeInteger(value) || value < setting.min || value > max) {
      if (setting.unit === 'MiB') throw new Error(`${key} must be a positive integer in MiB.`);
      if (setting.unit === 'seconds') throw new Error(`${key} must be a positive integer in seconds, up to 4294967.`);
      throw new Error(setting.min === 0 ? `${key} must be 0 or a positive integer.` : `${key} must be a positive integer.`);
    }
    return value;
  }
  if (setting.type === 'bool') {
    if (typeof raw === 'boolean') return raw;
    const text = String(raw).trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(text)) return true;
    if (['0', 'false', 'no', 'off'].includes(text)) return false;
    throw new Error(`${key} must be on or off.`);
  }
  if (setting.type === 'secret') {
    const value = String(raw).trim();
    if (value.length > 500 || /\s/.test(value)) throw new Error(`${key} must be a single token without spaces.`);
    return value;
  }
  if (setting.type === 'secret-url') {
    const value = String(raw).trim();
    if (!value) return '';
    let url;
    try { url = new URL(value); } catch { throw new Error(`${key} must be an absolute http(s) URL.`); }
    if (!['http:', 'https:'].includes(url.protocol) || value.length > 1000) throw new Error(`${key} must be an absolute http(s) URL.`);
    return value;
  }
  if (setting.type === 'url') {
    const value = String(raw).trim().replace(/\/+$/, '');
    if (!value) return '';
    let url;
    try { url = new URL(value); } catch { throw new Error(`${key} must be an absolute http(s) URL.`); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(`${key} must be an absolute http(s) URL.`);
    return value;
  }
  if (setting.type === 'path') {
    const value = String(raw).trim().replace(/\/+$/, '');
    if (!value) return '';
    const segment = value.replace(/^\//, '');
    if (!/^[A-Za-z0-9._~-]{1,100}$/.test(segment) || segment === '.' || segment === '..' || RESERVED_PATHS.has(segment.toLowerCase())) {
      throw new Error(`${key} must be a single path segment such as /my-private-admin, and must not clash with a site page.`);
    }
    return `/${segment}`;
  }
  throw new Error(`Unknown setting ${key}.`);
}

function readSavedConfig() {
  try { return JSON.parse(fsSync.readFileSync(path.join(ADMIN_FILES(), 'config.json'), 'utf8')) || {}; }
  catch (error) { if (error.code === 'ENOENT') return {}; console.warn('Ignoring unreadable admin settings:', error.message); return {}; }
}

function readCredentials() {
  try { return JSON.parse(fsSync.readFileSync(path.join(ADMIN_FILES(), 'credentials.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') console.warn('Ignoring unreadable admin credentials:', error.message); return null; }
}

// Environment values are checked when the app starts, so a bad container variable fails fast.
const envConfig = {};
for (const setting of SETTINGS) {
  const raw = process.env[setting.key];
  if (raw !== undefined && raw.trim() !== '') envConfig[setting.key] = validateSetting(setting, raw);
}
let savedConfig = {};
const config = {};
const ADMIN_PASSWORD_ENV = process.env.ADMIN_PASSWORD || '';

function settingSource(key) {
  return Object.hasOwn(savedConfig, key) ? 'saved' : Object.hasOwn(envConfig, key) ? 'env' : 'default';
}

function adminConfigured() {
  return Boolean(live.credentials?.hash || ADMIN_PASSWORD_ENV);
}

function applyConfig() {
  for (const setting of SETTINGS) {
    const source = settingSource(setting.key);
    config[setting.key] = source === 'saved' ? savedConfig[setting.key] : source === 'env' ? envConfig[setting.key] : setting.default;
  }
  live.MAX_DOWNLOAD = config.MAX_FILE_SIZE_MB * MIB;
  live.MAX_RELEASE_DOWNLOADS = config.MAX_RELEASE_SIZE_MB * MIB;
  live.MAX_ASSETS = config.MAX_ASSETS;
  live.MAX_REPOSITORIES = config.MAX_REPOSITORIES;
  live.GITHUB_API_TIMEOUT = config.GITHUB_API_TIMEOUT_SECONDS * 1000;
  live.GITHUB_DOWNLOAD_TIMEOUT = config.GITHUB_DOWNLOAD_TIMEOUT_SECONDS * 1000;
  live.GITHUB_TOKEN = config.GITHUB_TOKEN;
  live.PUBLIC_URL = config.PUBLIC_URL;
  live.MAX_SNAPSHOTS = config.MAX_SNAPSHOTS;
  live.DEDUPE_SNAPSHOTS = config.DEDUPE_SNAPSHOTS;
  // The admin page lives under a private address. With only an ADMIN_PASSWORD variable and no
  // address, one is derived from the password so it stays the same across restarts.
  live.ADMIN_PATH = !adminConfigured() ? '' : config.ADMIN_PATH ||
    `/admin-${createHash('sha256').update(`raxcache-admin\0${ADMIN_PASSWORD_ENV || live.credentials.hash}`).digest('hex').slice(0, 16)}`;
}

function loadConfig() {
  const saved = readSavedConfig();
  savedConfig = {};
  for (const [key, value] of Object.entries(saved)) {
    const setting = SETTING_KEYS.get(key);
    if (!setting) continue;
    try { savedConfig[key] = validateSetting(setting, value); }
    catch (error) { console.warn(`Ignoring saved setting: ${error.message}`); }
  }
  live.credentials = readCredentials();
  applyConfig();
}

async function saveConfig(changes) {
  const next = { ...savedConfig };
  for (const [key, value] of Object.entries(changes)) {
    const setting = SETTING_KEYS.get(key);
    if (!setting) throw new Error(`Unknown setting ${key}.`);
    if (value === null) delete next[key];
    else next[key] = validateSetting(setting, value);
  }
  await writeJsonFile(path.join(ADMIN_FILES(), 'config.json'), next);
  savedConfig = next;
  applyConfig();
  if (Object.hasOwn(changes, 'ADMIN_PATH') && adminConfigured()) await writeLoginFile();
}

function hashPassword(password, salt = require('node:crypto').randomBytes(16).toString('hex')) {
  return { salt, hash: require('node:crypto').scryptSync(password, salt, 64).toString('hex') };
}

async function savePassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw new Error('Use a password of 10 to 200 characters.');
  const next = { ...hashPassword(password), updatedAt: new Date().toISOString() };
  await writeJsonFile(path.join(ADMIN_FILES(), 'credentials.json'), next);
  live.credentials = next;
  applyConfig();
  await writeLoginFile();
}

// <cache>/.admin/admin-login.txt tells the operator where the admin page is and, until it is
// changed, the temporary password created on first start. It is rewritten whenever either changes.
function loginFilePath() {
  return path.join(ADMIN_FILES(), 'admin-login.txt');
}

async function writeLoginFile(temporaryPassword) {
  const fsp = require('node:fs/promises');
  if (!temporaryPassword && live.credentials?.temporary) {
    try { temporaryPassword = ((await fsp.readFile(loginFilePath(), 'utf8')).match(/^Temporary password: (\S+)$/m) || [])[1]; }
    catch { temporaryPassword = undefined; }
  }
  const address = `${live.PUBLIC_URL || 'http://<your-site>'}${live.ADMIN_PATH}`;
  const lines = [
    'Raxcache admin sign-in',
    '',
    `Admin page: ${address}`,
    `Address only: ${live.ADMIN_PATH}`
  ];
  if (temporaryPassword && live.credentials?.temporary) {
    lines.push(`Temporary password: ${temporaryPassword}`, '', 'Sign in, then choose your own password under Account & security.',
      'The password line is removed from this file as soon as you do.');
  } else if (!live.credentials?.hash && ADMIN_PASSWORD_ENV) {
    lines.push('', 'Password: the ADMIN_PASSWORD environment variable.');
  } else {
    lines.push('', 'Password: the one you chose in the admin panel. If you have lost it, stop the app,',
      'delete credentials.json in this folder, and start the app again for a new temporary password.');
  }
  lines.push('', 'Keep this file private. This file is rewritten automatically; edits are not kept.', '');
  await fsp.mkdir(ADMIN_FILES(), { recursive: true });
  const temp = `${loginFilePath()}.${require('node:crypto').randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temp, lines.join('\n'), { flag: 'wx', mode: 0o600 });
    await fsp.rename(temp, loginFilePath());
  } finally { await fsp.rm(temp, { force: true }); }
}

// Called when the app starts. Without any admin password, creates one: a random private address
// and a random temporary password, both written to admin-login.txt in the .admin folder.
async function ensureAdminAccount() {
  if (adminConfigured()) { await writeLoginFile(); return false; }
  const crypto = require('node:crypto');
  if (!config.ADMIN_PATH) await saveConfig({ ADMIN_PATH: `/admin-${crypto.randomBytes(6).toString('hex')}` });
  const password = crypto.randomBytes(15).toString('base64url');
  const next = { ...hashPassword(password), temporary: true, createdAt: new Date().toISOString() };
  await writeJsonFile(path.join(ADMIN_FILES(), 'credentials.json'), next);
  live.credentials = next;
  applyConfig();
  await writeLoginFile(password);
  return true;
}

loadConfig();
const fileSizeError = () => `Release file exceeds MAX_FILE_SIZE_MB (${live.MAX_DOWNLOAD / MIB} MiB).`;
const releaseSizeError = () => `Release downloads exceed MAX_RELEASE_SIZE_MB (${live.MAX_RELEASE_DOWNLOADS / MIB} MiB total).`;
const MAX_EXTRA_BRANCHES = 50;
const MAX_EXTRA_TAGS = 100;
const CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const RETRY_INTERVAL = 60 * 60 * 1000;
function configView() {
  return {
    settings: SETTINGS.map(setting => ({
      key: setting.key, group: setting.group, label: setting.label, type: setting.type, help: setting.help,
      unit: setting.unit || null, min: setting.min ?? null, max: setting.max ?? null,
      value: setting.type.startsWith('secret') ? null : config[setting.key],
      isSet: setting.type.startsWith('secret') ? Boolean(config[setting.key]) : undefined,
      default: setting.type.startsWith('secret') ? null : setting.default,
      source: settingSource(setting.key)
    })),
    server: [
      { key: 'PORT', value: process.env.PORT || '3000', help: 'Listening port. Set by the container or start command.' },
      { key: 'HOST', value: process.env.HOST || '127.0.0.1', help: 'Listening address.' },
      { key: 'REPO_CACHE_DIR', value: CACHE, help: 'Where snapshots and these settings are stored.' }
    ],
    adminPath: live.ADMIN_PATH,
    passwordSource: live.credentials?.hash ? 'saved' : 'env',
    temporaryPassword: Boolean(live.credentials?.temporary),
    loginFile: loginFilePath()
  };
}

module.exports = { ADMIN_FILES, ADMIN_PASSWORD_ENV, CACHE, CHECK_INTERVAL, IMAGE_TYPES, MAX_ACTIVE_JOBS, MAX_EXTRA_BRANCHES, MAX_EXTRA_TAGS, MAX_PREVIEW, MAX_REPO_KIB, MAX_REQUESTS_PER_HOUR, MIB, RESERVED_PATHS, RETRY_INTERVAL, ROOT, SETTINGS, SETTING_KEYS, adminConfigured, applyConfig, config, configView, envConfig, fileSizeError, hashPassword, live, loadConfig, previewLimit, readCredentials, readSavedConfig, releaseSizeError, saveConfig, savePassword, settingSource, validateSetting, ensureAdminAccount, loginFilePath, writeLoginFile };
